import type { NextRequest } from "next/server";

/** Reads a non-empty string out of an untrusted JSON payload. */
export function toText(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  }
  if (typeof value === "number") return String(value);
  return null;
}

/** Reads a finite number out of an untrusted JSON payload (numbers or numeric strings). */
export function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** Authentication is optional: the key is only enforced when TELEMETRY_API_KEY is set. */
export function isAuthorized(request: NextRequest) {
  const apiKey = process.env.TELEMETRY_API_KEY;
  return !apiKey || request.headers.get("x-api-key") === apiKey;
}

/** Collects the field names whose parsed value is null, for a helpful 400 message. */
export function invalidFields(parsed: Record<string, string | number | null>) {
  return Object.entries(parsed)
    .filter(([, value]) => value === null)
    .map(([field]) => field);
}
