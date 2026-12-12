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
            className="inline-flex h-9 items-center rounded-lg bg-fg px-4 text-sm font-medium text-bg hover:bg-white/85"
          >
            See plans
          </Link>
        }
      />
    </Card>
  );
}
