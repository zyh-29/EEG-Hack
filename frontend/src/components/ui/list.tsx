import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronRight, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";

/** A grouped list, as in the Settings app. */
export function ListGroup({ title, footer, children }: { title?: string; footer?: ReactNode; children: ReactNode }) {
  return (
    <section>
      {title && <h2 className="mb-2 px-4 text-xs text-subtle">{title}</h2>}
      <ul className="overflow-hidden rounded-2xl bg-surface shadow-card [&>li+li>*]:before:absolute [&>li+li>*]:before:top-0 [&>li+li>*]:before:right-0 [&>li+li>*]:before:left-4 [&>li+li>*]:before:h-px [&>li+li>*]:before:bg-border">
        {children}
      </ul>
      {footer && <p className="mt-2 px-4 text-xs text-subtle">{footer}</p>}
    </section>
  );
}

const ROW = "relative flex min-h-12 w-full items-center gap-3 px-4 py-2.5 text-left text-sm";

function Content({ icon: Icon, label, value }: { icon?: LucideIcon; label: string; value?: ReactNode }) {
  return (
    <>
      {Icon && <Icon className="size-5 shrink-0 text-accent" strokeWidth={1.75} />}
      <span className="min-w-0 flex-1 truncate text-fg">{label}</span>
      {value !== undefined && <span className="shrink-0 text-subtle">{value}</span>}
    </>
  );
}

export function ListRow({ href, ...content }: { href?: string; icon?: LucideIcon; label: string; value?: ReactNode }) {
  return (
    <li>
      {href ? (
        <Link href={href} className={cn(ROW, "transition-colors hover:bg-fill active:bg-fill")}>
          <Content {...content} />
          <ChevronRight className="size-4 shrink-0 text-subtle" />
        </Link>
      ) : (
        <div className={ROW}>
          <Content {...content} />
        </div>
      )}
    </li>
  );
}

/** A row that does something instead of opening a page. */
export function ListAction({ label, danger, onClick, disabled }: { label: string; danger?: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className={cn(ROW, "transition-colors hover:bg-fill active:bg-fill disabled:opacity-40", danger ? "text-danger" : "text-accent")}
      >
        {label}
      </button>
    </li>
  );
}
