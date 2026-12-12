import { asc, eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/index";
import { deviceFieldsTable, devicesTable, readingsTable } from "@/db/schema";
import { parseTelemetryPayload, toText } from "@/lib/api-utils";

/**
 * Admin CRUD for the `devices` table. The panel at /admin has no login, so these
 * handlers are deliberately open and only meant for trusted/self-hosted use.
 */

/** Every registered meter, newest serial numbers last. */
export async function GET() {
  const devices = await db.select().from(devicesTable).orderBy(asc(devicesTable.serialNo));

  return Response.json({ devices });
}

/** Registers a new meter with its hardware details. */
export async function POST(request: NextRequest) {
  const payload = await parseTelemetryPayload(request);
  const serialNo = toText(payload.serialNo);
  const modelNo = toText(payload.modelNo);
  const deviceId = toText(payload.deviceId);

  if (serialNo === null || modelNo === null || deviceId === null) {
    return Response.json(
      { error: "Serial number, model number and device ID are all required." },
      { status: 400 },
    );
  }

  const [existing] = await db
    .select({ serialNo: devicesTable.serialNo })
    .from(devicesTable)
    .where(eq(devicesTable.serialNo, serialNo))
    .limit(1);

  if (existing) {
    return Response.json(
      { error: `Serial number "${serialNo}" is already registered.` },
      { status: 409 },
    );
  }

  const [conflict] = await db
    .select({ serialNo: devicesTable.serialNo })
    .from(devicesTable)
    .where(eq(devicesTable.deviceId, deviceId))
    .limit(1);

  if (conflict) {
    return Response.json(
      { error: `Device ID "${deviceId}" is already used by ${conflict.serialNo}.` },
      { status: 409 },
    );
  }

  const [device] = await db.insert(devicesTable).values({ serialNo, modelNo, deviceId }).returning();

  return Response.json({ device }, { status: 201 });
}

/** Updates the model number and device ID of a meter. The serial number is its key. */
export async function PATCH(request: NextRequest) {
  const payload = await parseTelemetryPayload(request);
  const serialNo = toText(payload.serialNo);
  const modelNo = toText(payload.modelNo);
  const deviceId = toText(payload.deviceId);

  if (serialNo === null) {
    return Response.json({ error: "Serial number is required." }, { status: 400 });
  }

  if (modelNo === null || deviceId === null) {
    return Response.json(
      { error: "Model number and device ID are both required." },
      { status: 400 },
    );
  }

  const [device] = await db
    .select({ serialNo: devicesTable.serialNo })
    .from(devicesTable)
    .where(eq(devicesTable.serialNo, serialNo))
    .limit(1);

  if (!device) {
    return Response.json(
      { error: `No device is registered with serial number "${serialNo}".` },
      { status: 404 },
    );
  }

  const [conflict] = await db
    .select({ serialNo: devicesTable.serialNo })
    .from(devicesTable)
    .where(eq(devicesTable.deviceId, deviceId))
    .limit(1);

  if (conflict && conflict.serialNo !== serialNo) {
    return Response.json(
      { error: `Device ID "${deviceId}" is already used by ${conflict.serialNo}.` },
      { status: 409 },
    );
  }

  const [updated] = await db
    .update(devicesTable)
    .set({ modelNo, deviceId })
    .where(eq(devicesTable.serialNo, serialNo))
    .returning();

  // The field row mirrors the IMEI, so keep that copy in step with the device.
  await db.update(deviceFieldsTable).set({ deviceId }).where(eq(deviceFieldsTable.serialNo, serialNo));

  return Response.json({ device: updated });
}

/** Removes a meter together with its field details and readings. */
export async function DELETE(request: NextRequest) {
  const payload = await parseTelemetryPayload(request);
  const serialNo = toText(payload.serialNo);

  if (serialNo === null) {
    return Response.json({ error: "Serial number is required." }, { status: 400 });
  }

  const [existing] = await db
    .select({ serialNo: devicesTable.serialNo })
    .from(devicesTable)
    .where(eq(devicesTable.serialNo, serialNo))
    .limit(1);

  if (!existing) {
    return Response.json(
      { error: `No device is registered with serial number "${serialNo}".` },
      { status: 404 },
    );
  }

  // Field details cascade with the device; readings do not, so clear them first.
  await db.delete(readingsTable).where(eq(readingsTable.serialNo, serialNo));
  await db.delete(devicesTable).where(eq(devicesTable.serialNo, serialNo));

  return Response.json({ deleted: serialNo });
}
