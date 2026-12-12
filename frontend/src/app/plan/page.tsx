import { Suspense } from "react";
import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { LoadingState } from "@/components/ui/state";
import { PlanView } from "./plan-view";

export const metadata: Metadata = { title: "Plan" };

export default function PlanPage() {
  return (
    <>
      <PageHeader title="Plan" description="Every account starts with a free Pro trial. Then pick Home or Pro; Whop handles payment." />
      {/* useSearchParams needs a Suspense boundary for prerendering. */}
      <Suspense fallback={<LoadingState />}>
        <PlanView />
      </Suspense>
    </>
  );
}
