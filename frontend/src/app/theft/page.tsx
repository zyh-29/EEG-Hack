import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { TheftView } from "./theft-view";

export const metadata: Metadata = { title: "Theft check" };

export default function TheftPage() {
  return (
    <>
      <PageHeader
        title="Theft check"
        description="For shops: get told when an item leaves the shelf and isn't paid for. Business plan."
      />
      <TheftView />
    </>
  );
}
