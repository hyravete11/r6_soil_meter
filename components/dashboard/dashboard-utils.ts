import type { Device, Reading, ReadingPoint } from "./dashboard-types";

export const TIMEZONES = [
  "Asia/Kolkata",
  "Asia/Colombo",
  "UTC",
  "Asia/Dubai",
  "Europe/London",
  "America/New_York",
] as const;

export const WINDOW_MS = 24 * 60 * 60 * 1000;

/** How often the meter uploads a reading. */
export const READING_INTERVAL_MS = 30 * 60 * 1000;
/** A pause longer than this multiple of the interval counts as missing readings. */
const GAP_TOLERANCE = 1.5;

/** A stretch of time the meter skipped, e.g. while it was charging. */
export type ReadingGap = {
  /** Timestamp of the reading before the pause. */
  start: number;
  /** Timestamp of the reading after the pause. */
  end: number;
};

export function isTheme(value: string): value is "light" | "dark" | "system" {
  return value === "light" || value === "dark" || value === "system";
}

export function formatTimestamp(value: string | null, timezone: string): string {
  if (!value) return "No reading timestamp";
  return new Intl.DateTimeFormat(undefined, {
    timeZone: timezone,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  }).format(new Date(value));
}

export function formatAxisTime(timestamp: number, timezone: string): string {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: timezone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(timestamp);
}

/** Narrows the `GET /api/devices` response. */
export function isDeviceList(value: unknown): value is { devices: Device[] } {
  return (
    !!value &&
    typeof value === "object" &&
    Array.isArray((value as { devices?: unknown }).devices)
  );
}

/** Narrows the `GET /api/telemetry` response. */
export function isReadingList(value: unknown): value is { readings: Reading[] } {
  return (
    !!value &&
    typeof value === "object" &&
    Array.isArray((value as { readings?: unknown }).readings)
  );
}

/** Keeps only the readings inside the chart window, ascending by time. */
export function toReadingPoints(readings: Reading[], now: number): ReadingPoint[] {
  return readings
    .filter((reading) => {
      const timestamp = Date.parse(reading.recordedAt);
      return Number.isFinite(timestamp) && timestamp >= now - WINDOW_MS;
    })
    .map((reading) => ({ ...reading, timestamp: Date.parse(reading.recordedAt) }))
    .sort((left, right) => left.timestamp - right.timestamp);
}

/**
 * Walks the plotted readings and returns every stretch where the meter went
 * quiet for longer than its upload interval, so the chart can shade them red.
 */
export function findReadingGaps(points: ReadingPoint[]): ReadingGap[] {
  const gaps: ReadingGap[] = [];

  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    const elapsed = current.timestamp - previous.timestamp;
    if (elapsed <= READING_INTERVAL_MS * GAP_TOLERANCE) continue;

    gaps.push({
      start: previous.timestamp,
      end: current.timestamp,
    });
  }

  return gaps;
}
