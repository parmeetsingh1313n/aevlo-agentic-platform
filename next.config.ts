import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  outputFileTracingExcludes: {
    // Browser profiles are runtime state and can contain locked session files.
    "/**": [".local-browser-profiles/**/*"],
  },
  serverExternalPackages: ["steel-sdk", "playwright"],
};

export default nextConfig;
