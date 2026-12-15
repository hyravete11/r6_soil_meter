import { and, desc, eq, isNull } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/index";
import { devicesTable, readRequestsTable, readingsTable } from "@/db/schema";
import { invalidFields, isAuthorized, parseTelemetryPayload, toNumber, toText } from "@/lib/api-utils";

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 20;

/** Recent readings, enriched with the device they came from. */
export async function GET(request: NextRequest) {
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

  return Response.json({ reading: inserted }, { status: 201 });
}
