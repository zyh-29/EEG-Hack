import type { Metadata } from "next";
import { CalibrationSetup } from "@/components/space/calibration-setup";

export const metadata: Metadata = { title: "Calibrate fixed cameras" };

export default function CalibratePage() {
  return <CalibrationSetup />;
}
