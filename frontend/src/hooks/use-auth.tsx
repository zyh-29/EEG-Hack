"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import type { Session } from "@supabase/supabase-js";
import { authEnabled, supabase } from "@/lib/supabase";
import { setAccessToken, setUnauthorizedHandler } from "@/services/api";
import { Logo } from "@/components/layout/logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

interface AuthValue {
  enabled: boolean;
  email: string | null;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthValue>({
  enabled: false,
  email: null,
  signOut: async () => undefined,
});

export const useAuth = () => useContext(AuthContext);

/**
 * Supabase sign-in, only when NEXT_PUBLIC_SUPABASE_* are set (deployed site).
 * Without them (local development) the app renders as before and the backend
 * uses its development user. Nothing renders until the session is known, so
 * no request is ever sent without the user's token.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null | undefined>(
    authEnabled ? undefined : null,
  );

  useEffect(() => {
    if (!supabase) return;
    const apply = (s: Session | null) => {
      setAccessToken(s?.access_token ?? null); // before children render
      setSession(s);
    };
    void supabase.auth.getSession().then(({ data }) => apply(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, s) => apply(s));
    // A 401 with a token: try one refresh, otherwise sign out (back to sign-in).
    setUnauthorizedHandler(() => {
      void supabase!.auth.refreshSession().then(({ error }) => {
        if (error) void supabase!.auth.signOut();
      });
    });
    return () => {
      data.subscription.unsubscribe();
      setUnauthorizedHandler(null);
    };
  }, []);

  const signOut = useCallback(async () => {
    await supabase?.auth.signOut();
  }, []);

  if (!authEnabled) {
    return (
      <AuthContext.Provider value={{ enabled: false, email: null, signOut }}>
        {children}
      </AuthContext.Provider>
    );
  }
  if (session === undefined) {
    return (
      <div className="flex min-h-dvh items-center justify-center text-subtle">
        <Spinner className="size-5" />
      </div>
    );
  }
  if (!session) return <SignIn />;
  return (
    <AuthContext.Provider
      value={{ enabled: true, email: session.user.email ?? null, signOut }}
    >
      {children}
    </AuthContext.Provider>
  );
}

function SignIn() {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "signin") {
        const { error } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (error) setError(error.message);
      } else {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: window.location.origin },
        });
        if (error) setError(error.message);
        else if (!data.session) {
          setNotice(
            "Check your email and open the confirmation link, then sign in here.",
          );
          setMode("signin");
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center px-4">
      <form
        onSubmit={submit}
        className="w-full max-w-sm space-y-5 rounded-xl border border-border bg-surface p-6"
      >
        <div className="space-y-2">
          <Logo />
          <p className="text-sm text-muted">
            {mode === "signin"
              ? "Sign in to see your cameras and memories."
              : "Create your Recall account."}
          </p>
        </div>
        <Input
          id="email"
          label="Email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Input
          id="password"
          label="Password"
          type="password"
          autoComplete={mode === "signin" ? "current-password" : "new-password"}
          minLength={8}
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint={mode === "signup" ? "At least 8 characters." : undefined}
        />
        {error && <p className="text-sm text-red-400">{error}</p>}
        {notice && <p className="text-sm text-emerald-400">{notice}</p>}
        <Button
          type="submit"
          variant="primary"
          className="w-full"
          disabled={busy}
        >
          {busy
            ? "Please wait…"
            : mode === "signin"
              ? "Sign in"
              : "Create account"}
        </Button>
        <button
          type="button"
          className="w-full text-center text-xs text-muted hover:text-fg"
          onClick={() => {
            setMode(mode === "signin" ? "signup" : "signin");
            setError(null);
          }}
        >
          {mode === "signin"
            ? "No account yet? Create one"
            : "Already have an account? Sign in"}
        </button>
      </form>
    </div>
  );
}
