import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { Room3DView } from "./room-3d-view";

export const metadata: Metadata = { title: "3D room" };

export default function Room3DPage() {
  return (
    <>
      <PageHeader title="3D room" description="See where everything is in a room you can rotate. Home and Business plans." />
      <Room3DView />
    </>
  );
}
