"use client";

import Link from "next/link";
import { type ReactNode, useActionState, useEffect, useState } from "react";
import { type AuthState, requestReset, resendConfirmation, signIn, signUp, updatePassword } from "@/app/auth/actions";
import { useAvatarPreview } from "@/components/brand/avatar-preview";
import { AvatarPicker } from "@/components/auth/AvatarPicker";
import { Button } from "@/components/ui/Button";
import type { AvatarId } from "@/lib/avatars";
import { MIN_PASSWORD } from "@/lib/auth/validate";
import { cn } from "@/lib/cn";

/**
 * Figma: Field/Name, Field/Email, Field/Password (12 · Log in, 13 · Sign up): a 16 px label row
 * (with an optional link on the right), a 76 px parchment input with a 3.5 px border that turns
 * wisteria when focused, and "Show" inside a password field.
 */
function Field({ label, name, type = "text", autoComplete, placeholder, hint, trailing, minLength, required = true, compact = false }: { label: string; name: string; type?: string; autoComplete: string; placeholder?: string; hint?: string; trailing?: ReactNode; minLength?: number; required?: boolean; compact?: boolean }) {
  const [shown, setShown] = useState(false);
  const password = type === "password";
  return (
    <div className={cn("flex flex-col", compact ? "gap-[7px]" : "gap-[10px]")}>
      <div className="flex items-center justify-between">
        <label htmlFor={`field-${name}`} className={cn("font-semibold text-wisteria-deep", compact ? "text-[14px]" : "text-[16px]")}>
          {label}
        </label>
        {trailing}
      </div>
      <div className="relative">
        <input
          id={`field-${name}`}
          name={name}
          type={password && shown ? "text" : type}
          required={required}
          autoComplete={autoComplete}
          placeholder={placeholder}
          minLength={minLength}
          className={cn(
            "w-full border-alice-deep bg-parchment font-semibold text-prussian lip-alice placeholder:text-periwinkle-deep focus:border-wisteria focus:outline-none focus:lip-periwinkle",
            // Compact (the log-in screen, owner 2026-12-01): about 70% of the Figma field.
            compact ? "h-[54px] rounded-[17px] border-[2.5px] px-[18px] text-[17px] lip-4" : "h-[76px] rounded-[24px] border-[3.5px] px-[26px] text-[24px] lip-5",
            password && (compact ? "pr-[64px]" : "pr-[90px]"),
          )}
        />
        {password && (
          <button
            type="button"
            onClick={() => setShown((s) => !s)}
            aria-pressed={shown}
            className={cn("absolute top-1/2 -translate-y-1/2 font-semibold text-wisteria-deep", compact ? "right-[18px] text-[14px]" : "right-[26px] text-[16px]")}
          >
            {shown ? "Hide" : "Show"}
          </button>
        )}
      </div>
      {hint && <span className="text-[14px] text-wisteria-deep">{hint}</span>}
    </div>
  );
}

function Form({ action, submit, children, actions, hideOnNotice, prepare, compact = false }: { action: (s: AuthState, d: FormData) => Promise<AuthState>; submit: string; children: ReactNode; actions?: ReactNode; hideOnNotice?: boolean; prepare?: (data: FormData) => void; compact?: boolean }) {
  const [state, run, pending] = useActionState(action, undefined);
  // The resend offer is its own form, so it sits after this one (forms don't nest).
  const resend = state?.resend ? <ResendLink email={state.resend.email} sent={state.resend.sent} /> : null;
  if (hideOnNotice && state?.notice)
    return (
      <div className="flex flex-col gap-[16px]">
        <p role="status" className="rounded-[20px] border-2 border-alice-deep bg-parchment px-[22px] py-[18px] text-[17px] font-semibold text-prussian lip-4 lip-alice">
          {state.notice}
        </p>
        {resend}
      </div>
    );
  return (
    <div className="flex flex-col gap-[16px]">
      <form
        action={(data) => {
          prepare?.(data);
          run(data);
        }}
        className={cn("flex flex-col", compact ? "gap-[20px]" : "gap-[24px]")}
      >
        <div className={cn("flex flex-col", compact ? "gap-[14px]" : "gap-[20px]")}>{children}</div>
        {state?.error && (
          <p role="alert" className="text-[15px] font-semibold text-prussian">
            {state.error}
          </p>
        )}
        {state?.notice && (
          <p role="status" className="text-[15px] font-semibold text-wisteria-deep">
            {state.notice}
          </p>
        )}
        <div className={cn("flex flex-wrap items-center", compact ? "gap-[10px]" : "gap-[14px]")}>
          <Button type="submit" disabled={pending} size={compact ? "sm" : "md"}>
            {pending ? "One moment…" : submit}
          </Button>
          {actions}
        </div>
      </form>
      {resend}
    </div>
  );
}

/**
 * Seconds between confirmation emails (owner, 2026-11-07; was 60). Supabase refuses a second one
 * sooner than its own interval per user (Auth → Rate Limits / SMTP "minimum interval"), which must
 * be at most this, or a resend after the wait is refused with "We sent one a moment ago".
 */
const RESEND_COOLDOWN_S = 10;

