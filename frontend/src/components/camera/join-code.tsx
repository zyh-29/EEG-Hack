"use client";

import { useEffect, useState } from "react";
import { renderSVG } from "uqr";

/** The address a phone has to open, as a code to scan. On the Recall computer
 * itself the page is open as "localhost", which means nothing to a phone, so the
 * computer's network address is used instead. */
function stationUrl(): string | null {
  const { protocol, hostname, port, origin } = window.location;
  if (hostname !== "localhost" && hostname !== "127.0.0.1") return protocol === "https:" ? `${origin}/station` : null;
  const ip = process.env.NEXT_PUBLIC_LAN_ADDRESS;
  return ip && protocol === "https:" ? `https://${ip}${port ? `:${port}` : ""}/station` : null;
}

export function JoinCode() {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- window is client-only
    setUrl(stationUrl());
  }, []);
  if (url === undefined) return null;
  if (url === null)
    return (
      <p className="text-sm text-subtle">
        Phones need a secure address. Start Recall with <code className="font-mono text-fg">scripts/demo.sh</code>, then open this page
        again for a code to scan.
      </p>
    );
  return (
    <div className="flex flex-col items-center gap-5 text-center sm:flex-row sm:text-left">
      <div
        role="img"
        aria-label={`QR code for ${url}`}
        className="size-44 shrink-0 rounded-2xl bg-white p-3 [&>svg]:size-full"
        dangerouslySetInnerHTML={{ __html: renderSVG(url, { border: 0 }) }}
      />
      <div className="min-w-0 space-y-2 text-sm text-muted">
        <p className="text-base font-semibold text-fg">Scan with a phone</p>
        <p>Use a phone on the same Wi-Fi or hotspot. Accept the certificate warning once, name the camera and tap Start.</p>
        <p className="text-xs break-all text-subtle select-all">{url}</p>
      </div>
    </div>
  );
}
