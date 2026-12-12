import { and, asc, eq, isNull } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/index";
import { devicesTable, readRequestsTable } from "@/db/schema";
import { isAuthorized, parseTelemetryPayload, toText } from "@/lib/api-utils";

/**
 * Asks a meter to take a reading right away. The meter is never reachable
 * directly, so the dashboard only queues the request here; the meter collects it
 * on its next poll and pushes the reading that fulfils it.
 *
 *   curl -X POST https://soil-meter.netlify.app/api/telemetry/request \
 *     -H "Content-Type: application/json" \
 *     -d '{"serialNo":"R6L-SMS1-0001"}'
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

  const [device] = await db
    .select({ serialNo: devicesTable.serialNo })
    .from(devicesTable)
    .where(eq(devicesTable.serialNo, serialNo))
    .limit(1);

  if (!device) {
    return Response.json(
      { error: `No device is registered with serial number "${serialNo}"` },
      { status: 404 },
    );
  }

  const [queued] = await db.insert(readRequestsTable).values({ serialNo }).returning();

  return Response.json({ request: queued }, { status: 201 });
}

/**
 * The poll target for the meter itself. It answers with the oldest request that
 * no reading has fulfilled yet, or `null` when there is nothing to do, so the
 * firmware only has to read its sensor when a request comes back:
 *
 *   curl "https://soil-meter.netlify.app/api/telemetry/request?serialNo=R6L-SMS1-0001" \
 *     -H "x-api-key: $TELEMETRY_API_KEY"
 */
export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return Response.json({ error: "Invalid API key" }, { status: 401 });
  }

  const serialNo = toText(request.nextUrl.searchParams.get("serialNo"));
  if (serialNo === null) {
    return Response.json({ request: null });
  }

  const [pending] = await db
    .select()
    .from(readRequestsTable)
    .where(and(eq(readRequestsTable.serialNo, serialNo), isNull(readRequestsTable.fulfilledAt)))
    .orderBy(asc(readRequestsTable.requestedAt))
    .limit(1);

  return Response.json({ request: pending ?? null });
}
