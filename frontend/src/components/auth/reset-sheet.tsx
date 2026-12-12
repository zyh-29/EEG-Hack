"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { authMessage, emailProblem } from "@/lib/auth";
import { supabase } from "@/lib/supabase";
import { EmailSent } from "./email-sent";
import { EmailField, FieldGroup, FormError } from "./fields";

export function ResetSheet({ open, onClose, email }: { open: boolean; onClose: () => void; email: string }) {
  return (
    <Dialog open={open} onClose={onClose} title="Reset Password" className="md:max-w-md">
      <Reset startEmail={email} onDone={onClose} />
    </Dialog>
  );
}

function Reset({ startEmail, onDone }: { startEmail: string; onDone: () => void }) {
  const [email, setEmail] = useState(startEmail);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = () => supabase!.auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const bad = emailProblem(email);
    setError(bad);
    if (bad) return;
    setBusy(true);
    const { error } = await send();
    setBusy(false);
    if (error) setError(authMessage(error));
    else setSent(true);
  };

  if (sent) {
    return (
      <EmailSent onDone={onDone} resend={send}>
        <p className="text-base font-semibold text-fg">Check your email</p>
        <p>
          If <span className="font-medium break-all text-fg">{email.trim()}</span> has an account, we sent a link to choose a
          new password.
        </p>
      </EmailSent>
    );
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-5 px-5 pb-6">
      <p className="text-sm text-muted">We’ll email you a link to choose a new password.</p>
      <div className="space-y-2">
        <FieldGroup inSheet>
          <EmailField value={email} onChange={setEmail} invalid={Boolean(error)} />
        </FieldGroup>
        <FormError>{error}</FormError>
      </div>
      <Button type="submit" variant="primary" className="w-full" loading={busy}>
        Send Link
      </Button>
    </form>
  );
}
