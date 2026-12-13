import Link from "next/link";
import { Lock } from "lucide-react";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/state";

/** Shown in place of a feature the current plan doesn't include. */
export function Locked({ title, message, tier }: { title: string; message: string; tier: string | null }) {
  return (
    <Card>
      <EmptyState
        icon={<Lock className="size-4" />}
        title={title}
        description={message}
        action={
          <Link
            href={`/plan${tier ? `?highlight=${tier}` : ""}`}
            className="inline-flex min-h-11 items-center rounded-full bg-accent-fill px-5 text-sm font-medium text-white"
          >
            See plans
          </Link>
        }
      />
    </Card>
  );
}
