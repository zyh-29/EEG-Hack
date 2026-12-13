"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Full screen for a simulator. The page itself goes full screen (not one
 * element), so the alarm banner and dialogs still show on top. iPhones don't let
 * pages hide the browser bars; there SimFrame simply covers the whole page.
 */
export function useFullscreen() {
  const [full, setFull] = useState(false);

  const enter = useCallback(() => {
    setFull(true);
    // Refused or unsupported: the simulator still covers the page.
    document.documentElement.requestFullscreen?.({ navigationUI: "hide" })?.catch(() => undefined);
  }, []);
  const exit = useCallback(() => {
    setFull(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!full) return;
    // Esc or the system's own gesture leaves native full screen; follow it.
    const onChange = () => {
      if (!document.fullscreenElement) setFull(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.fullscreenElement && !document.querySelector(":popover-open")) setFull(false);
    };
    const html = document.documentElement;
    const overflow = html.style.overflow;
    html.style.overflow = "hidden"; // the page behind must not scroll
    document.addEventListener("fullscreenchange", onChange);
    window.addEventListener("keydown", onKey);
    return () => {
      html.style.overflow = overflow;
      document.removeEventListener("fullscreenchange", onChange);
      window.removeEventListener("keydown", onKey);
    };
  }, [full]);

  // Leaving the page leaves full screen too.
  useEffect(
    () => () => {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    },
    [],
  );

  return { full, enter, exit };
}
