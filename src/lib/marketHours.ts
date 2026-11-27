import type { MarketStatus } from "./types";

/** Approximate NSE holidays for 2026 (extend as needed). */
const HOLIDAYS_2026 = new Set([
  "2026-01-26",
  "2026-03-03",
  "2026-03-26",
  "2026-03-31",
  "2026-04-03",
  "2026-04-14",
  "2026-05-01",
  "2026-08-15",
  "2026-09-14",
  "2026-10-02",
  "2026-10-20",
  "2026-11-05",
  "2026-11-24",
  "2026-12-25",
]);

export function getIstClock(date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    weekday: "short",
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(date).map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: parts.weekday,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function istParts(date = new Date()) {
  return getIstClock(date);
}

export function isNseHoliday(date = new Date()): boolean {
  return HOLIDAYS_2026.has(istParts(date).date);
}

/** Weekday that is not on the local holiday list. */
export function isTradingSessionDay(date = new Date()): boolean {
  const p = istParts(date);
  if (p.weekday === "Sat" || p.weekday === "Sun") return false;
  return !HOLIDAYS_2026.has(p.date);
}

export function getMarketStatus(now = new Date()): MarketStatus {
  const p = istParts(now);
  const asOf = now.toISOString();
  const mins = p.hour * 60 + p.minute;

  if (HOLIDAYS_2026.has(p.date)) {
    return { state: "holiday", label: "Market holiday", asOf };
  }

  const weekend = p.weekday === "Sat" || p.weekday === "Sun";
  if (weekend) {
    return { state: "closed", label: "Weekend — last session board", asOf };
  }

  const open = 9 * 60 + 15;
  const close = 15 * 60 + 30;
  const pre = 9 * 60;

  if (mins >= open && mins < close) {
    const h = String(p.hour).padStart(2, "0");
    const m = String(p.minute).padStart(2, "0");
    return { state: "live", label: `Live ${h}:${m}`, asOf };
  }

  if (mins >= pre && mins < open) {
    return { state: "preopen", label: "Pre-open", asOf };
  }

  return { state: "closed", label: "Market closed — last session board", asOf };
}

export function isMarketLive(now = new Date()): boolean {
  return getMarketStatus(now).state === "live";
}

/**
 * Mon–Fri, 09:15–15:30 IST — ignores the holiday list.
 * Used to gate auto-refresh polling.
 */
export function isWeekdayMarketHours(now = new Date()): boolean {
  const p = istParts(now);
  if (p.weekday === "Sat" || p.weekday === "Sun") return false;
  const mins = p.hour * 60 + p.minute;
  const open = 9 * 60 + 15;
  const close = 15 * 60 + 30;
  return mins >= open && mins < close;
}

/** NSE cash session length (09:15–15:30 IST), minutes. */
export const NSE_SESSION_MINUTES = 375;

/**
 * Minutes elapsed in the NSE session for pace metrics.
 * Live: minutes since 09:15 (clamped 1…375).
 * Pre-open / closed / holiday / weekend: full session (375) so pace ≈ day totals.
 */
export function sessionElapsedMinutes(now = new Date()): number {
  const status = getMarketStatus(now);
  if (status.state !== "live") return NSE_SESSION_MINUTES;
  const p = istParts(now);
  const mins = p.hour * 60 + p.minute;
  const open = 9 * 60 + 15;
  return Math.min(NSE_SESSION_MINUTES, Math.max(1, mins - open));
}

/** Walk back from a YMD (or Date) to the previous NSE trading day. */
export function previousTradingDay(from: string | Date = new Date()): string {
  let d =
    typeof from === "string"
      ? new Date(`${from}T12:00:00+05:30`)
      : new Date(from.getTime());
  for (let i = 0; i < 15; i++) {
    d = new Date(d.getTime() - 24 * 60 * 60_000);
    if (isTradingSessionDay(d)) return getIstClock(d).date;
  }
  return typeof from === "string" ? from : getIstClock(from).date;
}

/**
 * IST date of the NSE session whose OI / open baselines apply.
 * After midnight / before 09:15 (and weekends/holidays) → last trading day,
 * so we don't look for an empty "today" session-open file.
 */
export function oiSessionDate(now = new Date()): string {
  const p = istParts(now);
  const mins = p.hour * 60 + p.minute;
  const open = 9 * 60 + 15;
  if (isTradingSessionDay(now) && mins >= open) return p.date;
  return previousTradingDay(p.date);
}
