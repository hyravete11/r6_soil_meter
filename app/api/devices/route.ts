import { asc, eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/index";
import { deviceFieldsTable, devicesTable, readingsTable } from "@/db/schema";
import { invalidFields, isAuthorized, parseTelemetryPayload, toNumber, toText } from "@/lib/api-utils";

/** Every registered soil meter, with the field details entered on the dashboard. */
export async function GET() {
  const devices = await db
    .select({
      serialNo: devicesTable.serialNo,
      modelNo: devicesTable.modelNo,
      deviceId: devicesTable.deviceId,
      registeredAt: devicesTable.registeredAt,
      fieldName: deviceFieldsTable.fieldName,
      cropType: deviceFieldsTable.cropType,
      latitude: deviceFieldsTable.latitude,
      longitude: deviceFieldsTable.longitude,
    })
    .from(devicesTable)
    .leftJoin(deviceFieldsTable, eq(deviceFieldsTable.serialNo, devicesTable.serialNo))
    .orderBy(asc(devicesTable.serialNo));

  return Response.json({ devices });
}

const FIELD_DETAIL_KEYS = ["fieldName", "cropType", "latitude", "longitude"] as const;

/**
 * Registers a brand new soil meter, or stores the field details of a meter that
 * is already registered.
 *
 * The model number and device ID belong to the hardware, so they are fixed for a
 * serial number and only need to be sent the first time a meter is added:
 *   curl -X POST https://soil-meter.netlify.app/api/devices \
 *     -H "Content-Type: application/json" \
 *     -d '{"serialNo":"R6L-SMS1-0004","modelNo":"R6L-SMS1-V2.0","deviceId":"861234567890126"}'
 *
 * Sending a serial number that already exists keeps the stored model number and
 * device ID and only saves `fieldName`, `cropType`, `latitude` and `longitude`,
 * which is what the dashboard sends:
 *   curl -X POST https://soil-meter.netlify.app/api/devices \
 *     -H "Content-Type: application/json" \
 *     -d '{"serialNo":"R6L-SMS1-0004","fieldName":"Greenhouse","cropType":"Tomato","latitude":17.475774,"longitude":78.427302}'
 */
export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return Response.json({ error: "Invalid API key" }, { status: 401 });
  }

  const payload = await parseTelemetryPayload(request);
  const serialNo = toText(payload.serialNo);

  if (serialNo === null) {
    return Response.json({ error: "Missing or invalid fields: serialNo" }, { status: 400 });
  }

  const wantsFieldDetails = FIELD_DETAIL_KEYS.some((key) => key in payload);
  const fieldDetails = {
    fieldName: toText(payload.fieldName),
    cropType: toText(payload.cropType),
    latitude: toNumber(payload.latitude),
    longitude: toNumber(payload.longitude),
  };

  if (wantsFieldDetails && invalidFields(fieldDetails).length > 0) {
    return Response.json(
      {
        error: `Missing or invalid fields: ${invalidFields(fieldDetails).join(", ")}`,
      },
      { status: 400 },
    );
  }

  const [existing] = await db
    .select()
    .from(devicesTable)
    .where(eq(devicesTable.serialNo, serialNo))
    .limit(1);

  if (existing) {
    if (!wantsFieldDetails) {
      return Response.json({ device: existing }, { status: 200 });
    }

    const [field] = await db
      .insert(deviceFieldsTable)
      .values({
        serialNo,
        deviceId: existing.deviceId,
        fieldName: fieldDetails.fieldName!,
        cropType: fieldDetails.cropType!,
        latitude: fieldDetails.latitude!,
        longitude: fieldDetails.longitude!,
      })
      .onConflictDoUpdate({
        target: deviceFieldsTable.serialNo,
        set: {
          fieldName: fieldDetails.fieldName!,
          cropType: fieldDetails.cropType!,
          latitude: fieldDetails.latitude!,
          longitude: fieldDetails.longitude!,
        },
      })
      .returning();

    return Response.json({ device: existing, field }, { status: 201 });
  }

  const modelNo = toText(payload.modelNo);
  const deviceId = toText(payload.deviceId);

  if (modelNo === null || deviceId === null) {
    return Response.json(
      {
        error: `Serial number "${serialNo}" is not registered yet, so its model number and device ID are required.`,
      },
      { status: 400 },
    );
  }

  const [conflict] = await db
    .select({ serialNo: devicesTable.serialNo })
    .from(devicesTable)
    .where(eq(devicesTable.deviceId, deviceId))
    .limit(1);

  if (conflict) {
    return Response.json(
      { error: "A device with this device ID is already registered" },
      { status: 409 },
    );
  }

  const [inserted] = await db
    .insert(devicesTable)
    .values({ serialNo, modelNo, deviceId })
    .returning();

  if (!wantsFieldDetails) {
    return Response.json({ device: inserted }, { status: 201 });
  }

  const [field] = await db
    .insert(deviceFieldsTable)
    .values({
      serialNo,
      deviceId,
      fieldName: fieldDetails.fieldName!,
      cropType: fieldDetails.cropType!,
      latitude: fieldDetails.latitude!,
      longitude: fieldDetails.longitude!,
    })
    .returning();

  return Response.json({ device: inserted, field }, { status: 201 });
}

