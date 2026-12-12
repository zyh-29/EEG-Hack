"use client";

import { useState } from "react";
import { Segmented } from "@/components/auth/profile-fields";
import { ListGroup } from "@/components/ui/list";
import { useAppMode } from "@/hooks/use-app-mode";
import { authMessage } from "@/lib/auth";

const CHOICES = [
  { value: "home", label: "Home" },
  { value: "store", label: "Store" },
  { value: "warehouse", label: "Warehouse" },
] as const;

type Choice = (typeof CHOICES)[number]["value"];

/** Flip between Home and a Business (store or warehouse); works without login. */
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
      title="Mode"
      footer={error ?? (mode === "home" ? "Find things around the house." : "Shelves, stock and restocking for your business.")}
    >
      <li>
        <Segmented label="Recall for" name="appMode" options={CHOICES} value={value} onChange={choose} />
      </li>
    </ListGroup>
  );
}
