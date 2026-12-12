import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { WarehouseSimulator } from "@/components/simulator/warehouse/warehouse-simulator";

export const metadata: Metadata = { title: "Warehouse simulator" };

export default function WarehouseSimulatorPage() {
  return (
    <>
      <PageHeader
        title="Warehouse simulator"
        description="A regional e-commerce fulfilment centre: receiving docks, pallet racks, forward-pick shelving, pack and ship, and six cameras. Find any item down to its bin, restock what runs low, and move cameras to see how coverage changes what Recall knows."
        back={{ href: "/simulator", label: "Simulator" }}
      />
      <WarehouseSimulator />
    </>
  );
}
