import type { Device, Reading, ReadingPoint } from "./dashboard-types";

export const TIMEZONES = [
  "Asia/Kolkata",
  "Asia/Colombo",
  "UTC",
  "Asia/Dubai",
  "Europe/London",
  "America/New_York",
] as const;

/**
 * Chart windows offered by the time scale selector. `ms` is how far back from
 * now a reading still counts as part of the window.
 */
export const TIME_RANGES = {
  "1m": { label: "1 min", ms: 60 * 1000 },
  "5m": { label: "5 min", ms: 5 * 60 * 1000 },
  "30m": { label: "30 min", ms: 30 * 60 * 1000 },
  "1h": { label: "1 hour", ms: 60 * 60 * 1000 },
  "4h": { label: "4 hours", ms: 4 * 60 * 60 * 1000 },
  "1d": { label: "24 hours", ms: 24 * 60 * 60 * 1000 },
  "1w": { label: "Week", ms: 7 * 24 * 60 * 60 * 1000 },
} as const;

export type TimeRange = keyof typeof TIME_RANGES;

/** Selector order, taken from the declaration order above. */
export const TIME_RANGE_VALUES = Object.keys(TIME_RANGES) as TimeRange[];

export const DEFAULT_TIME_RANGE: TimeRange = "1d";

/** A pause longer than this multiple of the usual spacing counts as missing readings. */
const GAP_TOLERANCE = 1.5;

/** A stretch of time the meter skipped, e.g. while it was charging. */
export type ReadingGap = {
  /** Timestamp of the reading before the pause. */
  start: number;
  /** Timestamp of the reading after the pause. */
  end: number;
};

/** Message the meter uploads when it enters charging mode. */
const CHARGING_START_MESSAGE = "Charging mode";
/** Message the meter uploads when charging mode ends. */
const CHARGING_END_MESSAGE = "charging mode ended";

/** A stretch of time the meter spent in charging mode. */
export type ChargingWindow = {
  /** Timestamp of the "Charging mode" reading. */
  start: number;
  /** Timestamp of the "Charging mode ended" reading. */
  end: number;
};

export function isTheme(value: string): value is "light" | "dark" | "system" {
  return value === "light" || value === "dark" || value === "system";
}

export function isTimeRange(value: string): value is TimeRange {
  // `in` would also match inherited keys like "constructor" on this plain object.
  return Object.prototype.hasOwnProperty.call(TIME_RANGES, value);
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

export function formatAxisTime(
  timestamp: number,
  timezone: string,
  withSeconds = false,
): string {
  const options: Intl.DateTimeFormatOptions = {
    timeZone: timezone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  };
  // Short windows repeat the same minute on every tick, so show the seconds.
  if (withSeconds) options.second = "2-digit";

  return new Intl.DateTimeFormat(undefined, options).format(timestamp);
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

/** Maps readings to ascending chart points, dropping rows with a bad timestamp. */
export function toReadingPoints(readings: Reading[]): ReadingPoint[] {
  return readings
    .map((reading) => ({ ...reading, timestamp: Date.parse(reading.recordedAt) }))
    .filter((point) => Number.isFinite(point.timestamp))
    .sort((left, right) => left.timestamp - right.timestamp);
}

/**
 * The newest reading for one device, used to drive the gauge. A wide window
 * comes back bucketed, so this is the newest bucket for that meter.
 */
export function findLatestReading(readings: Reading[], serialNo: string): ReadingPoint | null {
  let latest: ReadingPoint | null = null;

  for (const reading of readings) {
    if (reading.serialNo !== serialNo) continue;
    const timestamp = Date.parse(reading.recordedAt);
    if (!Number.isFinite(timestamp)) continue;
    if (latest === null || timestamp > latest.timestamp) latest = { ...reading, timestamp };
  }

  return latest;
}

/**
 * Walks the plotted points and returns every stretch where the meter went quiet
 * for noticeably longer than its usual spacing, so the chart can shade them red.
 * The usual spacing is read from the data itself, because it differs between a
 * raw window (a point every minute) and a wide one (a point every hour).
 */
export function findReadingGaps(points: ReadingPoint[]): ReadingGap[] {
  if (points.length < 3) return [];

  const spacings: number[] = [];
  for (let index = 1; index < points.length; index += 1) {
    spacings.push(points[index].timestamp - points[index - 1].timestamp);
  }
  spacings.sort((left, right) => left - right);
  const usualSpacing = spacings[Math.floor(spacings.length / 2)];

  const gaps: ReadingGap[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    if (current.timestamp - previous.timestamp <= usualSpacing * GAP_TOLERANCE) continue;

    gaps.push({
      start: previous.timestamp,
      end: current.timestamp,
    });
  }

  return gaps;
}

/**
 * Walks the plotted points and returns every stretch the meter spent in
 * charging mode. The meter uploads a "Charging mode" reading when it enters
 * charging mode and a "Charging mode ended" reading when it leaves, so the
 * window runs from the first timestamp to the second.
 */
export function findChargingWindows(points: ReadingPoint[]): ChargingWindow[] {
  const windows: ChargingWindow[] = [];
  let openStart: number | null = null;

  for (const point of points) {
    const message = point.message?.trim();

    if (message === CHARGING_END_MESSAGE) {
      if (openStart !== null) {
        windows.push({ start: openStart, end: point.timestamp });
        openStart = null;
      }
      continue;
    }

    if (message === CHARGING_START_MESSAGE && openStart === null) {
      openStart = point.timestamp;
    }
  }

  // Still charging at the newest reading: shade up to that reading.
  if (openStart !== null && points.length > 0) {
    windows.push({ start: openStart, end: points[points.length - 1].timestamp });
  }

  return windows;
}

/**
 * True when the newest charging marker is a start, i.e. the meter is charging
 * right now. Mirrors `findChargingWindows` but reports only the open state.
 */
export function isChargingNow(points: ReadingPoint[]): boolean {
  let charging = false;

  for (const point of points) {
    const message = point.message?.trim();
    if (message === CHARGING_END_MESSAGE) charging = false;
    else if (message === CHARGING_START_MESSAGE) charging = true;
  }

  return charging;
}
