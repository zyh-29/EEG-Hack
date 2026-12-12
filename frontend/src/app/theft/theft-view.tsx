"use client";

import { api } from "@/services/api";
import { GatedFeature } from "@/components/billing/gated-feature";

export function TheftView() {
  return <GatedFeature title="Theft check" load={api.theftCheck} />;
}
