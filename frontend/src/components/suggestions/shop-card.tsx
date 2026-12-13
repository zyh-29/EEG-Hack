import { Cctv, ChevronDown, Gamepad2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import type { ShopProfile, SuggestionShelfSource } from "@/types";

/** What Recall thinks the shop sells, in one line; the details open below it. */
export function ShopCard({
  profile,
  source,
  onSource,
}: {
  profile: ShopProfile;
  source: SuggestionShelfSource;
  onSource: (next: SuggestionShelfSource) => void;
}) {
  const count = profile.stocked.length;
  const facts = count > 0 ? [`${count} product${count === 1 ? "" : "s"}`, profile.price_band].filter(Boolean).join(" · ") : "No products seen yet";
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-fg">{count > 0 ? profile.summary || profile.store_type : "Your shop"}</h2>
          <p className="mt-0.5 text-xs text-subtle">{facts}</p>
        </div>
        <Segmented
          label="Shelves from"
          value={source}
          onChange={onSource}
          className="max-sm:w-full"
          options={[
            { value: "simulator", label: "Simulator", icon: <Gamepad2 className="size-3.5" /> },
            { value: "cameras", label: "My cameras", icon: <Cctv className="size-3.5" /> },
          ]}
        />
      </div>
      {count > 0 && (
        <details className="group border-t border-border">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between px-5 text-xs font-medium text-muted select-none [&::-webkit-details-marker]:hidden">
            What&apos;s on your shelves
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
          </summary>
          <div className="space-y-4 px-5 pt-1 pb-5">
            <ul className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
              {profile.categories.map((c) => (
                <li key={c.name} className="min-w-0">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-sm font-medium text-fg capitalize">{c.name}</span>
                    <span className="text-xs text-subtle tabular-nums">{Math.round(c.share * 100)}%</span>
                  </div>
                  <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-fill">
                    <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(2, c.share * 100)}%` }} />
                  </div>
                  <p className="mt-1.5 truncate text-xs text-subtle">{c.items.join(", ")}</p>
                </li>
              ))}
            </ul>
            {profile.fast_movers.length > 0 && (
              <p className="text-xs text-subtle">
                Selling fastest: <span className="text-fg">{profile.fast_movers.join(", ")}</span>
              </p>
            )}
            {profile.coarse_labels.length > 0 && (
              <p className="text-xs text-subtle">
                Too general to say much: <span className="text-fg">{profile.coarse_labels.join(", ")}</span>. Add them as My items for
                sharper suggestions.
              </p>
            )}
          </div>
        </details>
      )}
    </Card>
  );
}
