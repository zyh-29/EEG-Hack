#!/usr/bin/env node
// Serve the app over HTTPS on the local network so a phone can use its camera.
//
// Phone browsers only allow camera access on HTTPS pages. This creates a
// self-signed certificate for this machine's LAN address (once, with openssl,
// into ./certificates/, which is gitignored) and starts `next dev` with it.
// Use only on a trusted private network. The listener binds all interfaces.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import os from "node:os";
import path from "node:path";

const PORT = process.env.PORT ?? "3000";
const dir = path.resolve("certificates");
const { values } = parseArgs({ options: { cert: { type: "string" }, key: { type: "string" } } });
if (Boolean(values.cert) !== Boolean(values.key)) throw new Error("Supply both --cert and --key.");
const key = values.key ?? path.join(dir, "phone-key.pem");
const cert = values.cert ?? path.join(dir, "phone-cert.pem");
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
const valid = existsSync(key) && existsSync(cert) &&
  spawnSync("openssl", ["x509", "-in", cert, "-checkend", "60", "-noout"]).status === 0;
if (values.cert && !valid) throw new Error("Check the supplied key and certificate paths and certificate expiry.");
const fresh = values.cert || (valid && existsSync(stamp) && readFileSync(stamp, "utf8") === hosts);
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
for (const ip of ips) console.log(`    https://${ip}:${PORT}/station`);
console.log("  Use a private LAN. Each phone must trust the certificate for its exact LAN address.");
console.log("  See docs/stage1-multi-camera.md for iOS/Android trust and the three-phone checklist.\n");

const child = spawn(
  "npx",
  ["next", "dev", "-H", "0.0.0.0", "-p", PORT, "--experimental-https",
   "--experimental-https-key", key, "--experimental-https-cert", cert],
  { stdio: "inherit" },
);
child.on("exit", (code) => process.exit(code ?? 0));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
