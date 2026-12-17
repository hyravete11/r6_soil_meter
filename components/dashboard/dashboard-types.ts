export type Theme = "light" | "dark" | "system";

/** Which reading the gauge displays. */
export type GaugeMetric = "moisture" | "battery";




/** A row from `GET /api/devices` — the meter plus where it sits. */
export type Device = {
  serialNo: string;
  modelNo: string;
  deviceId: string;
  fieldName: string | null;
  cropType: string | null;
  latitude: number | null;
  longitude: number | null;
  registeredAt: string | null;
};

/** A row from `GET /api/telemetry` — one reading enriched with its device. */
export type Reading = {
  id: number;
  serialNo: string;
  modelNo: string;
  deviceId: string;
  moisture: number;
  battery: number;
  /** Battery voltage in volts. */
  battery_voltage: number;
  message: string | null;
  recordedAt: string;
};

export type ReadingPoint = Reading & { timestamp: number };
