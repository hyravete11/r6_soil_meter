import { and, asc, desc, eq, gte, isNull, lt, sql } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/index";
import { devicesTable, readRequestsTable, readingsTable } from "@/db/schema";
import {
  invalidFields,
  isAuthorized,
  parseTelemetryPayload,
  retentionCutoff,
  toNumber,
  toText,
} from "@/lib/api-utils";
import { isTimeRange, TIME_RANGES, type TimeRange } from "@/components/dashboard/dashboard-utils";

/** Row cap for an unscoped request, and the count when none is asked for. */
const MAX_LIMIT = 400;
const DEFAULT_LIMIT = 20;
/** Cap on the raw rows returned for one narrow chart window. */
const MAX_WINDOW_ROWS = 720;

/**
 * Bucket width per chart window, chosen so every window lands around 100–170
 * points. A width of 0 keeps the raw readings, for the short windows.
 */
const RANGE_BUCKET_SECONDS: Record<TimeRange, number> = {
  "1m": 0,
  "5m": 0,
  "30m": 0,
  "1h": 0,
  "4h": 120,
  "1d": 900,
  "1w": 3600,
};

/**
 * Readings for one chart window. Wide windows are averaged into time buckets so
 * the chart stays around 100–170 points; narrow windows keep the raw rows. Only
 * buckets that hold readings come back, so a quiet stretch shows up as a gap.
 */
async function readWindow(range: TimeRange) {
  const since = new Date(Date.now() - TIME_RANGES[range].ms);
  const bucketSeconds = RANGE_BUCKET_SECONDS[range];

  if (bucketSeconds === 0) {
    return db
      .select({
        id: readingsTable.id,
        serialNo: readingsTable.serialNo,
        modelNo: devicesTable.modelNo,
        deviceId: devicesTable.deviceId,
        moisture: readingsTable.moisture,
        battery: readingsTable.battery,
        battery_voltage: readingsTable.battery_voltage,
        message: readingsTable.message,
        recordedAt: readingsTable.recordedAt,
      })
      .from(readingsTable)
      .innerJoin(devicesTable, eq(readingsTable.serialNo, devicesTable.serialNo))
      .where(gte(readingsTable.recordedAt, since))
      .orderBy(asc(readingsTable.recordedAt))
      .limit(MAX_WINDOW_ROWS);
  }

  // The width is inlined (it comes from our own table) so the expression is
  // byte-for-byte the same in SELECT, GROUP BY and ORDER BY — Postgres matches
  // them textually, and a bound parameter would read as a different expression.
  // The bucket lands on its start as epoch milliseconds, which JSON turns into a
  // plain number; the rows below turn that into an ISO time the chart can parse.
  const widthSeconds = sql.raw(String(bucketSeconds));
  const widthMs = sql.raw(String(bucketSeconds * 1000));
  const bucket =
    sql<number>`floor(extract(epoch from ${readingsTable.recordedAt})::double precision / ${widthSeconds}) * ${widthMs}`;

  const rows = await db
    .select({
      id: sql<number>`min(${readingsTable.id})`.mapWith(Number),
      serialNo: readingsTable.serialNo,
      modelNo: devicesTable.modelNo,
      deviceId: devicesTable.deviceId,
      moisture: sql<number>`avg(${readingsTable.moisture})`.mapWith(Number),
      battery: sql<number>`avg(${readingsTable.battery})`.mapWith(Number),
      battery_voltage: sql<number>`avg(${readingsTable.battery_voltage})`.mapWith(Number),
      message: sql<string | null>`max(${readingsTable.message})`,
      recordedAt: bucket,
    })
    .from(readingsTable)
    .innerJoin(devicesTable, eq(readingsTable.serialNo, devicesTable.serialNo))
    .where(gte(readingsTable.recordedAt, since))
    .groupBy(readingsTable.serialNo, devicesTable.modelNo, devicesTable.deviceId, bucket)
    .orderBy(asc(bucket));

  return rows.map((row) => ({ ...row, recordedAt: new Date(row.recordedAt).toISOString() }));
}

