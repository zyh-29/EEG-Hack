import { Suspense } from "react";
import type { Metadata } from "next";
import { LoadingState } from "@/components/ui/state";
import { JourneyView } from "@/components/journey/journey-view";

export const metadata: Metadata = { title: "Journey" };

export default function JourneyPage() {
  return (
    // useSearchParams needs a Suspense boundary for prerendering.
    <Suspense fallback={<LoadingState />}>
      <JourneyView />
    </Suspense>
  );
}
