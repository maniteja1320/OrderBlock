import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    // Marker for Next.js security agent upgrade (16.4.2 → 16.4.6).
    agentUpgrade: "security",
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
