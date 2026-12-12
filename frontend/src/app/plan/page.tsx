import { Suspense } from "react";
import type { Metadata } from "next";
import { LoadingState } from "@/components/ui/state";
import { PlanView } from "./plan-view";

export const metadata: Metadata = { title: "Plan" };

export default function PlanPage() {
  return (
    // useSearchParams needs a Suspense boundary for prerendering. The view draws its own centered title.
    <Suspense fallback={<LoadingState />}>
      <PlanView />
    </Suspense>
  );
}
