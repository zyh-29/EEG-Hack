import { api } from "@/services/api";

type Sample = { rtt: number; offset: number; wall: number; at: number };
const median = (xs: number[]) => xs.sort((a,b) => a-b)[Math.floor(xs.length/2)];

/** Offset sign is server minus phone. RTT includes proxy and scheduling delay. */
export function estimate(samples: Sample[]) {
  if (samples.length < 3) return null;
  const fast = [...samples].sort((a,b) => a.rtt-b.rtt).slice(0,3);
  const offset = median(fast.map(s => s.offset));
  const uncertainty = Math.max(...fast.map(s => s.rtt/2 + Math.abs(s.offset-offset))) + 1;
  return { ...fast[0], offset, uncertainty };
}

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

export function clockFields(sample: ReturnType<typeof estimate>, now: number, wall: number) {
  if (!sample) return {};
  const elapsed = now-sample.at;
  if (elapsed>45000 || Math.abs(wall-sample.wall-elapsed)>15 || Math.abs(sample.offset)>86400000) return {};
  return {
    clock_rtt_ms: String(sample.rtt),
    clock_offset_ms: String(sample.offset),
    // Allow 100 ppm drift until the next probe.
    clock_uncertainty_ms: String(sample.uncertainty+elapsed*0.0001),
  };
}
