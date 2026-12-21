import {
  doublePrecision,
  index,
  integer,
  pgTable,
  real,
  text,
  timestamp,
  varchar,
} from "drizzle-orm/pg-core";

/**
 * Soil meter hardware known to the system.
 * Rows are entered manually (admin), because the device itself only ever
 * reports its serial number.
 */
export const devicesTable = pgTable("devices", {
  serialNo: varchar({ length: 100 }).primaryKey(), //Serial number of the device "R6L-SMS1-0001"
  modelNo: varchar({ length: 100 }).notNull(), // Model number of the device "R6L-SMS1-V1.0" it is version 1.0
  deviceId: varchar({ length: 15 }).notNull().unique(), // Device ID of the device "IMEI number"
  registeredAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
});

/** One reading pushed by a registered soil meter. */
export const readingsTable = pgTable("readings", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  serialNo: varchar({ length: 100 })
    .notNull()
    .references(() => devicesTable.serialNo),
  /** Soil moisture in percent (0-100). */
  moisture: real().notNull(),
  /** Battery level in percent (0-100). */
  battery: real().notNull(),
  /** Battery voltage in volts. */
  battery_voltage: real().notNull(),
  message: text(),
  recordedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  // Supports both the chart windows (recordedAt >= since) and the retention
  // cleanup that deletes rows older than the configured window.
  index("readings_recorded_at_idx").on(table.recordedAt),
]);

/**
 * A dashboard "read now" request. The meter is never reachable directly, so
 * asking it to take a reading means queueing the request here: the meter picks
 * it up on its next poll, reads the sensor straight away and pushes the reading
 * that fulfils the request.
 */
export const readRequestsTable = pgTable("read_requests", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  serialNo: varchar({ length: 100 })
    .notNull()
    .references(() => devicesTable.serialNo, { onDelete: "cascade" }),
  requestedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  /** Set once a reading from this meter answers the request. */
  fulfilledAt: timestamp({ withTimezone: true }),
});

/**
 * Where a registered meter sits and what it grows, entered on the dashboard.
 * Keyed by serial number, so a device is looked up by the number it reports and
 * the coordinates are ready for the Google Maps embed.
 */
export const deviceFieldsTable = pgTable("device_fields", {
  serialNo: varchar({ length: 100 })
    .primaryKey()
    .references(() => devicesTable.serialNo, { onDelete: "cascade" }),
  /** IMEI, mirrored from the device row for a single-row lookup. */
  deviceId: varchar({ length: 15 }).notNull(),
  fieldName: varchar({ length: 120 }).notNull(), // e.g. "Greenhouse"
  cropType: varchar({ length: 80 }).notNull(), // e.g. "Tomato"
  latitude: doublePrecision().notNull(),
  longitude: doublePrecision().notNull(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
});
