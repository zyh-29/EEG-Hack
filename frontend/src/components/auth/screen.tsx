import type { ReactNode } from "react";
import { LogoMark } from "@/components/layout/logo";

/** The full-page frame of every signed-out screen. */
export function Screen({ title, subtitle, children, footer }: { title: string; subtitle: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center px-5 pt-[max(env(safe-area-inset-top),2rem)] pb-[max(env(safe-area-inset-bottom),1.25rem)]">
      <div className="my-auto w-full max-w-sm space-y-8 py-6">
        <div className="text-center">
          <LogoMark className="mx-auto mb-5 size-18" />
          <h1 className="text-[1.75rem] leading-tight font-bold tracking-tight">{title}</h1>
          <p className="mt-1.5 text-sm text-subtle">{subtitle}</p>
        </div>
        {children}
      </div>
      {footer}
    </main>
  );
}