/**
 * "Didn't get the email?" under a sign-up notice or an unconfirmed log-in: sends the confirmation
 * link again, then waits 10 seconds before offering once more (right after sign-up the wait is
 * already running, since one just went out). The address comes from the form that was just
 * submitted, so nothing is typed twice.
 */
function ResendLink({ email, sent }: { email: string; sent: boolean }) {
  const [state, run, pending] = useActionState(resendConfirmation, undefined);
  const [left, setLeft] = useState(sent ? RESEND_COOLDOWN_S : 0);
  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);
  return (
    <form
      action={(data) => {
        setLeft(RESEND_COOLDOWN_S);
        run(data);
      }}
      data-part="resend-confirmation"
      className="flex flex-col gap-[8px]"
    >
      <input type="hidden" name="email" value={email} readOnly />
      <p className="flex flex-wrap items-center gap-x-[6px] text-[15px] text-wisteria-deep">
        <span>Didn&apos;t get the email? Check your spam folder, or</span>
        <button type="submit" disabled={pending || left > 0} className="font-semibold underline underline-offset-2 disabled:no-underline disabled:opacity-70">
          {pending ? "sending…" : left > 0 ? `resend it in ${left} s` : "resend it"}
        </button>
      </p>
      {state?.error && (
        <p role="alert" className="text-[15px] font-semibold text-prussian">
          {state.error}
        </p>
      )}
      {state?.notice && (
        <p role="status" className="text-[15px] font-semibold text-wisteria-deep">
          {state.notice}
        </p>
      )}
    </form>
  );
}

const linkClass = "font-semibold text-wisteria-deep hover:underline";

function GhostLink({ href, children, compact = false }: { href: string; children: ReactNode; compact?: boolean }) {
  return (
    <Link
      href={href}
      className={cn(
        "pressable inline-flex items-center justify-center border-[2.5px] border-periwinkle-deep bg-parchment font-bold leading-none text-wisteria-deep lip-5 lip-periwinkle",
        compact ? "rounded-[20px] px-5 py-3 text-[15px]" : "rounded-[20px] px-8 py-4 text-[17px]",
      )}
    >
      {children}
    </Link>
  );
}

export function SignInForm({ next, notice }: { next: string; notice?: string }) {
  return (
    <div className="flex flex-col gap-[16px]">
      {notice && (
        <p role="status" className="rounded-[20px] border-2 border-alice-deep bg-parchment px-[22px] py-[16px] text-[15px] font-semibold text-prussian lip-4 lip-alice">
          {notice}
        </p>
      )}
      <Form action={signIn} submit="Log in" compact actions={<GhostLink href="/sign-up" compact>Create an account</GhostLink>}>
        <input type="hidden" name="next" value={next} />
        <Field label="Email" name="email" type="email" autoComplete="email" placeholder="you@school.edu" compact />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          placeholder="••••••••"
          compact
          trailing={
            <Link href="/forgot-password" className={cn(linkClass, "text-[14px]")}>
              Forgot password?
            </Link>
          }
        />
      </Form>
    </div>
  );
}

export function SignUpForm() {
  const { preview, setPreview } = useAvatarPreview();
  return (
    <Form action={signUp} submit="Sign up" hideOnNotice actions={<GhostLink href="/sign-in">I have an account</GhostLink>} prepare={withTimezone}>
      <Field label="Name" name="name" autoComplete="name" placeholder="Your name" required={false} />
      <Field label="Email" name="email" type="email" autoComplete="email" placeholder="you@school.edu" />
      <Field label="Password" name="password" type="password" autoComplete="new-password" placeholder={`At least ${MIN_PASSWORD} characters`} minLength={MIN_PASSWORD} />
      <input type="hidden" name="avatar" value={preview} readOnly />
      {/* The picker sits in the aside on wide screens (SignUpAside); here for narrow ones. */}
      <div className="md:hidden">
        <AvatarPicker value={preview} onChange={setPreview} compact />
      </div>
    </Form>
  );
}

/** The sign-up screen's right side: the avatar picker, sharing its choice with the form and the top bar. */
export function SignUpAside() {
  const { preview, setPreview } = useAvatarPreview();
  return (
    <div className="hidden md:block">
      <AvatarPicker value={preview} onChange={setPreview as (a: AvatarId) => void} />
    </div>
  );
}

/**
 * The browser's timezone, added at submit time so day boundaries (streaks, due dates) match the
 * student's. Read when the form is sent, not into a hidden field: React resets a form's fields
 * after an action answers (a rejected password), which emptied a field set once on mount.
 */
function withTimezone(data: FormData) {
  try {
    data.set("timezone", Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    /* left out: the profile falls back to UTC and Settings can change it */
  }
}

export function ForgotForm() {
  return (
    <Form action={requestReset} submit="Send reset link" hideOnNotice actions={<GhostLink href="/sign-in">Back to log in</GhostLink>}>
      <Field label="Email" name="email" type="email" autoComplete="email" placeholder="you@school.edu" />
    </Form>
  );
}

export function ResetForm() {
  return (
    <Form action={updatePassword} submit="Save new password">
      <Field label="New password" name="password" type="password" autoComplete="new-password" placeholder={`At least ${MIN_PASSWORD} characters`} minLength={MIN_PASSWORD} />
    </Form>
  );
}
