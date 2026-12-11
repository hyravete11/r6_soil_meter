import { asc, eq, or } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/index";
import { devicesTable } from "@/db/schema";
import { invalidFields, isAuthorized, parseTelemetryPayload, toText } from "@/lib/api-utils";

/** Lists every registered soil meter. */
export async function GET() {
  const devices = await db.select().from(devicesTable).orderBy(asc(devicesTable.serialNo));

  return Response.json({ devices });
}

/**
 * Registers a soil meter. A device is identified by its serial number, so the
 * model number and device ID are entered here (by an admin) instead of being
 * repeated in every reading the hardware sends.
 *
 * Accepts JSON, form-urlencoded, or query-string bodies:
 *   curl -X POST https://soil-meter.netlify.app/api/devices \
 *     -H "Content-Type: application/json" \
 *     -d '{"serialNo":"R6L-SMS1-0004","modelNo":"R6L-SMS1-V2.0","deviceId":"861234567890126"}'
 */
export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return Response.json({ error: "Invalid API key" }, { status: 401 });
  }

  const payload = await parseTelemetryPayload(request);
  const device = {
    serialNo: toText(payload.serialNo),
    modelNo: toText(payload.modelNo),
    deviceId: toText(payload.deviceId),
  };

  if (device.serialNo === null || device.modelNo === null || device.deviceId === null) {
    return Response.json(
      { error: `Missing or invalid fields: ${invalidFields(device).join(", ")}` },
      { status: 400 },
    );
  }

  const [conflict] = await db
    .select({ serialNo: devicesTable.serialNo, deviceId: devicesTable.deviceId })
    .from(devicesTable)
    .where(or(eq(devicesTable.serialNo, device.serialNo), eq(devicesTable.deviceId, device.deviceId)))
    .limit(1);

  if (conflict) {
    const field = conflict.serialNo === device.serialNo ? "serial number" : "device ID";
    return Response.json({ error: `A device with this ${field} is already registered` }, { status: 409 });
  }

  const [inserted] = await db
    .insert(devicesTable)
    .values({
      serialNo: device.serialNo,
      modelNo: device.modelNo,
      deviceId: device.deviceId,
    })
    .returning();

  return Response.json({ device: inserted }, { status: 201 });
}
