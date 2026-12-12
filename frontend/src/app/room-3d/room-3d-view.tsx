"use client";

import { api } from "@/services/api";
import { GatedFeature } from "@/components/billing/gated-feature";
import { Card, CardHeader } from "@/components/ui/card";

export function Room3DView() {
  return (
    <GatedFeature title="3D room" load={api.room3d}>
      {(data) =>
        data.objects.length > 0 && (
          <Card>
            <CardHeader title="Objects that will appear in your room" />
            <ul className="divide-y divide-border text-sm">
              {data.objects.map((o) => (
                <li key={o.name} className="flex justify-between gap-4 px-5 py-2.5">
                  <span className="text-fg">{o.name}</span>
                  <span className="truncate text-subtle">{o.location ?? "position unknown"}</span>
                </li>
              ))}
            </ul>
          </Card>
        )
      }
    </GatedFeature>
  );
}
