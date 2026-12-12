import type { JourneyStop } from "@/types";

const ms = (iso: string) => new Date(iso).getTime();

/** Local calendar day, e.g. "2026-12-12" (sorts by date). */
export function dayKey(time: string | number): string {
  const d = new Date(time);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** When a stop is known to have ended: seen leaving, or its last sighting. */
export function stopEnd(stop: JourneyStop): string {
  return stop.left_at ?? stop.last_seen;
}

/** Where the item was seen most recently. Not always the stop that began last:
 *  an earlier camera may have had it in view for longer. */
export function latestStop(stops: JourneyStop[]): JourneyStop | undefined {
  return stops.reduce<JourneyStop | undefined>((a, b) => (a && ms(a.last_seen) > ms(b.last_seen) ? a : b), undefined);
}

/** A stop belongs to every day it touches (it may last overnight). */
export function onDay(stop: JourneyStop, day: string): boolean {
  return dayKey(stop.first_seen) <= day && day <= dayKey(stopEnd(stop));
}

/** Days with at least one stop starting or ending on them, newest first. */
export function journeyDays(stops: JourneyStop[]): string[] {
  return [...new Set(stops.flatMap((s) => [dayKey(s.first_seen), dayKey(stopEnd(s))]))].sort().reverse();
}

export function dayLabel(day: string, now: number = Date.now()): string {
  if (day === dayKey(now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === dayKey(yesterday.getTime())) return "Yesterday";
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(
    new Date(y, m - 1, d),
  );
}

/** "2 h 5 min" between two times; null when under a minute. */
export function duration(from: string, to: string): string | null {
  const minutes = Math.round((ms(to) - ms(from)) / 60_000);
  if (minutes < 1) return null;
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    return hours % 24 ? `${days} d ${hours % 24} h` : `${days} d`;
  }
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}
