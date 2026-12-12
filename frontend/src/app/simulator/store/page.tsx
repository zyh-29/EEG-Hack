import type { Metadata } from "next";
import { Suspense } from "react";
import { StoreSimulator } from "@/components/simulator/store/store-simulator";
import { LoadingState } from "@/components/ui/state";

export const metadata: Metadata = { title: "Store simulator" };

export default function StoreSimulatorPage() {
  return (
    <Suspense fallback={<LoadingState label="Opening the store" />}>
      <StoreSimulator />
    </Suspense>
  );
}
