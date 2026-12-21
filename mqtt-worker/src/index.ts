/**
 * mqtt-worker entry point.
 *
 * Purpose:
 *   A standalone Node.js process, kept fully independent from the Next.js app,
 *   that connects to the Mosquitto broker, subscribes to device topics and
 *   stores soil readings in the existing Neon PostgreSQL database.
 *
 * Scope:
 *   - Reads the broker URL and DATABASE_URL from a local `.env` file.
 *   - Stores messages received on `soilmeter/+/data` into the existing
 *     `readings` table using parameterized SQL (no schema changes).
 *   - Ignores `soilmeter/+/status` for storage; it is only logged.
 *   - Exposes a `publishCommand()` helper for `READ_NOW` commands (not wired to
 *     pending requests yet - it is only triggered manually in this phase).
 *   - Never creates tables, never changes the schema and never logs credentials.
 */

// Loads variables from a local `.env` file (see .env.example), if present.
import "dotenv/config";
import { neon } from "@neondatabase/serverless";
import { connect, type MqttClient } from "mqtt";

/** Broker URL, with a local development fallback. */
const MQTT_URL = process.env.MQTT_URL ?? "mqtt://127.0.0.1:1883";

/** Fixed client ID so the broker can identify this worker. */
const CLIENT_ID = "soil-meter-worker";

/** Topics the worker listens to (the "+" wildcard is the device serial number). */
const TOPICS = ["soilmeter/+/data", "soilmeter/+/status"] as const;

/** Prefixed logger for easy grepping in journalctl / process managers. */
const log = (message: string): void => console.log(`[mqtt-worker] ${message}`);

/** The connected MQTT client, set by `startWorker` and used by `publishCommand`. */
let mqttClient: MqttClient | null = null;

// --- Database (Neon HTTP driver) ---------------------------------------------
// The Neon HTTP driver is stateless (one fetch per query), so there is no pool
// to close on shutdown. When no URL is configured `sql` stays null: the worker
// still runs, it just logs readings instead of storing them.
const DATABASE_URL = process.env.DATABASE_URL;
const sql = DATABASE_URL ? neon(DATABASE_URL) : null;

/** A validated reading ready to be stored. */
type Reading = {
  serialNo: string;
  moisture: number;
  battery: number;
  battery_voltage: number;
  message: string | null;
};

/** How long readings are kept when READINGS_RETENTION_DAYS is not configured. */
const DEFAULT_RETENTION_DAYS = 7;

/**
 * The timestamp before which readings are expired. Storing a reading triggers a
 * cleanup that deletes anything older than this, so the retention window is
 * read from READINGS_RETENTION_DAYS (in days) and falls back to one week when
 * the variable is unset or not a positive number.
 */
function retentionCutoff(now = Date.now()): Date {
  const configured = Number(process.env.READINGS_RETENTION_DAYS);
  const days = Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_RETENTION_DAYS;
  return new Date(now - days * 24 * 60 * 60 * 1000);
}

/** Result of validating an incoming payload. */
type ParseResult =
  | { ok: true; reading: Reading }
  | { ok: false; error: string };

/** Reads a finite number out of an untrusted payload (numbers or numeric strings). */
function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** Reads a non-empty string out of an untrusted payload. */
function toText(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

/**
 * Validates a parsed JSON payload. Every required numeric value must be present
 * and finite, and moisture/battery must fall within 0-100.
 */
function parseReading(raw: unknown): ParseResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: "payload is not a JSON object" };
  }

  const body = raw as Record<string, unknown>;
  const serialNo = toText(body.serialNo);
  const moisture = toNumber(body.moisture);
  const battery = toNumber(body.battery);
  const batteryVoltage = toNumber(body.battery_voltage);

  if (serialNo === null) return { ok: false, error: "missing or invalid serialNo" };
  if (moisture === null) return { ok: false, error: "missing or invalid moisture" };
  if (battery === null) return { ok: false, error: "missing or invalid battery" };
  if (batteryVoltage === null) return { ok: false, error: "missing or invalid battery_voltage" };

  if (moisture < 0 || moisture > 100) {
    return { ok: false, error: `moisture out of range (0-100): ${moisture}` };
  }
  if (battery < 0 || battery > 100) {
    return { ok: false, error: `battery out of range (0-100): ${battery}` };
  }

  return {
    ok: true,
    reading: {
      serialNo,
      moisture,
      battery,
      battery_voltage: batteryVoltage,
      message: toText(body.message),
    },
  };
}

/** Extracts the serial number from a `soilmeter/<serial>/data` topic. */
function serialFromTopic(topic: string): string | null {
  const parts = topic.split("/");
  if (parts.length === 3 && parts[0] === "soilmeter" && parts[2] === "data" && parts[1] !== "") {
    return parts[1];
  }
  return null;
}

/**
 * Validates and stores one `/data` message. Always resolves: JSON, validation,
 * "unknown device" and database errors are logged, never thrown.
 */
