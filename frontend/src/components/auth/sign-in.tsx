"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { LogoMark } from "@/components/layout/logo";
import { Button } from "@/components/ui/button";
import { authMessage, emailProblem, messageForCode, newPasswordProblem } from "@/lib/auth";
import { linkErrorCode, supabase } from "@/lib/supabase";
import { AppleButton } from "./apple-button";
import { EmailField, EmailHint, FieldGroup, FormError, PasswordField } from "./fields";
import { ResetSheet } from "./reset-sheet";
import { SignUpSheet } from "./sign-up-sheet";

function Screen({ title, subtitle, children, footer }: { title: string; subtitle: string; children: ReactNode; footer?: ReactNode }) {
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

export function SignIn({ notice }: { notice: string | null }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<"signup" | "reset" | null>(null);
  const [error, setError] = useState<string | null>(linkErrorCode ? messageForCode(linkErrorCode) : null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const bad = emailProblem(email) ?? (password ? null : "Enter your password.");
    setError(bad);
    if (bad) return;
    setBusy(true);
    const { error } = await supabase!.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (error) setError(authMessage(error));
  };

  return (
    <Screen
      title="Sign in to Recall"
      subtitle="Your cameras remember where things are."
      footer={
        <Link href="/privacy" className="flex min-h-11 items-center px-3 text-xs text-subtle hover:text-fg">
          Privacy
        </Link>
      }
    >
      {notice && (
        <p role="status" className="text-center text-sm text-muted">
          {notice}
        </p>
      )}
      <form onSubmit={submit} noValidate className="space-y-5">
        <div className="space-y-2">
          <FieldGroup>
            <EmailField value={email} onChange={setEmail} />
            <PasswordField kind="current" value={password} onChange={setPassword} placeholder="Required" />
          </FieldGroup>
          <FormError>{error}</FormError>
        </div>
        <div className="space-y-3">
          <Button type="submit" variant="primary" className="w-full" loading={busy}>
            Sign In
          </Button>
          <AppleButton verb="Sign in" onError={setError} />
        </div>
        <Button variant="ghost" className="w-full" onClick={() => setSheet("reset")}>
          Forgot password?
        </Button>
      </form>
      <div className="border-t border-border pt-6 text-center">
        <p className="mb-3 text-sm text-subtle">New to Recall?</p>
        <Button className="w-full" onClick={() => setSheet("signup")}>
          Create Account
        </Button>
      </div>
      <SignUpSheet open={sheet === "signup"} onClose={() => setSheet(null)} email={email} />
      <ResetSheet open={sheet === "reset"} onClose={() => setSheet(null)} email={email} />
    </Screen>
  );
}

/** Opened from the link in a password reset email, which already signed the person in. */
export function ChooseNewPassword({ email, onDone }: { email: string; onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const bad = newPasswordProblem(password);
    setError(bad);
    if (bad) return;
    setBusy(true);
    const { error } = await supabase!.auth.updateUser({ password });
    setBusy(false);
    if (error) setError(authMessage(error));
    else onDone();
  };

  return (
    <Screen title="Choose a new password" subtitle={email}>
      <form onSubmit={submit} noValidate className="space-y-5">
        <EmailHint email={email} />
        <div className="space-y-2">
          <FieldGroup>
            <PasswordField kind="new" value={password} onChange={setPassword} placeholder="At least 8 characters" />
          </FieldGroup>
          <FormError>{error}</FormError>
        </div>
        <Button type="submit" variant="primary" className="w-full" loading={busy}>
          Save and Continue
        </Button>
      </form>
    </Screen>
  );
}
