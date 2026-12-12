import { isAuthError, isAuthRetryableFetchError } from "@supabase/supabase-js";

export const MIN_PASSWORD = 8;

const MESSAGES: Record<string, string> = {
  invalid_credentials: "The email or password is incorrect.",
  email_not_confirmed: "Confirm your email first. Open the link we sent you, then sign in.",
  email_address_invalid: "Enter a valid email address.",
  email_address_not_authorized: "Recall can’t send email to this address yet.",
  email_exists: "An account with this email already exists. Sign in instead.",
  user_already_exists: "An account with this email already exists. Sign in instead.",
  over_email_send_rate_limit: "Too many emails were sent. Wait a few minutes, then try again.",
  over_request_rate_limit: "Too many tries. Wait a few minutes, then try again.",
  same_password: "Choose a password you haven’t used here before.",
  signup_disabled: "New accounts can’t be created right now.",
  user_banned: "This account can’t sign in.",
  weak_password: "That password is too easy to guess. Try a longer one.",
  otp_expired: "That link has expired or was already used. Ask for a new one.",
};

export function messageForCode(code: string): string {
  return MESSAGES[code] ?? "That link didn’t work. Ask for a new one.";
}

export function authMessage(error: unknown): string {
  if (isAuthRetryableFetchError(error)) return "Can’t reach the sign-in service. Check your internet connection.";
  if (isAuthError(error) && error.code && MESSAGES[error.code]) return MESSAGES[error.code];
  return error instanceof Error && error.message ? error.message : "Something went wrong. Try again.";
}

export function emailProblem(email: string): string | null {
  if (!email.trim()) return "Enter your email.";
  return /^\S+@\S+\.\S+$/.test(email.trim()) ? null : "Enter a valid email address.";
}

export function newPasswordProblem(password: string): string | null {
  return password.length < MIN_PASSWORD ? `Use at least ${MIN_PASSWORD} characters for your password.` : null;
}

export function confirmProblem(password: string, confirm: string): string | null {
  if (!confirm) return "Enter the password again to confirm it.";
  return confirm === password ? null : "The passwords don’t match.";
}
