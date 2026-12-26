import type { NextConfig } from "next";

const flaskUrl = process.env.GEOPORT_FLASK_URL || "http://127.0.0.1:54321";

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
    return [
      {
        source: "/api/geoport/:path*",
        destination: `${flaskUrl}/:path*`,
      },
    ];
  },
};

export default nextConfig;
