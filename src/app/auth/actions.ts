"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { DEFAULT_AVATAR, isAvatar } from "@/lib/avatars";
import { safeNext } from "@/lib/auth/paths";
import { SiteUrlError, linkOrigin, siteUrl } from "@/lib/auth/site";
import { passwordProblem, validEmail } from "@/lib/auth/validate";
import { SupabaseNotConfiguredError } from "@/lib/supabase/env";
import { cookieClient } from "@/lib/supabase/server";
import { flushLogs, logEvent } from "@/lib/server/log";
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

/*
 * The log (2026-11-30): each action writes its event with `source: "server"` and the page's route,
 * never the email or password, and stores it before it returns or redirects (a server action has no
 * request line, and `redirect` throws).
 */
export async function signIn(_: AuthState, data: FormData): Promise<AuthState> {
  ensureLogSink();
  const email = text(data, "email").trim();
  const password = text(data, "password");
  const next = safeNext(text(data, "next"));
  const result = await withClient(async (client) => {
    const { data: signed, error } = await client.auth.signInWithPassword({ email, password });
    if (!error) {
      logEvent("info", "auth.sign-in", { source: "server", route: "/sign-in", userId: signed.user?.id ?? null, data: {} });
      return undefined;
    }
    // "Email not confirmed" is only revealed to someone who knows the password.
    if (error.code === "email_not_confirmed") {
      logEvent("warn", "auth.sign-in-failed", { source: "server", route: "/sign-in", userId: null, reason: "unconfirmed", data: {} });
      return { error: "Confirm your email first: open the link we sent you.", resend: { email, sent: false } };
    }
    logEvent("warn", "auth.sign-in-failed", { source: "server", route: "/sign-in", userId: null, reason: error.status !== undefined && (error.status >= 500 || error.status === 429) ? "auth-error" : "invalid-credentials", data: {} });
    return { error: "Invalid email or password." };
  });
  await flushLogs();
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
  ensureLogSink();
  const result = await withClient(async (client) => {
    const { data: made, error } = await client.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: `${await origin()}/auth/callback`, data: { ...(timezone ? { timezone } : {}), ...(name ? { name } : {}), avatar } },
    });
    // The same answer whether or not the address already has an account.
    if (error && error.status !== undefined && error.status >= 500) return { error: "Couldn't create the account. Try again in a moment." };
    if (error && error.code !== "user_already_exists") return { error: "Couldn't create the account. Check the details and try again." };
    // A new account only: Supabase answers an address that already has one with no identities.
    if (!error && made.user && (made.user.identities?.length ?? 0) > 0) logEvent("info", "auth.sign-up", { source: "server", route: "/sign-up", userId: made.user.id, data: {} });
    return { notice: "Check your email: we sent a link to confirm your account.", resend: { email, sent: true } };
  });
  await flushLogs();
  return result;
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
  ensureLogSink();
  const result = await withClient(async (client) => {
    const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: `${await origin()}/auth/callback?next=/reset-password` });
    if (error) {
      // GoTrue's message can quote the address: only its name, code and status are logged.
      const limited = error.status === 429 || error.code === "over_email_send_rate_limit" || error.code === "over_request_rate_limit";
      logEvent("error", "auth.password-reset", { source: "server", route: "/forgot-password", userId: null, reason: limited ? "rate-limited" : "email-failed", status: error.status, error: { name: error.name, message: error.code ?? "auth-error", code: error.code }, data: { step: "requested" } });
      if (limited) return { error: "Too many email requests. Wait a few minutes, then try again." };
      return { error: "Couldn't send the reset email. Try again in a moment. If this continues, contact support." };
    }
    logEvent("info", "auth.password-reset", { source: "server", route: "/forgot-password", userId: null, data: { step: "requested" } });
    return { notice: "If that email has an account, we sent a link to reset the password." };
  });
  await flushLogs();
  return result;
}

export async function updatePassword(_: AuthState, data: FormData): Promise<AuthState> {
  const password = text(data, "password");
  const problem = passwordProblem(password);
  if (problem) return { error: problem };
  ensureLogSink();
  const result = await withClient(async (client) => {
    const { data: updated, error } = await client.auth.updateUser({ password });
    if (!error) {
      // The user updateUser answers with: no extra read for the log.
      logEvent("info", "auth.password-reset", { source: "server", route: "/reset-password", userId: updated.user?.id ?? null, data: { step: "completed" } });
      return undefined;
    }
    if (error.code === "same_password") return { error: "Choose a password you haven't used for this account." };
    return { error: "Couldn't update the password. Request a new link and try again." };
  });
  await flushLogs();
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
