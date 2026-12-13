import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { SuggestionsView } from "@/components/suggestions/suggestions-view";

export const metadata: Metadata = { title: "Suggestions" };

export default function SuggestionsPage() {
  return (
    <>
      <PageHeader
        title="Suggestions"
        description="What to reorder, and what to stock next."
      />
      <SuggestionsView />
    </>
  );
}
