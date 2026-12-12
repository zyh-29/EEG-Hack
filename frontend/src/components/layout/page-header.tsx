import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";

/** Large title, with the way back above it on pages that aren't a tab. */
export function PageHeader({
  title,
  description,
  actions,
  back,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  back?: { href: string; label: string };
}) {
  return (
    <header className="mb-6 md:mb-8">
      {back && (
        <Link href={back.href} className="-ml-1.5 mb-2 inline-flex min-h-8 items-center text-sm text-accent">
          <ChevronLeft className="size-5" /> {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <h1 className="text-[2.125rem] leading-[1.15] font-bold tracking-tight text-fg">{title}</h1>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      {description && <p className="mt-1.5 max-w-2xl text-sm text-subtle">{description}</p>}
    </header>
  );
}
