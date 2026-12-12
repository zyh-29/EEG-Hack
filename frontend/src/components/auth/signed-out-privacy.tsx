import { PageHeader } from "@/components/layout/page-header";
import { Privacy } from "./privacy";

/** The privacy page without the app around it. */
export function SignedOutPrivacy() {
  return (
    <main className="mx-auto w-full max-w-2xl px-4 pt-[max(env(safe-area-inset-top),1.5rem)] pb-[max(env(safe-area-inset-bottom),2rem)] sm:px-8 md:pt-10">
      <PageHeader title="Privacy" back={{ href: "/", label: "Sign In" }} />
      <Privacy />
    </main>
  );
}
