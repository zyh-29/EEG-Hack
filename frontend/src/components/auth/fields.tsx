"use client";

import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "@/lib/cn";

/** Fields in one rounded group, as in the Settings app. A sheet is already the
 * surface color, so there the group is shaded instead. */
export function FieldGroup({ children, inSheet }: { children: ReactNode; inSheet?: boolean }) {
  return (
    <div className={cn("divide-y divide-border rounded-2xl", inSheet ? "bg-fill" : "bg-surface shadow-card")}>{children}</div>
  );
}

interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value" | "id"> {
  label: string;
  value: string;
  onChange: (value: string) => void;
  trailing?: ReactNode;
}

function Field({ label, onChange, trailing, ...props }: FieldProps) {
  const id = useId();
  return (
    <div className="flex min-h-12 items-center ring-inset first:rounded-t-2xl last:rounded-b-2xl has-[input:focus]:ring-2 has-[input:focus]:ring-accent">
      <label htmlFor={id} className="w-24 shrink-0 self-stretch pl-4 text-sm leading-12 text-fg">
        {label}
      </label>
      <input
        id={id}
        onChange={(e) => onChange(e.target.value)}
        className="h-12 min-w-0 flex-1 bg-transparent pr-4 text-sm text-fg placeholder:text-subtle focus:outline-none!"
        {...props}
      />
      {trailing}
    </div>
  );
}

export function NameField(props: { value: string; onChange: (v: string) => void; invalid?: boolean }) {
  return (
    <Field
      label="Name"
      type="text"
      name="name"
      autoComplete="name"
      autoCapitalize="words"
      spellCheck={false}
      maxLength={80}
      placeholder="First and last"
      value={props.value}
      onChange={props.onChange}
      aria-invalid={props.invalid || undefined}
    />
  );
}

export function EmailField(props: { value: string; onChange: (v: string) => void; invalid?: boolean }) {
  return (
    <Field
      label="Email"
      type="email"
      name="email"
      inputMode="email"
      // "username" is what password managers pair with the password.
      autoComplete="username"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      placeholder="name@example.com"
      value={props.value}
      onChange={props.onChange}
      aria-invalid={props.invalid || undefined}
    />
  );
}

export function PasswordField({
  label = "Password",
  kind,
  name = `${kind}-password`,
  invalid,
  describedBy,
  ...props
}: {
  label?: string;
  kind: "current" | "new";
  name?: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  invalid?: boolean;
  describedBy?: string;
}) {
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  return (
    <Field
      label={label}
      type={shown ? "text" : "password"}
      name={name}
      autoComplete={`${kind}-password`}
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      trailing={
        <button
          type="button"
          onClick={() => setShown(!shown)}
          aria-label={`${shown ? "Hide" : "Show"} ${label.toLowerCase()}`}
          className="flex size-12 shrink-0 items-center justify-center rounded-2xl text-subtle hover:text-fg"
        >
          <Icon className="size-5" strokeWidth={1.75} />
        </button>
      }
      {...props}
    />
  );
}

/** The new password a second time, to catch typing mistakes. */
export function ConfirmPasswordField(props: { value: string; onChange: (v: string) => void; invalid?: boolean }) {
  return <PasswordField label="Confirm" kind="new" name="confirm-password" placeholder="Re-enter password" {...props} />;
}

/** Tells password managers which account a password-only form is for. */
export function EmailHint({ email }: { email: string }) {
  return <input type="text" name="email" autoComplete="username" value={email} readOnly hidden />;
}

export function FormError({ children }: { children: ReactNode }) {
  return (
    // Always in the page, so screen readers announce a message when it appears.
    <div role="alert" className="px-4 text-xs text-danger empty:hidden">
      {children}
    </div>
  );
}
