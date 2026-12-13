"use client";

import { useEffect, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Store, Tablet, Warehouse } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@/components/ui/card";
import { LoadingState } from "@/components/ui/state";
import { useAppMode } from "@/hooks/use-app-mode";

/** A business picks a building, its own kind first; a house has only one, so it opens right away. */
export function SimulatorMenu() {
  const router = useRouter();
  const { mode, businessType, ready } = useAppMode();
  const house = ready && mode === "home";

  useEffect(() => {
    if (house) router.replace("/simulator/home");
  }, [house, router]);

  if (!ready || house) return <LoadingState label="Opening the simulator" />;

  const store = (
    <SimCard
      key="store"
      href="/simulator/store"
      icon={<Store className="size-6" />}
      title="Store simulator"
      description="A shop floor with shelves, shoppers and cameras. See where customers go, watch stock levels drop and review possible concealment alerts."
      extra={
        <Link href="/simulator/store/kiosk" className="inline-flex min-h-9 items-center gap-1.5 text-xs text-accent hover:underline">
          <Tablet className="size-3.5" /> Open the customer kiosk
        </Link>
      }
    />
  );
  const warehouse = (
    <SimCard
      key="warehouse"
      href="/simulator/warehouse"
      icon={<Warehouse className="size-6" />}
      title="Warehouse simulator"
      description="A fulfilment centre with docks, pallet racks, pickers and forklifts. Locate any item down to its bin, and restock what’s running low."
    />
  );

  return (
    <>
      <PageHeader
        title="Simulator"
        description="Try Recall’s business features on a simulated building, with no cameras needed. Everything runs in your browser, full screen if you like, with up to four angles at once."
      />
      <div className="grid gap-4 md:grid-cols-2">{businessType === "warehouse" ? [warehouse, store] : [store, warehouse]}</div>
      <p className="mt-6 max-w-2xl text-xs text-subtle">
        The simulated buildings use made-up products and activity. Layouts you draw are saved in this browser only.
      </p>
    </>
  );
}

function SimCard({
  href,
  icon,
  title,
  description,
  extra,
}: {
  href: string;
  icon: ReactNode;
  title: string;
  description: string;
  extra?: ReactNode;
}) {
  return (
    <Card className="flex flex-col">
      <Link href={href} className="pressable group flex flex-1 flex-col gap-4 rounded-2xl p-6">
        <div className="flex size-12 items-center justify-center rounded-2xl bg-accent/12 text-accent">{icon}</div>
        <div className="flex-1">
          <h2 className="text-[1.375rem] leading-tight font-semibold tracking-tight text-fg">{title}</h2>
          <p className="mt-1.5 text-sm text-subtle">{description}</p>
        </div>
        <span className="inline-flex items-center gap-1.5 text-sm font-medium text-accent">
          Open <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
        </span>
      </Link>
      {extra && <div className="border-t border-border px-6 py-3">{extra}</div>}
    </Card>
  );
}
