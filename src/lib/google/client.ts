/** The browser's read of the student's Google Calendar (2026-11-28): the route's answer, as one of three states. */
import type { GoogleCalendarEvent } from "./events";

export type GoogleRead = { status: "off" } | { status: "on"; events: GoogleCalendarEvent[] } | { status: "error"; message: string };

/** Events for the days from `from` up to (not including) `to`, at most 45 days. "off" without Calendar connected. */
export async function readGoogleCalendar(from: string, to: string, signal?: AbortSignal): Promise<GoogleRead> {
  try {
    const res = await fetch(`/api/google/calendar/events?from=${from}&to=${to}`, { cache: "no-store", signal });
    const body = (await res.json().catch(() => ({}))) as { connected?: boolean; events?: GoogleCalendarEvent[]; reconnect?: boolean };
    if (!res.ok) return { status: "error", message: body.reconnect ? "Reconnect Google Calendar in Settings." : "Couldn't read your Google Calendar." };
    return body.connected ? { status: "on", events: body.events ?? [] } : { status: "off" };
  } catch {
    return { status: "error", message: "Couldn't read your Google Calendar." };
  }
}
