import { NextResponse } from "next/server";
import { Resend } from "resend";
import { client } from "@/sanity/lib/client";

const maxBytes = 32768;

// Best effort per warm Vercel instance. Never trust forwarded IPs off-platform.
const attempts = new Map<string, { count: number; until: number }>();
function rateLimited(req: Request) {
  const ip = req.headers.get("x-vercel-forwarded-for");
  if (process.env.VERCEL !== "1" || !ip || ip.length > 64) return false;
  const now = Date.now();
  const entry = attempts.get(ip);
  if (entry && entry.until > now) return ++entry.count > 5;
  attempts.delete(ip);
  const oldest = attempts.keys().next().value;
  if (attempts.size >= 1024 && oldest) attempts.delete(oldest);
  attempts.set(ip, { count: 1, until: now + 60_000 });
  return false;
}

function failure(status: number, error = "Unable to process message.") {
  return NextResponse.json({ error }, { status });
}

export async function POST(req: Request) {
  const origin = req.headers.get("origin");
  if (
    (origin &&
      origin !== `https://${req.headers.get("host")}` &&
      origin !== `http://${req.headers.get("host")}`) ||
    ["cross-site", "same-site"].includes(
      req.headers.get("sec-fetch-site") ?? "",
    )
  )
    return failure(403);
  if (
    req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  )
    return failure(415);
  const reader = req.body?.getReader();
  if (!reader) return failure(400);

  let input;
  try {
    const buffer = new Uint8Array(maxBytes);
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > maxBytes) {
        void reader.cancel().catch(() => {});
        return failure(413, "Message too large.");
      }
      buffer.set(value, size);
      size += value.length;
    }
    input = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        buffer.subarray(0, size),
      ),
    );
  } catch {
    return failure(400);
  }

  const { name, email, message } = input ?? {};
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 120 ||
    /[\r\n]/.test(name) ||
    typeof email !== "string" ||
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    typeof message !== "string" ||
    !message.trim() ||
    message.length > 5000 ||
    [name, email, message].some((field) => field.includes("\0"))
  ) {
    return failure(400, "Please check your name, email and message.");
  }

  const token = process.env.SANITY_CONTACT_WRITE_TOKEN;
  const apiKey = process.env.RESEND_API_KEY;
  if (
    !apiKey ||
    !token ||
    token === process.env.SANITY_API_READ_TOKEN ||
    process.env.CONTACT_DISABLED === "1"
  )
    return failure(503);
  if (rateLimited(req))
    return failure(429, "Please wait a minute before trying again.");

  try {
    // Only authenticated users can read dotted IDs in a public dataset.
    await client.withConfig({ token, useCdn: false }).create({
      _id: `contact.${crypto.randomUUID()}`,
      _type: "contactMessage",
      name,
      email,
      message,
      createdAt: new Date().toISOString(),
    });
  } catch {
    console.error("Contact storage failed");
    return failure(502);
  }

  try {
    const { error } = await new Resend(apiKey).emails.send({
      from: "Website Contact Form <onboarding@resend.dev>",
      to: "judelsonnoah@gmail.com",
      subject: `New Contact Message from ${name}`,
      text: `Name: ${name}\nEmail: ${email}\n\n${message}`,
    });
    if (error) throw new Error();
  } catch {
    console.error("Contact notification failed");
    return failure(502, "Message saved, but email notification failed.");
  }
  return NextResponse.json({ success: true });
}
