"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { DEFAULT_AVATAR, isAvatar } from "@/lib/avatars";
import { safeNext } from "@/lib/auth/paths";
import { SiteUrlError, linkOrigin, siteUrl } from "@/lib/auth/site";
import { passwordProblem, validEmail } from "@/lib/auth/validate";
import { SupabaseNotConfiguredError } from "@/lib/supabase/env";
import { cookieClient } from "@/lib/supabase/server";
import { logEvent } from "@/lib/server/log";
import { ensureLogSink, scheduleFlush } from "@/lib/server/log-sink";

/**
 * What a form shows after submitting: an error, or a notice (the next step, e.g. "check your email").
 * `resend` is an address still waiting for its confirmation email: the form then offers to send it
 * again (`sent`: one went out just now, so the offer starts with its wait).
 */
export type AuthState = { error?: string; notice?: string; resend?: { email: string; sent: boolean } } | undefined;

const text = (data: FormData, key: string) => (typeof data.get(key) === "string" ? (data.get(key) as string) : "");

/** Where an emailed link brings the student back: `SITE_URL` (src/lib/auth/site.ts); the request's host only in development. */
async function origin(): Promise<string> {
  const h = await headers();
  return linkOrigin({
    siteUrl: siteUrl(),
    production: process.env.NODE_ENV === "production",
    host: h.get("x-forwarded-host") ?? h.get("host"),
    proto: h.get("x-forwarded-proto"),
  });
}

/**
 * Runs one auth call; a database that isn't configured is reported as such, never as a bad
 * password, and a site address that's missing stops the email with a message instead of a link
 * to the wrong place (the cause is logged for the owner; the student sees that it's Orca's fault).
 */
async function withClient(run: (client: Awaited<ReturnType<typeof cookieClient>>) => Promise<AuthState>): Promise<AuthState> {
  try {
    return await run(await cookieClient());
  } catch (e) {
    if (e instanceof SupabaseNotConfiguredError) return { error: e.message };
    if (e instanceof SiteUrlError) {
      ensureLogSink();
      logEvent("error", "server.error", { source: "server", reason: "site-url", error: e, data: { routeType: "action" } });
      scheduleFlush();
      return { error: "Orca can't send email links right now (its site address isn't configured). Try again later." };
    }
    throw e;
  }
}

export async function signIn(_: AuthState, data: FormData): Promise<AuthState> {
  const email = text(data, "email").trim();
  const password = text(data, "password");
  const next = safeNext(text(data, "next"));
  const result = await withClient(async (client) => {
    const { error } = await client.auth.signInWithPassword({ email, password });
    if (!error) return undefined;
    // "Email not confirmed" is only revealed to someone who knows the password.
    if (error.code === "email_not_confirmed") return { error: "Confirm your email first: open the link we sent you.", resend: { email, sent: false } };
    return { error: "Invalid email or password." };
  });
  if (result) return result;
  // Signed in: where they were going, else their courses (`/`).
  redirect(next);
}

export async function signUp(_: AuthState, data: FormData): Promise<AuthState> {
  const email = text(data, "email").trim();
  const password = text(data, "password");
  const timezone = text(data, "timezone");
  // The name and the sea-buddy avatar (Figma: 13 · Sign up) ride along as metadata; the profile
  // trigger keeps a real creature and a non-empty name, and falls back otherwise.
  const name = text(data, "name").trim().slice(0, 80);
  const avatarChoice = text(data, "avatar");
  const avatar = isAvatar(avatarChoice) ? avatarChoice : DEFAULT_AVATAR;
  if (!validEmail(email)) return { error: "Enter a valid email address." };
  const problem = passwordProblem(password);
  if (problem) return { error: problem };
  return withClient(async (client) => {
    const { error } = await client.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: `${await origin()}/auth/callback`, data: { ...(timezone ? { timezone } : {}), ...(name ? { name } : {}), avatar } },
    });
    // The same answer whether or not the address already has an account.
    if (error && error.status !== undefined && error.status >= 500) return { error: "Couldn't create the account. Try again in a moment." };
    if (error && error.code !== "user_already_exists") return { error: "Couldn't create the account. Check the details and try again." };
    return { notice: "Check your email: we sent a link to confirm your account.", resend: { email, sent: true } };
  });
}

/**
 * Sends the confirmation email again (the sign-up notice and an unconfirmed log-in offer it). The
 * answer is the same whether or not the address has an unconfirmed account, so the form can't be
 * used to find out who has signed up; Supabase itself sends nothing to a confirmed or unknown address.
 */
export async function resendConfirmation(_: AuthState, data: FormData): Promise<AuthState> {
  const email = text(data, "email").trim();
  if (!validEmail(email)) return { error: "Enter a valid email address." };
  return withClient(async (client) => {
    const { error } = await client.auth.resend({ type: "signup", email, options: { emailRedirectTo: `${await origin()}/auth/callback` } });
    if (error?.code === "over_email_send_rate_limit") return { error: "We sent one a moment ago. Wait a few seconds, then try again." };
    if (error && error.status !== undefined && error.status >= 500) return { error: "Couldn't send the email. Try again in a moment." };
    return { notice: "If that address is waiting to be confirmed, we sent a new link." };
  });
}

export async function requestReset(_: AuthState, data: FormData): Promise<AuthState> {
  const email = text(data, "email").trim();
  if (!validEmail(email)) return { error: "Enter a valid email address." };
  return withClient(async (client) => {
    const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: `${await origin()}/auth/callback?next=/reset-password` });
    if (error) {
      console.error("auth: password reset email failed", { code: error.code, status: error.status });
      if (error.status === 429 || error.code === "over_email_send_rate_limit" || error.code === "over_request_rate_limit") {
        return { error: "Too many email requests. Wait a few minutes, then try again." };
      }
      return { error: "Couldn't send the reset email. Try again in a moment. If this continues, contact support." };
    }
    return { notice: "If that email has an account, we sent a link to reset the password." };
  });
}

export async function updatePassword(_: AuthState, data: FormData): Promise<AuthState> {
  const password = text(data, "password");
  const problem = passwordProblem(password);
  if (problem) return { error: problem };
  const result = await withClient(async (client) => {
    const { error } = await client.auth.updateUser({ password });
    if (!error) return undefined;
    if (error.code === "same_password") return { error: "Choose a password you haven't used for this account." };
    return { error: "Couldn't update the password. Request a new link and try again." };
  });
  if (result) return result;
  redirect("/");
}

export async function signOut(): Promise<void> {
  try {
    await (await cookieClient()).auth.signOut();
  } catch (e) {
    if (!(e instanceof SupabaseNotConfiguredError)) throw e;
  }
  redirect("/sign-in");
}
