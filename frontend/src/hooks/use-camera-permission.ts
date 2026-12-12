"use client";

import { useEffect, useState } from "react";

export type CameraPermission = "checking" | "granted" | "prompt" | "denied" | "unavailable";

/** Reads camera permission without ever opening the camera. */
export function useCameraPermission(): CameraPermission {
  const [state, setState] = useState<CameraPermission>("checking");

  useEffect(() => {
    let cancelled = false;
    let status: PermissionStatus | null = null;
    const update = () => {
      if (!cancelled && status) setState(status.state as CameraPermission);
    };

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        if (!cancelled) setState("unavailable");
        return;
      }
      try {
        status = await navigator.permissions.query({ name: "camera" as PermissionName });
        update();
        status.addEventListener("change", update);
      } catch {
        // Some browsers don't expose camera in the Permissions API.
        if (!cancelled) setState("prompt");
      }
    })();

    return () => {
      cancelled = true;
      status?.removeEventListener("change", update);
    };
  }, []);

  return state;
}
