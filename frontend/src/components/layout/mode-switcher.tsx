"use client";

import { useState } from "react";
import { Segmented } from "@/components/auth/profile-fields";
import { ListGroup } from "@/components/ui/list";
import { useAppMode } from "@/hooks/use-app-mode";
import { authMessage } from "@/lib/auth";
import { ACCOUNT_BLURB } from "@/lib/profile";

const CHOICES = [
  { value: "home", label: "House" },
  { value: "store", label: "Store" },
  { value: "warehouse", label: "Warehouse" },
] as const;

type Choice = (typeof CHOICES)[number]["value"];

/** Change the account type: House or a Business (store or warehouse); works without login. */
export function ModeSwitcher() {
  const { mode, businessType, setMode } = useAppMode();
  const [error, setError] = useState<string | null>(null);
  const value: Choice = mode === "home" ? "home" : (businessType ?? "store");
  const choose = (c: Choice) => {
    setError(null);
    const done = c === "home" ? setMode("home") : setMode("business", c);
    done.catch((e: unknown) => setError(authMessage(e)));
  };
  return (
    <ListGroup
      title="Account type"
      footer={error ?? (ACCOUNT_BLURB[mode])}
    >
      <li>
        <Segmented label="Type" name="appMode" options={CHOICES} value={value} onChange={choose} />
      </li>
    </ListGroup>
  );
}
