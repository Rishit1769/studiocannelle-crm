import type { NextConfig } from "next";

const baseSecurityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  // Ignored by browsers over plain HTTP, so local development is unaffected.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  // Minimal clickjacking CSP only; no broad script/style CSP that would break
  // Next.js runtime features.
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
];

// Token-bearing pages must never leak a URL in a Referer header. These entries
// are listed after the global headers so Referrer-Policy: no-referrer wins.
const tokenPageHeaders = [
  { key: "Cache-Control", value: "no-store, max-age=0" },
  { key: "Pragma", value: "no-cache" },
  { key: "Referrer-Policy", value: "no-referrer" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [
      { source: "/:path*", headers: baseSecurityHeaders },
      { source: "/activate", headers: tokenPageHeaders },
      { source: "/activate/:path*", headers: tokenPageHeaders },
      { source: "/recover", headers: tokenPageHeaders },
      { source: "/recover/:path*", headers: tokenPageHeaders },
      { source: "/portal/:path*", headers: tokenPageHeaders },
    ];
  },
};

export default nextConfig;
