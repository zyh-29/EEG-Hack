import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRight, House, Store, Tablet, Warehouse } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@/components/ui/card";

export const metadata: Metadata = { title: "Simulator" };

export default function SimulatorPage() {
  return (
    <>
      <PageHeader
        title="Simulator"
        description="Try Recall's business features on a simulated building — no cameras needed. Everything runs in your browser, full screen if you like, with up to four angles at once."
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <SimCard
          href="/simulator/store"
          icon={<Store className="size-6" />}
          title="Store simulator"
          description="A shop floor with shelves, shoppers and cameras. Watch stock levels drop, get restock alerts and review possible theft."
          extra={
            <Link href="/simulator/store/kiosk" className="inline-flex min-h-9 items-center gap-1.5 text-xs text-accent hover:underline">
              <Tablet className="size-3.5" /> Open the in-store kiosk at /simulator/store/kiosk
            </Link>
          }
        />
        <SimCard
          href="/simulator/warehouse"
          icon={<Warehouse className="size-6" />}
          title="Warehouse simulator"
          description="A regional fulfilment centre with receiving and shipping docks, pallet racks, pick shelving, pickers and forklifts. Locate any SKU down to its bin, restock what's running low, and redraw the floor or move cameras."
        />
        <SimCard
          href="/simulator/home"
          icon={<House className="size-6" />}
          title="Home simulator"
          description="An average two-story house. Find where things were left, and look through its cameras."
        />
      </div>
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
