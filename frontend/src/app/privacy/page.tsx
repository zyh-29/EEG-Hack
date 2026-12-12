import type { Metadata } from "next";
import { Privacy } from "@/components/auth/privacy";
import { PageHeader } from "@/components/layout/page-header";

export const metadata: Metadata = { title: "Privacy" };

export default function PrivacyPage() {
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Privacy" back={{ href: "/more", label: "More" }} />
      <Privacy />
    </div>
  );
}
