import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { WarehouseSimulator } from "@/components/simulator/warehouse/warehouse-simulator";

export const metadata: Metadata = { title: "Warehouse simulator" };

export default function WarehouseSimulatorPage() {
  return (
    <>
      <PageHeader
        title="Warehouse simulator"
        back={{ href: "/simulator", label: "Simulator" }}
      />
      <WarehouseSimulator />
    </>
  );
}
