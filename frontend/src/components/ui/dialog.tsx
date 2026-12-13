"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/cn";

/** A sheet from the bottom on phones, a centered window elsewhere. Native
 * <dialog>: focus trapping, Esc to close and the backdrop come for free. */
export function Dialog({
  open,
  onClose,
  title,
  children,
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose(); // backdrop click
      }}
      className={cn(
        "sheet max-h-[92dvh] w-full overflow-y-auto overscroll-contain bg-surface p-0 text-fg backdrop:bg-black/40 backdrop:backdrop-blur-[2px]",
        "mx-0 mt-auto mb-0 max-w-none rounded-t-3xl pb-[env(safe-area-inset-bottom)]",
        "md:m-auto md:w-[calc(100%-2rem)] md:max-w-lg md:rounded-3xl md:pb-0",
        className,
      )}
    >
      {open && (
        <div className="md:animate-fade-in">
          <div className="sticky top-0 z-10 bg-surface/90 backdrop-blur-xl">
            <div aria-hidden className="mx-auto h-1 w-9 translate-y-2 rounded-full bg-border-strong md:hidden" />
            <div className="flex items-center justify-between px-5 pt-4 pb-3">
              <h2 className="text-base font-semibold">{title}</h2>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="pressable relative flex size-8 before:absolute before:-inset-2 items-center justify-center rounded-full bg-fill text-muted hover:text-fg"
              >
                <X className="size-4" strokeWidth={2.5} />
              </button>
            </div>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}
