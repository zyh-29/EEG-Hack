"use client";

import { useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { authMessage, emailProblem, MIN_PASSWORD, newPasswordProblem } from "@/lib/auth";
import { supabase } from "@/lib/supabase";
import { AppleButton } from "./apple-button";
import { EmailSent } from "./email-sent";
import { EmailField, FieldGroup, FormError, PasswordField } from "./fields";

export function SignUpSheet({ open, onClose, email }: { open: boolean; onClose: () => void; email: string }) {
  return (
    <Dialog open={open} onClose={onClose} title="Create Account" className="md:max-w-md">
      <SignUp startEmail={email} onDone={onClose} />
    </Dialog>
  );
}

/** Asks only for what an account needs. Recall works without a name or phone number. */
function SignUp({ startEmail, onDone }: { startEmail: string; onDone: () => void }) {
  const hint = useId();
  const [email, setEmail] = useState(startEmail);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [problem, setProblem] = useState<{ field?: "email" | "password"; message: string } | null>(null);
  const address = email.trim();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const badEmail = emailProblem(email);
    const badPassword = newPasswordProblem(password);
    if (badEmail) return setProblem({ field: "email", message: badEmail });
    if (badPassword) return setProblem({ field: "password", message: badPassword });
    setProblem(null);
    setBusy(true);
    const { data, error } = await supabase!.auth.signUp({
      email: address,
      password,
      options: { emailRedirectTo: window.location.origin },
    });
    setBusy(false);
    if (error) setProblem({ message: authMessage(error) });
    else if (!data.session) setSent(true); // with a session, the app opens by itself
  };

  if (sent) {
    return (
      <EmailSent
        onDone={onDone}
        resend={() =>
          supabase!.auth.resend({ type: "signup", email: address, options: { emailRedirectTo: window.location.origin } })
        }
      >
        <p className="text-base font-semibold text-fg">Check your email</p>
        <p>
          Open the link we sent to <span className="font-medium break-all text-fg">{address}</span>, then sign in.
        </p>
        <p className="text-xs text-subtle">Nothing there? Look in Junk, or sign in if you already have an account.</p>
      </EmailSent>
    );
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-5 px-5 pb-6">
      <p className="text-sm text-muted">Your cameras, items and memories are private to your account.</p>
      <div className="space-y-2">
        <FieldGroup inSheet>
          <EmailField value={email} onChange={setEmail} invalid={problem?.field === "email"} />
          <PasswordField
            kind="new"
            value={password}
            onChange={setPassword}
            placeholder="Required"
            invalid={problem?.field === "password"}
            describedBy={hint}
          />
        </FieldGroup>
        {problem?.field !== "password" && (
          <p id={hint} className="px-4 text-xs text-subtle">
            Use at least {MIN_PASSWORD} characters.
          </p>
        )}
        <FormError>{problem?.message}</FormError>
      </div>
      <div className="space-y-3">
        <Button type="submit" variant="primary" className="w-full" loading={busy}>
          Create Account
        </Button>
        <AppleButton verb="Sign up" onError={(message) => setProblem({ message })} />
      </div>
      <p className="text-center text-xs text-subtle">
        See{" "}
        <Link href="/privacy" target="_blank" className="text-accent">
          how Recall handles your data
        </Link>
        .
      </p>
    </form>
  );
}
