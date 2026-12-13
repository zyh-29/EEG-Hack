import { api } from "@/services/api";

import { estimate, type Sample } from "./clock-estimate";
export { clockFields } from "./clock-estimate";

export async function measureClock(signal: AbortSignal) {
  const samples: Sample[] = [];
  for (let i=0; i<5 && !signal.aborted; i++) {
    const wall = Date.now(), at = performance.now();
    try {
      const res = await api.cameraClock(AbortSignal.any([signal, AbortSignal.timeout(1200)]));
      const rtt = performance.now()-at;
      if (rtt<800 && Math.abs(Date.now()-wall-rtt)<10)
        samples.push({ at, wall, rtt, offset: res.server_ms-wall-rtt/2 });
    } catch { /* Older servers can still use best effort. */ }
  }
  return estimate(samples);
}
