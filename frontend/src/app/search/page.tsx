import { Suspense } from "react";
import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { LoadingState } from "@/components/ui/state";
import { SearchView } from "./search-view";

export const metadata: Metadata = { title: "Search" };

export default function SearchPage() {
  return (
    <>
      <PageHeader title="Search" description="Ask where things are, in plain language." />
      {/* useSearchParams needs a Suspense boundary for prerendering. */}
      <Suspense fallback={<LoadingState />}>
        <SearchView />
      </Suspense>
    </>
  );
}
