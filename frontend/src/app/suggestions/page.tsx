import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { SuggestionsView } from "@/components/suggestions/suggestions-view";

export const metadata: Metadata = { title: "Suggestions" };

export default function SuggestionsPage() {
  return (
    <>
      <PageHeader
        title="Suggestions"
        description="Trending products that fit what your shop already sells. Recall reads your shelves on camera, then cloud browsers check bestseller lists across stores. Business plan."
      />
      <SuggestionsView />
    </>
  );
}
