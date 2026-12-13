/**
 * A loud two-tone wail made with Web Audio (no sound files).
 * Browsers only allow sound after the person has tapped or typed, so
 * unlock() must be called from a user gesture before start() can be heard.
 */
export class Siren {
  private ctx: AudioContext | null = null;
  private nodes: { stop: () => void } | null = null;

  get ready(): boolean {
    return this.ctx?.state === "running";
  }

  get playing(): boolean {
    return this.nodes !== null;
  }

  /** Call from a click, tap or key press. Resolves true once sound can play. */
  async unlock(): Promise<boolean> {
    try {
      if (!this.ctx) {
        const Ctor =
          window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return false;
        this.ctx = new Ctor();
      }
      if (this.ctx.state === "suspended") await this.ctx.resume();
      return this.ctx.state === "running";
    } catch {
      return false; // No audio on this device.
    }
  }

  /** Two short notes for a warning: worth a look, not an alarm. */
  chime(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running" || this.nodes) return;
    [660, 880].forEach((hz, i) => {
      const at = ctx.currentTime + i * 0.18;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = hz;
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(0.25, at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, at + 0.35);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(at);
      o.stop(at + 0.4);
      o.onended = () => g.disconnect();
    });
  }

  start(): boolean {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running" || this.nodes) return this.nodes !== null;
    const out = ctx.createGain();
    out.gain.setValueAtTime(0, ctx.currentTime);
    out.gain.linearRampToValueAtTime(0.32, ctx.currentTime + 0.05);
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 3200;
    filter.connect(out);
    out.connect(ctx.destination);

    // A slow wail (sweeping up and down) plus a fast warble on top.
    const lfo = ctx.createOscillator();
    lfo.type = "triangle";
    lfo.frequency.value = 0.9;
    const depth = ctx.createGain();
    depth.gain.value = 380;
    lfo.connect(depth);

    const oscs = (["sawtooth", "square"] as OscillatorType[]).map((type, i) => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = 980;
      o.detune.value = i === 0 ? 0 : 8;
      depth.connect(o.frequency);
      const g = ctx.createGain();
      g.gain.value = i === 0 ? 0.55 : 0.3;
      o.connect(g);
      g.connect(filter);
      return o;
    });
    const now = ctx.currentTime;
    lfo.start(now);
    oscs.forEach((o) => o.start(now));
    this.nodes = {
      stop: () => {
        const t = ctx.currentTime;
        out.gain.cancelScheduledValues(t);
        out.gain.setValueAtTime(out.gain.value, t);
        out.gain.linearRampToValueAtTime(0, t + 0.08);
        [lfo, ...oscs].forEach((o) => o.stop(t + 0.1));
        setTimeout(() => out.disconnect(), 200);
      },
    };
    return true;
  }

  stop(): void {
    this.nodes?.stop();
    this.nodes = null;
  }

  dispose(): void {
    this.stop();
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }
}
