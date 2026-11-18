import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@trading/shared"],
  reactStrictMode: true,
};

export default config;
