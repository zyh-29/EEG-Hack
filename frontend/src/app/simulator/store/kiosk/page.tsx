import type { Metadata } from "next";
import { Suspense } from "react";
import { StoreKiosk } from "@/components/simulator/store/kiosk";
import { LoadingState } from "@/components/ui/state";

export const metadata: Metadata = { title: "Store guide" };

export default function StoreKioskPage() {
  return (
    <Suspense fallback={<LoadingState label="Loading the store guide" />}>
      <StoreKiosk />
    </Suspense>
  );
}
