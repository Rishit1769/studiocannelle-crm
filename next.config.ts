import type { NextConfig } from "next";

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
      { source: "/activate", headers: tokenPageHeaders },
      { source: "/activate/:path*", headers: tokenPageHeaders },
      { source: "/recover", headers: tokenPageHeaders },
      { source: "/recover/:path*", headers: tokenPageHeaders },
    ];
  },
};

export default nextConfig;
