import type { Metadata } from "next";
import { SimulatorMenu } from "@/components/simulator/simulator-menu";

export const metadata: Metadata = { title: "Simulator" };

export default function SimulatorPage() {
  return <SimulatorMenu />;
}
