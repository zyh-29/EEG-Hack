"use client";

import type { Profile, ProfileField } from "@/lib/profile";
import { cn } from "@/lib/cn";
import { FieldGroup, TextField } from "./fields";

interface Props {
  value: Profile;
  onChange: (p: Profile) => void;
  invalid?: string;
  inSheet?: boolean;
}

export function NameFields({ value, onChange, invalid, inSheet }: Props) {
  const set = (key: ProfileField) => (v: string) => onChange({ ...value, [key]: v });
  return (
    <FieldGroup inSheet={inSheet}>
      <TextField label="First" name="firstName" autoComplete="given-name" autoCapitalize="words" maxLength={60}
        placeholder="First name" value={value.firstName} onChange={set("firstName")} invalid={invalid === "firstName"} />
      <TextField label="Last" name="lastName" autoComplete="family-name" autoCapitalize="words" maxLength={60}
        placeholder="Last name" value={value.lastName} onChange={set("lastName")} invalid={invalid === "lastName"} />
    </FieldGroup>
  );
}

export function PhoneField({ value, onChange, invalid }: Props) {
  return (
    <TextField label="Phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" maxLength={30}
      placeholder="Optional" value={value.phone} onChange={(phone) => onChange({ ...value, phone })} invalid={invalid === "phone"} />
  );
}

const USES = [
  { value: "home", label: "Home" },
  { value: "store", label: "Store" },
] as const;

/** Where they'll use Recall; a store also gives its name. */
export function UseFields({ value, onChange, invalid, inSheet }: Props) {
  return (
    <FieldGroup inSheet={inSheet}>
      <fieldset className="flex min-h-12 items-center gap-3 px-4">
        <legend className="float-left flex-1 text-sm">I’ll use Recall in a</legend>
        <div className="flex rounded-full bg-fill p-0.5">
          {USES.map((u) => (
            <label
              key={u.value}
              className={cn(
                "flex min-h-9 cursor-pointer items-center rounded-full px-4 text-xs font-medium has-focus-visible:ring-2 has-focus-visible:ring-accent",
                value.use === u.value ? "bg-selected text-fg shadow-sm" : "text-muted",
              )}
            >
              <input type="radio" name="use" value={u.value} checked={value.use === u.value}
                onChange={() => onChange({ ...value, use: u.value })} className="sr-only" />
              {u.label}
            </label>
          ))}
        </div>
      </fieldset>
      {value.use === "store" && (
        <TextField label="Store" name="storeName" autoComplete="organization" autoCapitalize="words" maxLength={80}
          placeholder="Store name" value={value.storeName} onChange={(storeName) => onChange({ ...value, storeName })}
          invalid={invalid === "storeName"} />
      )}
    </FieldGroup>
  );
}
