"use client";

import { LogOut, Smartphone, Video } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useHealth } from "@/hooks/use-health";
import { useLocked, usePlan } from "@/hooks/use-plan";
import { PageHeader } from "@/components/layout/page-header";
import { ACCOUNT, LIBRARY } from "@/components/layout/nav";
import { ListGroup, ListRow } from "@/components/ui/list";
import type { HealthResponse } from "@/types";

const READY: Record<string, string> = {
  ready: "Ready",
  connected: "Ready",
  loading: "Loading",
  not_loaded: "Loading",
  downloading: "Downloading",
  off: "Off",
  error: "Not working",
};
const say = (status: string) => READY[status] ?? status;

function System({ health }: { health: HealthResponse }) {
  return (
    <ListGroup title="System" footer={health.errors.length ? health.errors.join(" · ") : undefined}>
      <ListRow label="Finding objects" value={health.vision_mode === "mock" ? "Off (test mode)" : say(health.vision_status)} />
      <ListRow label="Recognizing my items" value={say(health.item_recognition)} />
      <ListRow label="Search by meaning" value={say(health.semantic_search)} />
      <ListRow label="Memories are kept" value={health.storage_mode === "local" ? "On this computer" : "In the cloud"} />
    </ListGroup>
  );
}

export default function MorePage() {
  const { health, loading } = useHealth();
  const { status } = usePlan();
  const { enabled, email, signOut } = useAuth();
  const isLocked = useLocked();
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="More" />
      <div className="space-y-8">
        <ListGroup>
          {LIBRARY.map((n) => (
            <ListRow key={n.href} href={n.href} icon={n.icon} label={n.label} value={isLocked(n.feature) ? "Upgrade" : undefined} />
          ))}
        </ListGroup>

        <ListGroup title="This device">
          <ListRow href="/station" icon={Smartphone} label="Use as a camera" />
          <ListRow href="/camera" icon={Video} label="Take a single picture" />
        </ListGroup>

        <ListGroup title={enabled ? (email ?? "Account") : undefined}>
          {ACCOUNT.map((n) => (
            <ListRow key={n.href} href={n.href} icon={n.icon} label={n.label} value={status?.enforced ? status.plan.name : undefined} />
          ))}
          {enabled && (
            <li>
              <button
                type="button"
                onClick={() => void signOut()}
                className="relative flex min-h-12 w-full items-center gap-3 px-4 text-left text-sm text-danger hover:bg-fill"
              >
                <LogOut className="size-5" strokeWidth={1.75} /> Sign out
              </button>
            </li>
          )}
        </ListGroup>

        {health ? (
          <System health={health} />
        ) : (
          <ListGroup title="System">
            <ListRow label="Recall computer" value={loading ? "Connecting" : "Offline"} />
          </ListGroup>
        )}
      </div>
    </div>
  );
}
