"use client";

import { CircleUserRound, Hand, Smartphone, Video } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useHealth } from "@/hooks/use-health";
import { useLocked, usePlan } from "@/hooks/use-plan";
import { PageHeader } from "@/components/layout/page-header";
import { navFor } from "@/components/layout/nav";
import { ModeSwitcher } from "@/components/layout/mode-switcher";
import { ThemeSwitch } from "@/components/layout/theme-switch";
import { useAppMode } from "@/hooks/use-app-mode";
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
  const { enabled, name, email } = useAuth();
  const isLocked = useLocked();
  const { mode, businessType } = useAppMode();
  const { library, account } = navFor(mode, businessType);
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="More" />
      <div className="space-y-8">
        <ListGroup>
          {library.map((n) => (
            <ListRow key={n.href} href={n.href} icon={n.icon} label={n.label} value={isLocked(n.feature) ? "Upgrade" : undefined} />
          ))}
        </ListGroup>

        <ModeSwitcher />

        <section>
          <h2 className="mb-2 px-4 text-xs text-subtle">Appearance</h2>
          <ThemeSwitch className="bg-surface shadow-card" />
        </section>

        <ListGroup title="This device">
          <ListRow href="/station" icon={Smartphone} label="Use as a camera" />
          <ListRow href="/camera" icon={Video} label="Take a single picture" />
        </ListGroup>

        <ListGroup title="Account">
          {enabled && <ListRow href="/account" icon={CircleUserRound} label={name ?? email ?? "Account"} />}
          {account.map((n) => (
            <ListRow key={n.href} href={n.href} icon={n.icon} label={n.label} value={status?.enforced ? (status.plan?.name ?? "Trial ended") : undefined} />
          ))}
          <ListRow href="/privacy" icon={Hand} label="Privacy" />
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
