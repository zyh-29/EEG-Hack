"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type CameraStatus = "idle" | "starting" | "active" | "error";

function describeError(err: unknown): string {
  if (err instanceof DOMException) {
    switch (err.name) {
      case "NotAllowedError":
        return "Camera access was denied. Allow camera access for this site in your browser settings, then try again.";
      case "NotFoundError":
        return "No camera was found on this device.";
      case "NotReadableError":
        return "The camera is in use by another application.";
      case "OverconstrainedError":
        return "The camera does not support the requested settings.";
    }
  }
  return "Could not start the camera.";
}

/**
 * Webcam lifecycle. The camera only turns on when start() is called and all
 * tracks are stopped on stop() and when the component unmounts.
 */
export function useCamera() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const generation = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  const [status, setStatus] = useState<CameraStatus>("idle");
  const [error, setError] = useState<string | null>(null);

  const stop = useCallback(() => {
    generation.current++;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setStatus("idle");
  }, []);

  /** Returns true once the stream is live. `facing`: back ("environment") or front ("user") camera. */
  const start = useCallback(async (facing: "environment" | "user" = "environment", full = false): Promise<boolean> => {
    const id = ++generation.current;
    if (!window.isSecureContext) {
      setError("Camera access requires a secure context. Open the trusted HTTPS address for this computer’s LAN IP.");
      setStatus("error");
      return false;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser does not support camera access. Use an up-to-date Chrome, Safari or Firefox over localhost or HTTPS.");
      setStatus("error");
      return false;
    }
    setError(null);
    setStatus("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: full ? 1920 : 1280 }, height: { ideal: full ? 1080 : 720 }, facingMode: facing },
        audio: false,
      });
      if (generation.current !== id) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = stream;
      // The OS can end the stream (camera taken by another app, device sleep).
      stream.getVideoTracks().forEach((track) =>
        track.addEventListener("ended", () => {
          if (streamRef.current !== stream) return;
          streamRef.current = null;
          setError("The camera stopped.");
          setStatus("error");
        }),
      );
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      if (generation.current !== id) return false;
      setStatus("active");
      return true;
    } catch (err) {
      if (generation.current !== id) return false;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setError(describeError(err));
      setStatus("error");
      return false;
    }
  }, []);

  /** Grab the current frame as a JPEG blob via an offscreen canvas (optionally downscaled). */
  const captureFrame = useCallback(async (quality = 0.9, maxWidth?: number) => {
    const video = videoRef.current;
    if (!video || !streamRef.current?.active || video.readyState < 2 || !video.videoWidth) throw new Error("Camera is not ready yet.");
    if (streamRef.current.getVideoTracks()[0]?.muted || video.paused) {
      throw new Error("Camera paused. Unlock the phone and return to the station.");
    }
    const scale = maxWidth && video.videoWidth > maxWidth ? maxWidth / video.videoWidth : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas is not supported in this browser.");
    const track = streamRef.current.getVideoTracks()[0];
    const settings = track.getSettings() as MediaTrackSettings & { zoom?: number; resizeMode?: string };
    const optics = [settings.deviceId || track.id, settings.facingMode, settings.zoom,
      settings.resizeMode, video.videoWidth, video.videoHeight];
    const capturedAt = new Date().toISOString();
    const angle = window.screen.orientation?.angle;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode frame."))), "image/jpeg", quality),
    );
    return { blob, optics, capturedAt, angle, width: canvas.width, height: canvas.height };
  }, []);

  const capture = useCallback(async (quality?: number, maxWidth?: number) =>
    (await captureFrame(quality, maxWidth)).blob, [captureFrame]);

  // Stop tracks on unmount (navigating away) so the camera light turns off.
  useEffect(() => () => {
    generation.current++;
    streamRef.current?.getTracks().forEach((t) => t.stop());
  }, []);

  return { videoRef, status, error, start, stop, capture, captureFrame };
}
