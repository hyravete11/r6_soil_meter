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

/**
 * Reads a telemetry payload from any shape a soil meter pushes.
 * Arduino + GSM modules (SIM800/Quectel EC200U AT commands) send
 * `application/x-www-form-urlencoded`; JSON and query-string bodies are accepted too.
 */
export async function parseTelemetryPayload(request: NextRequest) {
  const query = Object.fromEntries(request.nextUrl.searchParams.entries());
  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  const raw = (await request.text().catch(() => "")).trim();

  let body: Record<string, unknown> = {};
  if (raw !== "") {
    const isJson = contentType.includes("json") || raw.startsWith("{");
    if (isJson) {
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        body = Object.fromEntries(new URLSearchParams(raw).entries());
      }
    } else {
      body = Object.fromEntries(new URLSearchParams(raw).entries());
    }
  }

  return { ...query, ...body };
}
