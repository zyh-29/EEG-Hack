import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { RestockView } from "./restock-view";

export const metadata: Metadata = { title: "Restock" };

export default function RestockPage() {
  return (
    <>
      <PageHeader
        title="Restock with Bilt"
        description="Your cameras see how long each pack lasts. When one has about 2 days left, it joins the cart. You confirm, and Bilt checks out."
      />
      <RestockView />
    </>
  );
}
