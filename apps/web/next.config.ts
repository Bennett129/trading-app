import type { NextConfig } from "next";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";

const config: NextConfig = {
  transpilePackages: ["@trading/shared"],
  reactStrictMode: true,
  // The browser only ever talks to this origin; /api/* is proxied to the Fastify API so session
  // cookies are first-party and no CORS is needed.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_INTERNAL_URL}/api/:path*` }];
  },
};

export default config;