async function handleData(topic: string, raw: string): Promise<void> {
  const topicSerial = serialFromTopic(topic);
  if (topicSerial === null) {
    log(`ignoring "${topic}": not a soilmeter/<serial>/data topic.`);
    return;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    log(`invalid payload on "${topic}": not valid JSON.`);
    return;
  }

  const result = parseReading(parsedJson);
  if (!result.ok) {
    log(`validation error on "${topic}": ${result.error}.`);
    return;
  }

  const reading = result.reading;

  // The topic carries the serial number too, so both must agree.
  if (reading.serialNo !== topicSerial) {
    log(
      `serial mismatch on "${topic}": topic says "${topicSerial}", payload says "${reading.serialNo}".`,
    );
    return;
  }

  if (sql === null) {
    log(`DATABASE_URL is not set - reading for "${reading.serialNo}" was not stored.`);
    return;
  }

  try {
    const device = await sql`
      select "serialNo" from "devices" where "serialNo" = ${reading.serialNo} limit 1
    `;

    if (device.length === 0) {
      log(`unknown device "${reading.serialNo}" - not registered, reading was not stored.`);
      return;
    }

    // `recordedAt` is omitted so the database's default timestamp is used.
    await sql`
      insert into "readings" ("serialNo", "moisture", "battery", "battery_voltage", "message")
      values (
        ${reading.serialNo},
        ${reading.moisture},
        ${reading.battery},
        ${reading.battery_voltage},
        ${reading.message}
      )
    `;

    log(
      `stored reading for "${reading.serialNo}": ` +
        `moisture=${reading.moisture}, battery=${reading.battery}, ` +
        `battery_voltage=${reading.battery_voltage}.`,
    );

    // Trim the table to the configured window (READINGS_RETENTION_DAYS, default 7).
    // The reading is already stored, so a cleanup failure is only logged.
    try {
      await sql`
        delete from "readings" where "recordedAt" < ${retentionCutoff()}
      `;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log(`cleanup error while deleting expired readings: ${reason}`);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log(`database error while storing a reading for "${reading.serialNo}": ${reason}`);
  }
}

/**
 * Publishes a `READ_NOW` command to `soilmeter/<serialNo>/command`.
 *
 * QoS 1 / retain false: a command is a one-shot event, not retained state.
 * Arguments are validated first and errors are logged and swallowed, so a bad
 * publish never crashes the worker. Not wired to pending requests yet.
 */
export async function publishCommand(serialNo: string, requestId: number): Promise<void> {
  if (typeof serialNo !== "string" || serialNo.trim() === "") {
    log("cannot publish command: invalid serial number.");
    return;
  }

  if (!Number.isInteger(requestId) || requestId <= 0) {
    log(`cannot publish command for "${serialNo}": invalid request ID (${requestId}).`);
    return;
  }

  if (mqttClient === null || !mqttClient.connected) {
    log(`cannot publish command for "${serialNo}": MQTT client is not connected.`);
    return;
  }

  const topic = `soilmeter/${serialNo.trim()}/command`;
  const payload = JSON.stringify({ command: "READ_NOW", requestId });

  try {
    await mqttClient.publishAsync(topic, payload, { qos: 1, retain: false });
    log(`published READ_NOW to "${topic}" (requestId=${requestId}).`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log(`failed to publish READ_NOW to "${topic}" (requestId=${requestId}): ${reason}`);
  }
}

/**
 * Connects to the broker and wires up all event logging.
 * Returns the client so the shutdown handlers can end it cleanly.
 */
function startWorker(): MqttClient {
  log(`connecting to broker at ${MQTT_URL} ...`);

  const client = connect(MQTT_URL, { clientId: CLIENT_ID });
  mqttClient = client;

  client.on("connect", () => {
    log(`successfully connected (client ID: ${CLIENT_ID})`);

    for (const topic of TOPICS) {
      client.subscribe(topic, (error, granted) => {
        if (error) {
          log(`failed to subscribe to ${topic}: ${error.message}`);
          return;
        }
        const accepted = granted?.map((grant) => grant.topic).join(", ") || topic;
        log(`subscribed to ${accepted}`);
      });
    }
  });

  client.on("message", (topic, payload) => {
    const text = payload.toString();
    log(`message received on "${topic}": ${text}`);

    // Only `/data` messages are candidates for storage; `/status` is logged only.
    if (topic.endsWith("/data")) {
      void handleData(topic, text);
    }
  });

  client.on("error", (error) => {
    log(`connection error: ${error.message}`);
  });

  client.on("reconnect", () => {
    log("reconnecting to broker ...");
  });

  client.on("disconnect", () => {
    log("disconnected from broker.");
  });

  client.on("close", () => {
    log("connection closed.");
  });

  return client;
}

/** Ends the MQTT client cleanly, then exits the process. */
function shutdown(client: MqttClient, signal: string): void {
  log(`received ${signal}, shutting down ...`);
  client.end(false, {}, () => {
    log("MQTT client ended. Goodbye.");
    process.exit(0);
  });
}

/**
 * Boots the worker and registers graceful-shutdown handlers.
 */
function main(): void {
  if (sql === null) {
    log("DATABASE_URL is not set - readings will be logged but not stored.");
  }

  const client = startWorker();

  process.on("SIGINT", () => shutdown(client, "SIGINT"));
  process.on("SIGTERM", () => shutdown(client, "SIGTERM"));
}

main();
