import { Suspense } from "react";
import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { LoadingState } from "@/components/ui/state";
import { PlanView } from "./plan-view";

export const metadata: Metadata = { title: "Plan" };

export default function PlanPage() {
  return (
    <>
      <PageHeader title="Plan" description="Pick a membership. Payments and renewals are handled by Whop." />
      {/* useSearchParams needs a Suspense boundary for prerendering. */}
      <Suspense fallback={<LoadingState />}>
        <PlanView />
      </Suspense>
    </>
  );
}
