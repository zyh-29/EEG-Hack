import os from "node:os";
import type { NextConfig } from "next";

// The browser calls /api/* on the same origin and Next forwards it to FastAPI.
// One address works on the laptop and on a phone on the same Wi-Fi.
const BACKEND_URL = (process.env.BACKEND_URL ?? "http://127.0.0.1:8000").replace(/\/$/, "");

/** This machine's LAN IPv4 addresses, so a phone can load the dev server. */
function lanAddresses(): string[] {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === "IPv4" && !i.internal)
    .map((i) => i.address);
}

const nextConfig: NextConfig = {
  cacheComponents: true,
  devIndicators: false, // the demo runs the dev server; its badge would cover the phone tab bar
  partialPrefetching: true,
  // The layout shows the sign-in screen instead of the page while signed out. That
  // is intended; by default Next reports it with a badge over the phone tab bar.
  experimental: { instantInsights: { validationLevel: "manual-warning" } },
  // Shown as a QR code, so a phone can join without typing (local demo only).
  env: process.env.VERCEL ? {} : { NEXT_PUBLIC_LAN_ADDRESS: lanAddresses()[0] ?? "" },
  allowedDevOrigins: lanAddresses(),
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${BACKEND_URL}/api/:path*` }];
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
