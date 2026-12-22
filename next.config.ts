import type { NextConfig } from "next";
import { dataset, projectId } from "./src/sanity/env";

const production = process.env.NODE_ENV === "production";
const baseline = "base-uri 'self'; object-src 'none'; frame-ancestors 'self'";
const common = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "geolocation=(), payment=(), usb=()" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Content-Security-Policy", value: baseline },
];

function policy(studio: boolean) {
  const api = `https://${projectId}.api.sanity.io https://${projectId}.apicdn.sanity.io`;
  const services = studio
    ? ` https://api.sanity.io https://cdn.sanity.io wss://${projectId}.api.sanity.io`
    : "";
  return [
    baseline,
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'" +
      (studio ? " https://core.sanity-cdn.com" : ""),
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob: https://cdn.sanity.io",
    `connect-src 'self' ${api}${services}`,
    `frame-src ${studio ? "'self' https://www.sanity.io" : "'none'"}`,
    `worker-src ${studio ? "'self' blob:" : "'none'"}`,
    "form-action 'self'",
  ].join("; ");
}

const nextConfig: NextConfig = {
  poweredByHeader: false,
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "cdn.sanity.io",
        port: "",
        pathname: `/images/${projectId}/${dataset}/**`,
      },
    ],
  },
  async headers() {
    return [
      { source: "/:path*", headers: common },
      {
        source: "/api/draft-mode/:path*",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      ...(production
        ? [
            // Presentation and the Vercel preview toolbar need separate testing.
            {
              source: "/:path((?!studio(?:/|$)).*)",
              missing: [{ type: "cookie" as const, key: "__prerender_bypass" }],
              headers: [
                {
                  key:
                    process.env.VERCEL_ENV === "preview"
                      ? "Content-Security-Policy-Report-Only"
                      : "Content-Security-Policy",
                  value: policy(false),
                },
              ],
            },
            {
              source: "/:path((?!studio(?:/|$)).*)",
              has: [{ type: "cookie" as const, key: "__prerender_bypass" }],
              headers: [
                {
                  key: "Content-Security-Policy-Report-Only",
                  value: policy(false),
                },
              ],
            },
            {
              source: "/studio/:path*",
              headers: [
                {
                  key: "Content-Security-Policy-Report-Only",
                  value: policy(true),
                },
              ],
            },
          ]
        : []),
    ];
  },
};
export default nextConfig;
