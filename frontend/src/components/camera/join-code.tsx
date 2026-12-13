"use client";

import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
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
      <div className="space-y-2 text-sm">
        <p className="text-base font-semibold text-fg">Phones can’t join yet</p>
        <p className="text-subtle">Recall has to be started in phone mode first. Then a code to scan appears here.</p>
        <details className="group/phone text-subtle">
          <summary className="flex min-h-8 list-none items-center gap-1 text-accent [&::-webkit-details-marker]:hidden">
            How to start phone mode <ChevronRight className="size-4 transition-transform group-open/phone:rotate-90" />
          </summary>
          On the Recall computer, stop Recall, run <code className="font-mono text-xs text-fg">scripts/demo.sh</code> in its folder, then
          open this page again.
        </details>
      </div>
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
