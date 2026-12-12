"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { isAuthRetryableFetchError, type Session } from "@supabase/supabase-js";
import { ChooseNewPassword, SignIn } from "@/components/auth/sign-in";
import { SignedOutPrivacy } from "@/components/auth/signed-out-privacy";
import { SignUp } from "@/components/auth/sign-up";
import { Spinner } from "@/components/ui/spinner";
import { EMPTY_PROFILE, fullName, profileOf, type Profile } from "@/lib/profile";
import { authEnabled, openedFromResetLink, supabase } from "@/lib/supabase";
import { api, setAccessToken, setUnauthorizedHandler } from "@/services/api";

interface AuthValue {
  enabled: boolean;
  name: string | null;
  profile: Profile;
  email: string | null;
  /** False for people who only use Sign in with Apple. */
  hasPassword: boolean;
  /** This device only, unless everywhere: the camera phones stay signed in. */
  signOut: (everywhere?: boolean) => Promise<void>;
  deleteAccount: () => Promise<void>;
}

const AuthContext = createContext<AuthValue>({
  enabled: false,
  name: null,
  profile: EMPTY_PROFILE,
  email: null,
  hasPassword: false,
  signOut: async () => undefined,
  deleteAccount: async () => undefined,
});

export const useAuth = () => useContext(AuthContext);

/**
 * Supabase sign-in, only when NEXT_PUBLIC_SUPABASE_* are set. Without them the
 * app renders as before and the backend uses its development user. Nothing
 * renders until the session is known, so no request is ever sent without the
 * user's token.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [session, setSession] = useState<Session | null | undefined>(authEnabled ? undefined : null);
  const [choosingPassword, setChoosingPassword] = useState(openedFromResetLink);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!supabase) return;
    const client = supabase;
    const apply = (s: Session | null) => {
      setAccessToken(s?.access_token ?? null); // before children render
      setSession(s);
      if (s) setNotice(null);
    };
    void client.auth.getSession().then(({ data }) => apply(data.session));
    const { data } = client.auth.onAuthStateChange((event, s) => {
      if (event === "PASSWORD_RECOVERY") setChoosingPassword(true);
      apply(s);
    });
    // A 401 with a token: try one refresh, otherwise sign out (back to sign-in).
    // Being offline is not a reason to sign out.
    setUnauthorizedHandler(() => {
      void client.auth.refreshSession().then(({ error }) => {
        if (error && !isAuthRetryableFetchError(error)) void client.auth.signOut({ scope: "local" });
      });
    });
    return () => {
      data.subscription.unsubscribe();
      setUnauthorizedHandler(null);
    };
  }, []);

  const signOut = useCallback(async (everywhere = false) => {
    const { error } = (await supabase?.auth.signOut({ scope: everywhere ? "global" : "local" })) ?? {};
    if (error) throw error;
  }, []);

  const deleteAccount = useCallback(async () => {
    await api.deleteAccount();
    setNotice("Your account and its data were deleted.");
    await supabase?.auth.signOut({ scope: "local" });
  }, []);

  const user = session?.user;
  const value = useMemo<AuthValue>(
    () => ({
      enabled: authEnabled,
      name: (user && fullName(profileOf(user))) || null,
      profile: user ? profileOf(user) : EMPTY_PROFILE,
      email: user?.email ?? null,
      hasPassword: user?.identities?.some((i) => i.provider === "email") ?? false,
      signOut,
      deleteAccount,
    }),
    [user, signOut, deleteAccount],
  );

  if (authEnabled) {
    if (session === undefined) {
      return (
        <div role="status" aria-label="Loading" className="flex min-h-dvh items-center justify-center text-subtle">
          <Spinner className="size-5" />
        </div>
      );
    }
    // Shown on its own: the layout's menus need an account.
    if (!session) {
      if (pathname === "/privacy") return <SignedOutPrivacy />;
      return pathname === "/signup" ? <SignUp /> : <SignIn notice={notice} />;
    }
    if (choosingPassword) return <ChooseNewPassword email={user?.email ?? ""} onDone={() => setChoosingPassword(false)} />;
  }
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
