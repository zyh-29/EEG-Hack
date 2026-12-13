import type { Observation } from "@/types";

/** "Desk · lower left of the frame" -> "Desk, lower left of the picture". */
export function describePlace(location: string | null | undefined): string | null {
  if (!location) return null;
  const text = location.replace(/ of the frame$/, " of the picture").replace(/ · (?=[^·]*of the picture$)/, ", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** What to call a camera nobody named. Its ID means nothing to people. */
export function cameraName(c: { name?: string | null; location_name?: string | null }): string {
  return c.name || c.location_name || "Unnamed camera";
}

const UNSURE_BELOW = 0.5; // same as the backend's answers

export const isUnsure = (o: Pick<Observation, "source" | "confidence">) => o.source === "vision" && o.confidence < UNSURE_BELOW;
