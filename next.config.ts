import type { NextConfig } from "next";

// خطاهای TypeScript بیلد production را نباید رد کنند
const nextConfig: NextConfig = {
  output: "standalone",
  // Keep JS/CSS requests scoped to the release, including lazy-loaded chunks.
  deploymentId: process.env.NEXT_DEPLOYMENT_ID || "pv-ov-multi-1",
  reactStrictMode: false,
  poweredByHeader: false,
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'no-referrer' },
        { key: 'Strict-Transport-Security', value: 'max-age=86400' },
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        { key: 'Content-Security-Policy', value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'" },
        { key: 'Content-Security-Policy-Report-Only', value: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob: https:; connect-src 'self'" },
      ],
    }];
  },
};

export default nextConfig;
