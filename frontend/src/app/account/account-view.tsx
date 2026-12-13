"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { ConfirmPasswordField, EmailHint, FieldGroup, FormError, PasswordField } from "@/components/auth/fields";
import { NameFields, PhoneField, UseFields } from "@/components/auth/profile-fields";
import { ModeSwitcher } from "@/components/layout/mode-switcher";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ListAction, ListGroup, ListRow } from "@/components/ui/list";
import { useAuth } from "@/hooks/use-auth";
import { usePlan } from "@/hooks/use-plan";
import { authMessage, confirmProblem, MIN_PASSWORD, newPasswordProblem } from "@/lib/auth";
import { detailsProblem, nameProblem, toMetadata } from "@/lib/profile";
import { supabase } from "@/lib/supabase";

type Sheet = "details" | "password" | "delete" | null;

export function AccountView() {
  const { enabled, name, email, profile, hasPassword, signOut } = useAuth();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const close = () => setSheet(null);
  const leave = (everywhere: boolean) => {
    setError(null);
    signOut(everywhere).catch((e: unknown) => setError(authMessage(e)));
  };

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Account" back={{ href: "/more", label: "More" }} />
      {!enabled ? (
        <div className="space-y-8">
          <ListGroup footer="Login is off on this Recall computer. Everyone who opens it shares the same data.">
            <ListRow label="Signed in" value="No" />
          </ListGroup>
          <ModeSwitcher />
        </div>
      ) : (
        <div className="space-y-8">
          <ListGroup title="Signed in as" footer={<span role="status">{changed ? "Your password was changed." : null}</span>}>
            {name && <ListRow label={name} />}
            <ListRow label={email ?? "Your account"} />
            {profile.phone && <ListRow label="Phone" value={profile.phone} />}
            <ListRow label="Account type" value={profile.use === "business" ? "Business" : "House"} />
            {profile.use === "business" && (
              <ListRow
                label={profile.businessType === "warehouse" ? "Warehouse" : "Store"}
                value={profile.storeName || "No name yet"}
              />
            )}
            <ListAction label="Edit Details" onClick={() => setSheet("details")} />
            {hasPassword && <ListAction label="Change Password" onClick={() => setSheet("password")} />}
          </ListGroup>
          <ListGroup footer="Camera phones use your account too. Signing out everywhere stops them within the hour.">
            <ListAction label="Sign Out" onClick={() => leave(false)} />
            <ListAction label="Sign Out on All Devices" onClick={() => leave(true)} />
          </ListGroup>
          <FormError>{error}</FormError>
          <ListGroup>
            <ListAction label="Delete Account" danger onClick={() => setSheet("delete")} />
          </ListGroup>
        </div>
      )}
      <Dialog open={sheet === "details"} onClose={close} title="Your Details" className="md:max-w-md">
        <EditDetails onDone={close} />
      </Dialog>
      <Dialog open={sheet === "password"} onClose={close} title="Change Password" className="md:max-w-md">
        <ChangePassword
          onDone={() => {
            setChanged(true);
            close();
          }}
        />
      </Dialog>
      <Dialog open={sheet === "delete"} onClose={close} title="Delete Account" className="md:max-w-md">
        <DeleteAccount onCancel={close} />
      </Dialog>
    </div>
  );
}

/** Someone holding an unlocked phone shouldn't be able to take over or erase the account. */
async function confirmPassword(email: string | null, password: string): Promise<string | null> {
  if (!password) return "Enter your current password.";
  const { error } = await supabase!.auth.signInWithPassword({ email: email ?? "", password });
  if (!error) return null;
  return error.code === "invalid_credentials" ? "That password is incorrect." : authMessage(error);
}

function SheetForm({ onSubmit, children }: { onSubmit: () => Promise<void>; children: ReactNode }) {
  const { email } = useAuth();
  return (
    <form
      noValidate
      className="space-y-5 px-5 pb-6"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void onSubmit();
      }}
    >
      <EmailHint email={email ?? ""} />
      {children}
    </form>
  );
}

function EditDetails({ onDone }: { onDone: () => void }) {
  const { profile: saved } = useAuth();
  const [profile, setProfile] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ field?: string; message: string } | null>(null);
  const fields = { value: profile, onChange: setProfile, invalid: problem?.field, inSheet: true };

  const submit = async () => {
    const bad = nameProblem(profile) ?? detailsProblem(profile);
    setProblem(bad);
    if (bad) return;
    setBusy(true);
    const { error } = await supabase!.auth.updateUser({ data: toMetadata(profile) });
    setBusy(false);
    if (error) setProblem({ message: authMessage(error) });
    else onDone();
  };

  return (
    <form
      noValidate
      className="space-y-5 px-5 pb-6"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <NameFields {...fields} />
      <FieldGroup inSheet>
        <PhoneField {...fields} />
      </FieldGroup>
      <UseFields {...fields} />
      <FormError>{problem?.message}</FormError>
      <Button type="submit" variant="primary" className="w-full" loading={busy}>
        Save
      </Button>
    </form>
  );
}

function ChangePassword({ onDone }: { onDone: () => void }) {
  const { email } = useAuth();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const bad = current ? (newPasswordProblem(next) ?? confirmProblem(next, confirm)) : "Enter your current password.";
    setError(bad);
    if (bad) return;
    setBusy(true);
    let problem = await confirmPassword(email, current);
    if (!problem) {
      const { error } = await supabase!.auth.updateUser({ password: next });
      problem = error ? authMessage(error) : null;
    }
    setBusy(false);
    if (problem) setError(problem);
    else onDone();
  };

  return (
    <SheetForm onSubmit={submit}>
      <div className="space-y-2">
        <FieldGroup inSheet>
          <PasswordField label="Current" kind="current" value={current} onChange={setCurrent} placeholder="Required" />
          <PasswordField label="New" kind="new" value={next} onChange={setNext} placeholder={`${MIN_PASSWORD} or more characters`} />
          <ConfirmPasswordField value={confirm} onChange={setConfirm} />
        </FieldGroup>
        <FormError>{error}</FormError>
      </div>
      <Button type="submit" variant="primary" className="w-full" loading={busy}>
        Change Password
      </Button>
    </SheetForm>
  );
}

function DeleteAccount({ onCancel }: { onCancel: () => void }) {
  const { email, hasPassword, deleteAccount } = useAuth();
  const { status } = usePlan();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const membership = status?.membership?.source === "whop" && !status.membership.cancel_at_period_end ? status.membership : null;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const problem = hasPassword ? await confirmPassword(email, password) : null;
      if (problem) setError(problem);
      else await deleteAccount();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The account couldn’t be deleted. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SheetForm onSubmit={submit}>
      <p className="text-sm text-muted">
        This permanently deletes your account, saved pictures, items, shelves and history, and stops your cameras. It can’t be
        undone.
      </p>
      {membership && (
        <p className="rounded-2xl bg-warning/12 px-4 py-3 text-sm text-fg">
          Your {status?.plan?.name} membership is billed by Whop and keeps renewing until you cancel it there.{" "}
          {membership.manage_url && (
            <a href={membership.manage_url} target="_blank" rel="noreferrer" className="text-accent">
              Cancel it first
            </a>
          )}
        </p>
      )}
      {hasPassword && (
        <FieldGroup inSheet>
          <PasswordField kind="current" value={password} onChange={setPassword} placeholder="To confirm it’s you" />
        </FieldGroup>
      )}
      <FormError>{error}</FormError>
      <div className="space-y-2">
        <Button type="submit" variant="danger" className="w-full" loading={busy}>
          Delete Account
        </Button>
        <Button className="w-full" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </SheetForm>
  );
}
