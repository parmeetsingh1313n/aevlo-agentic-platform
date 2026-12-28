import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1"],
  reactStrictMode: true,
  outputFileTracingIncludes: {
    // Playwright loads this registry by a computed path when the API module starts.
    "/api/**": ["./node_modules/playwright-core/browsers.json"],
  },
  outputFileTracingExcludes: {
    // Browser profiles are runtime state and can contain locked session files.
    "/**": [".local-browser-profiles/**/*"],
  },
  serverExternalPackages: ["steel-sdk", "playwright"],
};

export default nextConfig;