/** Recent readings, enriched with the device they came from. */
export async function GET(request: NextRequest) {
  const range = request.nextUrl.searchParams.get("range");
  if (range && isTimeRange(range)) {
    return Response.json({ readings: await readWindow(range) });
  }

  const requested = Number(request.nextUrl.searchParams.get("limit"));
  const limit =
    Number.isFinite(requested) && requested > 0
      ? Math.min(Math.floor(requested), MAX_LIMIT)
      : DEFAULT_LIMIT;

  const readings = await db
    .select({
      id: readingsTable.id,
      serialNo: readingsTable.serialNo,
      modelNo: devicesTable.modelNo,
      deviceId: devicesTable.deviceId,
      moisture: readingsTable.moisture,
      battery: readingsTable.battery,
      battery_voltage: readingsTable.battery_voltage,
      message: readingsTable.message,
      recordedAt: readingsTable.recordedAt,
    })
    .from(readingsTable)
    .innerJoin(devicesTable, eq(readingsTable.serialNo, devicesTable.serialNo))
    .orderBy(desc(readingsTable.recordedAt))
    .limit(limit);

  return Response.json({ readings });
}

/**
 * Ingests one reading. The device only sends its serial number — the model
 * number and device ID live on the registered device row.
 *
 * Accepts JSON, form-urlencoded, or query-string bodies:
 *   curl -X POST https://soil-meter.netlify.app/api/telemetry \
 *     -H "Content-Type: application/json" \
 *     -d '{"serialNo":"R6L-SMS1-0001","moisture":42.5,"battery":87,"battery_voltage":7.4,"message":"Sensor OK"}'
 *
 *   curl -X POST https://soil-meter.netlify.app/api/telemetry \
 *     -H "Content-Type: application/x-www-form-urlencoded" \
 *     -d "serialNo=R6L-SMS1-0001&moisture=42.5&battery=87&battery_voltage=7.4&message=Sensor+OK"
 */
export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return Response.json({ error: "Invalid API key" }, { status: 401 });
  }

  const payload = await parseTelemetryPayload(request);
  const reading = {
    serialNo: toText(payload.serialNo),
    moisture: toNumber(payload.moisture),
    battery: toNumber(payload.battery),
    battery_voltage: toNumber(payload.battery_voltage),
  };

  if (
    reading.serialNo === null ||
    reading.moisture === null ||
    reading.battery === null ||
    reading.battery_voltage === null
  ) {
    return Response.json(
      { error: `Missing or invalid fields: ${invalidFields(reading).join(", ")}` },
      { status: 400 },
    );
  }

  const [device] = await db
    .select({ serialNo: devicesTable.serialNo })
    .from(devicesTable)
    .where(eq(devicesTable.serialNo, reading.serialNo))
    .limit(1);

  if (!device) {
    return Response.json(
      {
        error: `Unknown serial number "${reading.serialNo}". Register it with POST /api/devices first.`,
      },
      { status: 404 },
    );
  }

  const [inserted] = await db
    .insert(readingsTable)
    .values({
      serialNo: reading.serialNo,
      moisture: reading.moisture,
      battery: reading.battery,
      battery_voltage: reading.battery_voltage,
      message: toText(payload.message),
    })
    .returning();

  // This reading answers any "read now" requests still waiting for this meter.
  await db
    .update(readRequestsTable)
    .set({ fulfilledAt: inserted.recordedAt })
    .where(
      and(
        eq(readRequestsTable.serialNo, reading.serialNo),
        isNull(readRequestsTable.fulfilledAt),
      ),
    );

  // Trim the table to the configured window (READINGS_RETENTION_DAYS, default 7).
  // The reading is already stored, so a cleanup failure is logged and swallowed
  // rather than failing the ingest and making the meter resend the reading.
  try {
    await db.delete(readingsTable).where(lt(readingsTable.recordedAt, retentionCutoff()));
  } catch (error) {
    console.error("Failed to delete expired readings:", error);
  }

  return Response.json({ reading: inserted }, { status: 201 });
}
