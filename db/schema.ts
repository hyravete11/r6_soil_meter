import { integer, pgTable, real, text, timestamp, varchar } from "drizzle-orm/pg-core";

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
  message: text(),
  recordedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
});
