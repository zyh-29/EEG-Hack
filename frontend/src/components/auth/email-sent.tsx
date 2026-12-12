"use client";

import { useEffect, useState, type ReactNode } from "react";
import { MailCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { authMessage } from "@/lib/auth";
import { FormError } from "./fields";

const WAIT_SECONDS = 60; // Supabase sends at most one email a minute to an address

/** "Check your email", with a way to get the message again. */
export function EmailSent({
  children,
  resend,
  onDone,
  doneLabel = "Done",
}: {
  children: ReactNode;
  resend: () => Promise<{ error: Error | null }>;
  onDone: () => void;
  doneLabel?: string;
}) {
  const [wait, setWait] = useState(WAIT_SECONDS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const again = async () => {
    setBusy(true);
    setError(null);
    const { error } = await resend();
    setBusy(false);
    if (error) setError(authMessage(error));
    else setWait(WAIT_SECONDS);
  };

  return (
    <div className="space-y-5 px-5 pb-6 text-center">
      <MailCheck aria-hidden className="mx-auto mt-2 size-12 text-accent" strokeWidth={1.4} />
      <div role="status" className="space-y-2 text-sm text-muted">
        {children}
      </div>
      <FormError>{error}</FormError>
      <div className="space-y-1">
        <Button variant="primary" className="w-full" onClick={onDone}>
          {doneLabel}
        </Button>
        <Button variant="ghost" className="w-full tabular-nums" loading={busy} disabled={wait > 0} onClick={() => void again()}>
          {wait > 0 ? `Send again in ${wait} s` : "Send again"}
        </Button>
      </div>
    </div>
  );
}
