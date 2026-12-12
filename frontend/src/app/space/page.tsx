import type { Metadata } from "next";
import { Suspense } from "react";
import { SpaceView } from "@/components/space/space-view";

export const metadata: Metadata = { title: "3D space" };

export default function SpacePage() {
  return (
    <Suspense>
      <SpaceView />
    </Suspense>
  );
}
