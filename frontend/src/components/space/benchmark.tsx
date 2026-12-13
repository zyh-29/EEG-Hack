import { useEffect, useState } from "react";
import { api } from "@/services/api";
import type { Distances, SpaceState } from "@/types";
import { Button } from "@/components/ui/button";

const fmt = (n?: number | null, digits = 1) => n == null ? "N/A" : n.toFixed(digits);
const field = "min-w-0 w-full rounded-lg bg-fill p-2 text-fg";
const yes = (v?: boolean) => v == null ? "–" : v ? "✓" : "×";

export function Benchmark({ state: s }: { state: SpaceState }) {
  const [input, setInput] = useState<Record<string,string>>({});
  const [measured, setMeasured] = useState<Distances>();
  const [download, setDownload] = useState<{url:string; name:string; id:string; format:string}>();
  useEffect(() => () => { if (download) URL.revokeObjectURL(download.url); }, [download]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const exp = s.experiment, t = s.timing;
  const perf = t?.performance;
  const d = exp?.distances ?? measured ?? s.distances;
  const pairs = ["AB", "AC", "BC"];
  const coords = ["X", "Y", "Z"];
  async function run(action: string) {
    setBusy(true);
    setError("");
    try {
      if (action === "reset" && !confirm("Clear this experiment and its samples?")) return;
      const truth = Object.fromEntries(pairs.filter(k=>input[k]).map(k=>[k, Number(input[k])]));
      const args = { truth, item: input.item?.trim() || null,
        point: coords.some(k => input[k]) ? coords.map(k=>input[k] ? Number(input[k]) : null) : null };
      if (action === "measure") setMeasured(await api.benchmark<Distances>(action, {truth}));
      else if (action === "csv" || action === "json") {
        const {content} = await api.benchmark<{content:string}>(action);
        if (!exp) return;
        const url = URL.createObjectURL(new Blob([content], {type: action==="csv" ? "text/csv" : "application/json"}));
        const name = "recall-" + exp.experiment_id + "." + action;
        setDownload({url, name, id: exp.experiment_id, format:action.toUpperCase()});
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
      } else {
        await api.benchmark(action, action==="start" ? args : {});
        if (action==="reset") { setMeasured(undefined); setInput({}); setDownload(undefined); }
      }
    } catch (e) { setError(e instanceof Error ? e.message : "Experiment failed"); }
    finally { setBusy(false); }
  }
  const value = (k:string) => <input aria-label={k+" meters"} className={field} type="number" step="any"
    placeholder={k+" m"} value={input[k] ?? ""} onChange={e=>{setInput({...input, [k]:e.target.value});setMeasured(undefined);}}/>;
  return <details className="border-t border-border py-3">
    <summary className="cursor-pointer py-1 text-sm font-medium">Fixed camera benchmark</summary>
    <div className="mt-2 space-y-3 leading-relaxed text-muted">
      <div className="rounded-xl bg-fill p-3">
        <b className="text-fg">{t?.mode} · {t?.waiting ? "Waiting" : t?.quality ?? "Waiting"}</b> · {fmt(t?.fps,2)} groups/s
        <p>Group {t?.group_id?.slice(0,8) ?? "N/A"} · Capture {fmt(t?.capture_skew_ms)} ms · upper {fmt(t?.upper_ms)} ms</p>
        <p>Receipt {fmt(t?.receipt_skew_ms)} ms · processing {fmt(s.update_ms)} ms</p>
        <p>Last valid {fmt(t?.last_valid_age_s)} s ago · scale {fmt(s.scale_factor,3)}</p>
        <p>Supports (m) {s.supports?.map(x=>fmt(x.size[1],3)).join(", ") || "N/A"}</p>
        <p className="text-warning">{t?.waiting || s.message || t?.warning}</p>
        {t?.rejected && t.waiting && <p>Rejected skew {fmt(t.rejected.capture_skew_ms)} ms</p>}
      </div>
      {perf && <div>
        <b>Process · {perf.reused ? "reused" : "full solve"}</b>
        <p>CPU {fmt(perf.process_cpu_pct)}% · GPU {fmt(perf.gpu_pct)}% · peak {fmt(perf.process_peak_mib)} MiB</p>
        <p>Analysis {fmt((t?.upload_Bps ?? 0)/1024)} KiB/s · buffer {fmt(perf.buffer_bytes/1024)} KiB</p>
        <p>Decode + rectify {fmt(perf.rectify_ms)} · detect {fmt(perf.detection_ms)} · depth {fmt(perf.depth_ms)} · fusion {fmt(perf.fusion_ms)} ms</p>
        <p>Oldest capture to result {fmt(perf.end_to_end_ms)} ms</p>
      </div>}
      {t?.references && <div>
        <b>Experimental background references</b>
        {Object.entries(t.references).map(([d,r])=><p key={d}>{t.buffers?.[d]?.role ?? d} · {r.state} · {r.points ?? r.inliers ?? "N/A"} points · held-out {fmt(r.held_out_px,2)} px · {fmt(r.translation_m,3)} m / {fmt(r.rotation_deg)}° {r.reason}</p>)}
        <p>Distances use saved calibration. It holds through shifts up to 20 cm / 6°; a bigger one that lasts three rounds pauses updates. Recalibrate after a mount moves to save a new baseline.</p>
      </div>}
      {t?.geometry && <div>
        <b>Spatial evidence · heuristic score</b>
        {t.geometry.matches.map((m,i)=><p key={i}>{m.name} · {fmt(m.score,2)} · {m.views} views · {m.points} points · {fmt(m.initial_px,2)} → {fmt(m.final_px,2)} px · {fmt(m.angle_deg)}° · Δ depth {fmt(m.depth_delta_m,3)} m · {m.rejected} rejected views</p>)}
        <p>Unmatched {t.geometry.unmatched ?? "N/A"}</p>
        {Object.entries(t.geometry.reasons).map(([why,n])=><p key={why}>{why} × {n}</p>)}
      </div>}
      {s.cameras.map(c=>{
        const b=t?.buffers?.[c.device_id], f=t?.frames?.[c.device_id];
        return <section className="border-b border-border pb-2" key={c.device_id}>
          <b className="text-fg">{c.camera_role} · {c.calibration}</b> · {f?.version.slice(0,8)}
          <p>Online {yes(c.online)} · Receiving {yes(c.receiving)} · Placed {yes(c.placed)}</p>
          <p>Mesh {c.triangles ?? "N/A"} · Tracking {yes(c.tracking)} · pose {fmt(c.pose_error_px,2)} px</p>
          <p>Depth scale {fmt(c.depth_scale,3)} · cross-view {fmt(c.cross_error,3)}</p>
          <p>Buffer {b?.count ?? "N/A"}/{t?.capacity ?? "N/A"} · dropped {b?.dropped ?? "N/A"} · frame #{f?.seq ?? "N/A"}</p>
          <p>Session {f?.session?.slice(0,8) ?? "N/A"}</p>
          <p>Age at selection {fmt(f?.age_ms)} ms · upload {fmt(f?.transport_ms)} ms</p>
          <p>Clock {fmt(f?.offset_ms)} ± {fmt(f?.uncertainty_ms)} ms · RTT {fmt(f?.rtt_ms)} ms</p>
        </section>;
      })}
      <fieldset disabled={busy || !!exp} className="space-y-2">
        <legend className="font-medium text-fg">Tape distances in meters · optional</legend>
        <div className="grid grid-cols-3 gap-2">{pairs.map(k=><label key={k}>{k}{value(k)}</label>)}</div>
        <Button size="sm" onClick={()=>void run("measure")}>Compare distances</Button>
        <label className="block">Single stationary item · exact label
          <input className={field} placeholder="mug" value={input.item ?? ""} onChange={e=>setInput({...input,item:e.target.value})}/>
        </label>
        <p>Optional base position · X, Y, Z in meters</p>
        <div className="grid grid-cols-3 gap-2">{coords.map(k=><span key={k}>{value(k)}</span>)}</div>
      </fieldset>
      {d && <>
        <p className="font-medium text-fg">Camera distances · m / cm</p>
        <table className="w-full text-center tabular-nums"><thead><tr><th></th>{["A","B","C"].map(k=><th key={k}>{k}</th>)}</tr></thead>
          <tbody>{["A","B","C"].map(a=><tr key={a}><th>{a}</th>{["A","B","C"].map(b=>{
            const x=d.pairs[[a,b].sort().join("")];
            return <td key={b} className="py-1">{a===b?"—":fmt(x.m,3)+" / "+fmt(x.cm)}</td>;
          })}</tr>)}</tbody></table>
        {pairs.map(k=>{const x=d.pairs[k];return <div key={k}>{k} signed {fmt(x.signed_m,3)} m · abs {fmt(x.abs_m,3)} m · {fmt(x.relative_pct)}%</div>;})}
        <p>n={d.n} · MAE {fmt(d.mae_m,3)} · RMSE {fmt(d.rmse_m,3)} · max {fmt(d.max_m,3)} m</p>
      </>}
      <p>Keep Space open. Export before changing modes or restarting. No camera images are exported.</p>
      {exp && <p>{exp.ended ? "Stopped" : "Recording"} · {exp.samples}/{exp.limit} samples<br/>
        Mean item error {fmt(exp.mean_error_m,3)} m · step {fmt(exp.mean_step_m,3)} m · duplicate fraction {fmt(exp.duplicate_rate,3)}</p>}
      <fieldset disabled={busy} className="flex flex-wrap gap-2">
        {(!exp ? ["start"] : exp.ended ? ["json","csv","reset"] : ["stop"]).map(a=>
          <Button size="sm" key={a} onClick={()=>void run(a)}>
            {a==="json" || a==="csv" ? "Export "+a.toUpperCase() : a[0].toUpperCase()+a.slice(1)+" experiment"}
          </Button>)}
      </fieldset>
      {download && download.id===exp?.experiment_id &&
        <p role="status">File ready · <a className="underline text-accent" href={download.url} download={download.name}>
          Download {download.format} again
        </a></p>}
      <p role="alert" className="text-warning">{error}</p>
    </div>
  </details>;
}
