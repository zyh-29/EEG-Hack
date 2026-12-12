"use client";

import { useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { authMessage, confirmProblem, emailProblem, MIN_PASSWORD, newPasswordProblem } from "@/lib/auth";
import { detailsProblem, EMPTY_PROFILE, nameProblem, toMetadata, type ProfileField } from "@/lib/profile";
import { supabase } from "@/lib/supabase";
import { AppleButton } from "./apple-button";
import { EmailSent } from "./email-sent";
import { ConfirmPasswordField, EmailField, FieldGroup, FormError, PasswordField } from "./fields";
import { NameFields, PhoneField, UseFields } from "./profile-fields";
import { Screen } from "./screen";

type FieldName = ProfileField | "email" | "new-password" | "confirm-password";

export function SignUp() {
  const router = useRouter();
  const hint = useId();
  const [profile, setProfile] = useState(EMPTY_PROFILE);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [problem, setProblem] = useState<{ field?: FieldName; message: string } | null>(null);
  const address = email.trim();

  /** The first thing to fix, from the top of the form. */
  const check = (): { field: FieldName; message: string } | null => {
    const badName = nameProblem(profile);
    if (badName) return badName;
    const badEmail = emailProblem(email);
    if (badEmail) return { field: "email", message: badEmail };
    const badDetails = detailsProblem(profile);
    if (badDetails) return badDetails;
    const badPassword = newPasswordProblem(password);
    if (badPassword) return { field: "new-password", message: badPassword };
    const badConfirm = confirmProblem(password, confirm);
    if (badConfirm) return { field: "confirm-password", message: badConfirm };
    return null;
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const bad = check();
    setProblem(bad);
    if (bad) {
      (e.currentTarget.elements.namedItem(bad.field) as HTMLInputElement | null)?.focus();
      return;
    }
    setBusy(true);
    const { data, error } = await supabase!.auth.signUp({
      email: address,
      password,
      options: { data: toMetadata(profile), emailRedirectTo: window.location.origin },
    });
    setBusy(false);
    if (error) setProblem({ message: authMessage(error) });
    else if (!data.session) setSent(true); // with a session, the app opens by itself
  };

  /** A message goes away as soon as its field is edited. */
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setProblem(null);
  };

  if (sent) {
    return (
      <Screen title="Check your email" subtitle="One more step to finish your account.">
        <EmailSent
          doneLabel="Go to Sign In"
          onDone={() => router.push("/")}
          resend={() =>
            supabase!.auth.resend({ type: "signup", email: address, options: { emailRedirectTo: window.location.origin } })
          }
        >
          <p>
            Open the link we sent to <span className="font-medium break-all text-fg">{address}</span>, then sign in.
          </p>
          <p className="text-xs text-subtle">Nothing there? Look in Junk, or sign in if you already have an account.</p>
        </EmailSent>
      </Screen>
    );
  }
  return (
    <Screen title="Create your account" subtitle="What your cameras see stays private to you.">
      <form onSubmit={submit} noValidate className="space-y-5">
        <NameFields value={profile} onChange={edit(setProfile)} invalid={problem?.field} />
        <FieldGroup>
          <EmailField value={email} onChange={edit(setEmail)} invalid={problem?.field === "email"} />
          <PhoneField value={profile} onChange={edit(setProfile)} invalid={problem?.field} />
        </FieldGroup>
        <UseFields value={profile} onChange={edit(setProfile)} invalid={problem?.field} />
        <div className="space-y-2">
          <FieldGroup>
            <PasswordField
              kind="new"
              value={password}
              onChange={edit(setPassword)}
              placeholder="Required"
              invalid={problem?.field === "new-password"}
              describedBy={hint}
            />
            <ConfirmPasswordField value={confirm} onChange={edit(setConfirm)} invalid={problem?.field === "confirm-password"} />
          </FieldGroup>
          {problem?.field !== "new-password" && (
            <p id={hint} className="px-4 text-xs text-subtle">
              Use at least {MIN_PASSWORD} characters for your password.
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
          By creating an account, you confirm you’ve read the{" "}
          <Link href="/privacy" target="_blank" className="text-accent">
            Privacy Policy
          </Link>
          .
        </p>
      </form>
      <p className="border-t border-border pt-4 text-center text-sm text-subtle">
        Already have an account?{" "}
        <Link href="/" className="inline-flex min-h-11 items-center font-medium text-accent">
          Sign In
        </Link>
      </p>
    </Screen>
  );
}