/**
 * Updates where a registered meter sits. The serial number identifies the meter,
 * and its model number and device ID are fixed when it is registered, so this
 * only replaces the field details:
 *   curl -X PATCH https://soil-meter.netlify.app/api/devices \
 *     -H "Content-Type: application/json" \
 *     -d '{"serialNo":"R6L-SMS1-0004","fieldName":"North plot","cropType":"Chilli","latitude":17.475774,"longitude":78.427302}'
 */
export async function PATCH(request: NextRequest) {
  if (!isAuthorized(request)) {
    return Response.json({ error: "Invalid API key" }, { status: 401 });
  }

  const payload = await parseTelemetryPayload(request);
  const serialNo = toText(payload.serialNo);

  if (serialNo === null) {
    return Response.json({ error: "Missing or invalid fields: serialNo" }, { status: 400 });
  }

  const fieldDetails = {
    fieldName: toText(payload.fieldName),
    cropType: toText(payload.cropType),
    latitude: toNumber(payload.latitude),
    longitude: toNumber(payload.longitude),
  };

  if (invalidFields(fieldDetails).length > 0) {
    return Response.json(
      { error: `Missing or invalid fields: ${invalidFields(fieldDetails).join(", ")}` },
      { status: 400 },
    );
  }

  const [device] = await db
    .select()
    .from(devicesTable)
    .where(eq(devicesTable.serialNo, serialNo))
    .limit(1);

  if (!device) {
    return Response.json(
      { error: `No device is registered with serial number "${serialNo}"` },
      { status: 404 },
    );
  }

  const [field] = await db
    .insert(deviceFieldsTable)
    .values({
      serialNo,
      deviceId: device.deviceId,
      fieldName: fieldDetails.fieldName!,
      cropType: fieldDetails.cropType!,
      latitude: fieldDetails.latitude!,
      longitude: fieldDetails.longitude!,
    })
    .onConflictDoUpdate({
      target: deviceFieldsTable.serialNo,
      set: {
        fieldName: fieldDetails.fieldName!,
        cropType: fieldDetails.cropType!,
        latitude: fieldDetails.latitude!,
        longitude: fieldDetails.longitude!,
      },
    })
    .returning();

  return Response.json({ device, field });
}

/**
 * Removes a registered meter together with its field details and readings. The
 * serial number can be sent in the body or as a query string:
 *   curl -X DELETE "https://soil-meter.netlify.app/api/devices?serialNo=R6L-SMS1-0004"
 */
export async function DELETE(request: NextRequest) {
  if (!isAuthorized(request)) {
    return Response.json({ error: "Invalid API key" }, { status: 401 });
  }

  const payload = await parseTelemetryPayload(request);
  const serialNo = toText(payload.serialNo);

  if (serialNo === null) {
    return Response.json({ error: "Missing or invalid fields: serialNo" }, { status: 400 });
  }

  const [existing] = await db
    .select({ serialNo: devicesTable.serialNo })
    .from(devicesTable)
    .where(eq(devicesTable.serialNo, serialNo))
    .limit(1);

  if (!existing) {
    return Response.json(
      { error: `No device is registered with serial number "${serialNo}"` },
      { status: 404 },
    );
  }

  // Field details cascade with the device; readings do not, so clear them first.
  await db.delete(readingsTable).where(eq(readingsTable.serialNo, serialNo));
  await db.delete(devicesTable).where(eq(devicesTable.serialNo, serialNo));

  return Response.json({ deleted: serialNo });
}
