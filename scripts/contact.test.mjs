import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Compile only the handler, with no real SDK, credentials or network in scope.
const source = readFileSync(
  new URL("../src/app/api/contact/route.ts", import.meta.url),
  "utf8",
);
const js = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
function fixture() {
  const env = {
    VERCEL: "1",
    SANITY_API_READ_TOKEN: "viewer",
    SANITY_CONTACT_WRITE_TOKEN: "writer",
    RESEND_API_KEY: "fixture",
  };
  const documents = [],
    emails = [];
  const mocks = {
    "next/server": { NextResponse: Response },
    "@/sanity/lib/client": {
      client: {
        withConfig({ token }) {
          assert.equal(token, "writer");
          return { create: async (doc) => documents.push(doc) };
        },
      },
    },
    resend: {
      Resend: class {
        emails = {
          send: async (mail) => {
            emails.push(mail);
            return { error: null };
          },
        };
      },
    },
  };
  const route = {};
  runInNewContext(js, {
    process: { env },
    require: (key) => mocks[key],
    exports: route,
    crypto,
    TextDecoder,
  });
  const send = (fields = {}, ip = "192.0.2.1") =>
    route.POST(
      new Request("https://example.org/api/contact", {
        method: "POST",
        headers: {
          host: "example.org",
          origin: "https://example.org",
          "content-type": "application/json",
          "x-vercel-forwarded-for": ip,
        },
        body: JSON.stringify({
          name: "Sample",
          email: "test@example.org",
          message: "<example>",
          ...fields,
        }),
      }),
    );
  return { env, documents, emails, send };
}
test("contact rejects disabled, shared and missing credentials without writes", async () => {
  const { env, send, documents, emails } = fixture();
  env.CONTACT_DISABLED = "1";
  assert.equal((await send()).status, 503);
  delete env.CONTACT_DISABLED;
  env.SANITY_CONTACT_WRITE_TOKEN = env.SANITY_API_READ_TOKEN;
  assert.equal((await send()).status, 503);
  delete env.SANITY_CONTACT_WRITE_TOKEN;
  assert.equal((await send()).status, 503);
  assert.equal(documents.length + emails.length, 0);
});
test("contact limits accepted attempts, uses private IDs and plain text", async () => {
  const { send, documents, emails } = fixture();
  assert.equal((await send({ name: "a\nb" })).status, 400);
  for (let i = 0; i < 5; i++)
    assert.equal((await send({ _id: "public", _type: "other" })).status, 200);
  assert.equal((await send()).status, 429);
  assert.equal(documents.length, 5);
  assert.equal(emails.length, 5);
  assert.match(documents[0]._id, /^contact\./);
  assert.equal(documents[0]._type, "contactMessage");
  assert.match(emails[0].text, /<example>/);
  assert.equal(emails[0].html, undefined);
  assert.equal((await send({}, "192.0.2.2")).status, 200);
});
