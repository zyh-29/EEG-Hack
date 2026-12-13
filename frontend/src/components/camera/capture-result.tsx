import { CheckCircle2, Info } from "lucide-react";
import { formatConfidence } from "@/lib/format";
import { describePlace } from "@/lib/place";
import { AnnotatedImage } from "@/components/memory/annotated-image";
import { SourceBadge } from "@/components/memory/source-badge";
import type { CaptureResponse } from "@/types";

export function CaptureResult({ result }: { result: CaptureResponse }) {
  const { frame } = result;
  return (
    <div className="animate-fade-in space-y-4">
      <div className="flex items-center gap-2 text-xs text-success">
        <CheckCircle2 className="size-3.5" />
        Saved to memory · {result.observations_created} thing
        {result.observations_created === 1 ? "" : "s"} found
      </div>

      <AnnotatedImage
        src={frame.image_url}
        alt="Captured frame"
        aspect={frame.width / frame.height}
        annotations={frame.observations
          .filter((o) => o.bounding_box)
          .map((o) => ({
            id: o.id,
            label: o.object_name ?? "object",
            box: o.bounding_box!,
            demo: o.source === "mock_demo",
          }))}
      />

      <div className="flex gap-2 rounded-lg border border-border bg-bg/60 px-3 py-2.5 text-[12px] leading-relaxed text-subtle">
        <Info className="mt-px size-3.5 shrink-0" />
        <span>
          {result.analysis_note}
          {result.scene_description && <> · {result.scene_description}</>}
        </span>
      </div>

      <div className="space-y-1.5">
        <h3 className="text-xs font-medium text-muted">In this picture</h3>
        {frame.observations.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {frame.observations.map((o) => (
              <li key={o.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                <span className="text-fg">{o.object_name}</span>
                <SourceBadge source={o.source} />
                <span className="ml-auto truncate text-xs text-subtle">{describePlace(o.location_description)}</span>
                <span className="text-[12px] text-subtle">{formatConfidence(o.confidence)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-subtle">
            Nothing was recognized. Add a name next time, and you can search for it.
          </p>
        )}
      </div>
    </div>
  );
}
