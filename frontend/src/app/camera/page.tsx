import type { Metadata } from "next";
import { CameraView } from "./camera-view";

export const metadata: Metadata = { title: "Take a picture" };

export default function CameraPage() {
  return <CameraView />;
}
