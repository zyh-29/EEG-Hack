import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { HomeSimulator } from "@/components/simulator/home/home-simulator";

export const metadata: Metadata = { title: "House simulator" };

export default function HomeSimulatorPage() {
  return (
    <>
      <PageHeader
        title="House simulator"
      />
      <HomeSimulator />
    </>
  );
}
