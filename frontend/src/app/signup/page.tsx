import type { Metadata } from "next";
import { SignedInRedirect } from "./signed-in-redirect";

export const metadata: Metadata = { title: "Create Account" };

/** Signed out, AuthProvider shows the sign-up form here. Signed in, there is nothing to do. */
export default function SignUpPage() {
  return <SignedInRedirect />;
}
