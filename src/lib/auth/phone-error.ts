/**
 * What the Account card says when Supabase Auth refuses a phone change. Supabase answers
 * "Unable to get SMS provider" when the project has no SMS provider set up (Authentication →
 * Sign In / Providers → Phone in the Supabase dashboard), and phone_provider_disabled when phone
 * is off. That's Orca's setup, not the student's mistake, so it reads as unavailable. A provider
 * that is set up but fails to send (sms_send_failed: a bad number, no credit) keeps its own message.
 */
export type PhoneProblem = { kind: "no-sms" | "other"; message: string };

const NO_SMS = /unable to get sms provider|unsupported phone provider|phone (signups|logins) are disabled/i;

export function phoneProblem(error: { message: string; code?: string }): PhoneProblem {
  if (error.code === "phone_provider_disabled" || NO_SMS.test(error.message)) {
    return { kind: "no-sms", message: "Orca can't send text messages yet, so a phone number can't be added for now." };
  }
  return { kind: "other", message: error.message };
}
