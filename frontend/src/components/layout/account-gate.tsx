"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { House, Store } from "lucide-react";
import { Card } from "@/components/ui/card";
import { EmptyState, LoadingState } from "@/components/ui/state";
import { useAppMode } from "@/hooks/use-app-mode";
import { restrictionFor } from "@/lib/access";

/** Wraps every page: one that belongs to the other account type says so instead of opening. */
export function AccountGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { mode, ready } = useAppMode();
  const page = restrictionFor(pathname);
  if (!page) return children;
  if (!ready) return <LoadingState />;
  if (page.mode === mode) return children;
  const business = page.mode === "business";
  return (
    <div className="mx-auto max-w-xl pt-8">
      <Card>
        <EmptyState
          icon={business ? <Store /> : <House />}
          title={`${page.title} is for ${business ? "Business" : "House"} accounts`}
          description={`You’re using a ${business ? "House" : "Business"} account. You can change the account type at any time, and nothing you saved is lost.`}
          action={
            <Link href="/more" className="inline-flex min-h-11 items-center rounded-full bg-accent px-5 text-sm font-medium text-white">
              Change account type
            </Link>
          }
        />
      </Card>
    </div>
  );
}
