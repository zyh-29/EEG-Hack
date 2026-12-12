"use client";

import { useSyncExternalStore } from "react";
import { currentTheme, setTheme, subscribeTheme, type Theme } from "@/lib/theme";

/** The app's light/dark choice and a way to change it. */
export function useTheme(): [Theme, (t: Theme) => void] {
  // The server can't know the choice; "light" there, the real value once hydrated.
  const theme = useSyncExternalStore(subscribeTheme, currentTheme, () => "light" as Theme);
  return [theme, setTheme];
}
