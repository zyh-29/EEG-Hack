import type { Metadata } from "next";
import { StationView } from "./station-view";

export const metadata: Metadata = { title: "Use as a camera" };

export default function StationPage() {
  return <StationView />;
}
