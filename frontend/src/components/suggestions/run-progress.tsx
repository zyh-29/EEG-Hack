import { Check, Globe } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/cn";
import type { SuggestionRun, SuggestionRunStatus, SuggestionSource } from "@/types";

const STEPS: Record<"restock" | "trending", { status: SuggestionRunStatus; label: string }[]> = {
  restock: [
    { status: "profiling", label: "Read shelves" },
    { status: "linking", label: "Find sellers" },
  ],
  trending: [
    { status: "profiling", label: "Read shelves" },
    { status: "browsing", label: "Check stores" },
    { status: "scoring", label: "Rank products" },
    { status: "linking", label: "Find sellers" },
  ],
};

/** How far a run is, and the cloud browsers it is using right now. */
export function RunProgress({ run, mode }: { run: SuggestionRun; mode: "restock" | "trending" }) {
  const steps = STEPS[mode];
  const now = steps.findIndex((s) => s.status === run.status);
  const kind = run.status === "linking" ? "link" : "trend";
  // Keyed by position: a failed list falls back to another of the same store, so
  // store and category repeat, and sources are only ever added at the end.
  const sources = run.sources.map((s, i) => ({ s, i })).filter(({ s }) => s.kind === kind);
  const ended = sources.filter(({ s }) => ["done", "failed", "skipped"].includes(s.status)).length;
  return (
    <Card className="px-5 py-4">
      <ol className="flex flex-wrap gap-x-6 gap-y-2" aria-label="Progress">
        {steps.map((step, i) => (
          <li
            key={step.status}
            aria-current={i === now ? "step" : undefined}
            className={cn("flex items-center gap-2 text-sm", i === now ? "font-medium text-fg" : "text-subtle")}
          >
            {i < now ? (
              <Check className="size-4 text-success" />
            ) : i === now ? (
              <Spinner className="size-4" />
            ) : (
              <span className="mx-1 size-2 rounded-full bg-fill" />
            )}
            {step.label}
            {i === now && sources.length > 0 && (
              <span className="text-xs font-normal text-subtle tabular-nums">
                {ended} of {sources.length}
              </span>
            )}
          </li>
        ))}
      </ol>
      {sources.length > 0 && (
        <ul className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {sources.map(({ s, i }) => (
            <BrowserTile key={i} source={s} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function tileText(s: SuggestionSource): string {
  if (s.status === "done") return s.kind === "link" ? "Found" : `${s.offers} product${s.offers === 1 ? "" : "s"} read`;
  if (s.error) return s.error;
  if (s.status === "failed" || s.status === "skipped") return "Not found";
  if (s.status === "queued") return "Waiting for a browser";
  return s.status === "searching" ? "Searching…" : "Opening…";
}

function BrowserTile({ source: s }: { source: SuggestionSource }) {
  const live = s.watch_url && (s.status === "browsing" || s.status === "extracting");
  return (
    <li className="min-w-0">
      <div className="relative aspect-video overflow-hidden rounded-xl bg-fill">
        {live ? (
          <iframe
            src={s.watch_url!}
            title={`Live browser on ${s.source}`}
            className="absolute inset-0 size-full border-0"
            allow="clipboard-write"
            sandbox="allow-scripts allow-same-origin"
          />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-4 text-center text-xs text-subtle">
            {s.status === "done" ? <Check className="size-5 text-success" /> : <Globe className="size-5" />}
            <span className="line-clamp-2">{tileText(s)}</span>
          </div>
        )}
      </div>
      <p className="mt-1.5 truncate px-1 text-xs text-subtle">
        <span className="font-medium text-fg">{s.source}</span> · <span className={cn(s.kind === "trend" && "capitalize")}>{s.category}</span>
      </p>
    </li>
  );
}
