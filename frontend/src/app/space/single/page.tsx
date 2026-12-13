import type { Metadata } from "next";
import { SingleFixed } from "@/components/space/single-fixed";

export const metadata: Metadata = { title: "Single fixed camera" };

export default function SinglePage() {
  return <SingleFixed />;
}
