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
