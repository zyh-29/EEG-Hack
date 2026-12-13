"use client";

import { ACCOUNT_BLURB, type Profile, type ProfileField } from "@/lib/profile";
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
  { value: "home", label: "House" },
  { value: "business", label: "Business" },
] as const;

const KINDS = [
  { value: "store", label: "Store" },
  { value: "warehouse", label: "Warehouse" },
] as const;

/** A row with a label and a pill-shaped choice, as in Settings. */
export function Segmented<T extends string>({
  label,
  name,
  options,
  value,
  onChange,
}: {
  label: string;
  name: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <fieldset className="flex min-h-12 items-center gap-3 px-4">
      <legend className="float-left flex-1 text-sm">{label}</legend>
      <div className="flex rounded-full bg-fill p-0.5">
        {options.map((o) => (
          <label
            key={o.value}
            className={cn(
              "flex min-h-9 cursor-pointer items-center rounded-full px-4 text-xs font-medium max-[360px]:px-2.5 has-focus-visible:ring-2 has-focus-visible:ring-accent",
              value === o.value ? "bg-selected text-fg shadow-sm" : "text-muted",
            )}
          >
            <input type="radio" name={name} value={o.value} checked={value === o.value}
              onChange={() => onChange(o.value)} className="sr-only" />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** House or Business; a business says what kind and gives its name. */
export function UseFields({ value, onChange, invalid, inSheet }: Props) {
  const kind = value.businessType === "warehouse" ? "Warehouse" : "Store";
  return (
    <div className="space-y-2">
      <FieldGroup inSheet={inSheet}>
        <Segmented label="Account type" name="use" options={USES} value={value.use}
          onChange={(use) => onChange({ ...value, use })} />
        {value.use === "business" && (
          <>
            <Segmented label="Kind of business" name="businessType" options={KINDS} value={value.businessType}
              onChange={(businessType) => onChange({ ...value, businessType })} />
            <TextField label={kind} name="storeName" autoComplete="organization" autoCapitalize="words" maxLength={80}
              placeholder={`${kind} name`} value={value.storeName} onChange={(storeName) => onChange({ ...value, storeName })}
              invalid={invalid === "storeName"} />
          </>
        )}
      </FieldGroup>
      <p className="px-4 text-xs text-subtle">{ACCOUNT_BLURB[value.use]}</p>
    </div>
  );
}
