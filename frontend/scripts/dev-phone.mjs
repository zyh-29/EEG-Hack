#!/usr/bin/env node
// Serve the app over HTTPS on the local network so a phone can use its camera.
//
// Phone browsers only allow camera access on HTTPS pages. This creates a
// self-signed certificate for this machine's LAN address (once, with openssl,
// into ./certificates/, which is gitignored) and starts `next dev` with it.
// Nothing is exposed beyond your Wi-Fi network.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = process.env.PORT ?? "3000";
const dir = path.resolve("certificates");
const key = path.join(dir, "phone-key.pem");
const cert = path.join(dir, "phone-cert.pem");
const stamp = path.join(dir, "phone-hosts.txt");

const ips = Object.values(os.networkInterfaces())
  .flat()
  .filter((i) => i && i.family === "IPv4" && !i.internal)
  .map((i) => i.address);
if (!ips.length) {
  console.error("No network connection found. Connect this computer to Wi-Fi first.");
  process.exit(1);
}

const hosts = ["localhost", ...ips].join(",");
const fresh = existsSync(cert) && existsSync(stamp) && readFileSync(stamp, "utf8") === hosts;
if (!fresh) {
  mkdirSync(dir, { recursive: true });
  const san = ["DNS:localhost", "IP:127.0.0.1", ...ips.map((ip) => `IP:${ip}`)].join(",");
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "30",
     "-keyout", key, "-out", cert, "-subj", "/CN=Recall local dev", "-addext", `subjectAltName=${san}`],
    { stdio: "ignore" },
  );
  writeFileSync(stamp, hosts);
}

console.log("\n  Stop any other `npm run dev` in this folder first (only one can run).");
console.log("  Keep the backend running on port 8000.\n");
console.log("  Open on your phone (same Wi-Fi):");
for (const ip of ips) console.log(`    https://${ip}:${PORT}/camera`);
console.log("\n  The certificate is self-signed, so the phone warns once:");
console.log("    iPhone Safari: Show Details > visit this website");
console.log("    Android Chrome: Advanced > Proceed\n");

const child = spawn(
  "npx",
  ["next", "dev", "-H", "0.0.0.0", "-p", PORT, "--experimental-https",
   "--experimental-https-key", key, "--experimental-https-cert", cert],
  { stdio: "inherit" },
);
child.on("exit", (code) => process.exit(code ?? 0));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
