import type { NextConfig } from "next";

const configuredFlaskUrl = process.env.GEOPORT_FLASK_URL;
const isVercel = process.env.VERCEL === "1";
const flaskUrl = configuredFlaskUrl || (isVercel ? "" : "http://127.0.0.1:54321");

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async rewrites() {
    if (!flaskUrl) {
      return [];
    }
    return [
      {
        source: "/api/geoport/:path*",
        destination: `${flaskUrl}/:path*`,
      },
    ];
  },
};

export default nextConfig;
