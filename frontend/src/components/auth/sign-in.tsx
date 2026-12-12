"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { authMessage, confirmProblem, emailProblem, messageForCode, newPasswordProblem } from "@/lib/auth";
import { linkErrorCode, supabase } from "@/lib/supabase";
import { AppleButton } from "./apple-button";
import { ConfirmPasswordField, EmailField, EmailHint, FieldGroup, FormError, PasswordField } from "./fields";
import { ResetSheet } from "./reset-sheet";
import { Screen } from "./screen";

export function SignIn({ notice }: { notice: string | null }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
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
        <Button variant="ghost" className="w-full" onClick={() => setResetting(true)}>
          Forgot password?
        </Button>
      </form>
      <p className="border-t border-border pt-4 text-center text-sm text-subtle">
        Don’t have an account?{" "}
        <Link href="/signup" className="inline-flex min-h-11 items-center font-medium text-accent">
          Sign Up
        </Link>
      </p>
      <ResetSheet open={resetting} onClose={() => setResetting(false)} email={email} />
    </Screen>
  );
}

/** Opened from the link in a password reset email, which already signed the person in. */
export function ChooseNewPassword({ email, onDone }: { email: string; onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const bad = newPasswordProblem(password) ?? confirmProblem(password, confirm);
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
            <ConfirmPasswordField value={confirm} onChange={setConfirm} />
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
