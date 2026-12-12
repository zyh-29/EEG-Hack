import { Suspense } from "react";
import type { Metadata } from "next";
import { LoadingState } from "@/components/ui/state";
import { ItemsView } from "./items-view";

export const metadata: Metadata = { title: "My items" };

export default function ItemsPage() {
  return (
    // useSearchParams needs a Suspense boundary for prerendering.
    <Suspense fallback={<LoadingState />}>
      <ItemsView />
    </Suspense>
  );
}
