import { Suspense } from "react";
import { asc, count, desc, eq, max } from "drizzle-orm";
import { devicesTable, readingsTable } from "@/db/schema";
import { db } from "@/index";
import { RefreshButton } from "@/components/refresh-button";
import { cn } from "@/lib/utils";

const RECENT_LIMIT = 10;

const timestampFormat = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "short",
  timeStyle: "medium",
});

function formatTimestamp(value: Date) {
  return timestampFormat.format(value);
}

function clampPercent(value: number) {
  return `${Math.min(Math.max(value, 0), 100)}%`;
}

function moistureLevel(moisture: number) {
  if (moisture < 30) {
    return {
      label: "Dry",
      badge: "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
      bar: "bg-amber-500",
    };
  }
  if (moisture > 70) {
    return {
      label: "Wet",
      badge: "border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-400",
      bar: "bg-sky-500",
    };
  }
  return {
    label: "Optimal",
    badge: "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    bar: "bg-emerald-500",
  };
}

export default function Page() {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-6 py-10">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Soil Meter</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Live soil moisture readings reported by your IoT sensors.
          </p>
        </div>
        <RefreshButton />
      </header>

      <Suspense fallback={<DashboardSkeleton />}>
        <Dashboard />
      </Suspense>
    </div>
  );
}

async function Dashboard() {
  const [devices, readings] = await Promise.all([
    db
      .select({
        serialNo: devicesTable.serialNo,
        modelNo: devicesTable.modelNo,
        deviceId: devicesTable.deviceId,
        readings: count(readingsTable.id),
        lastReadingAt: max(readingsTable.recordedAt),
      })
      .from(devicesTable)
      .leftJoin(readingsTable, eq(readingsTable.serialNo, devicesTable.serialNo))
      .groupBy(devicesTable.serialNo, devicesTable.modelNo, devicesTable.deviceId)
      .orderBy(asc(devicesTable.serialNo)),
    db
      .select({
        id: readingsTable.id,
        serialNo: readingsTable.serialNo,
        modelNo: devicesTable.modelNo,
        deviceId: devicesTable.deviceId,
        moisture: readingsTable.moisture,
        battery: readingsTable.battery,
        message: readingsTable.message,
        recordedAt: readingsTable.recordedAt,
      })
      .from(readingsTable)
      .innerJoin(devicesTable, eq(readingsTable.serialNo, devicesTable.serialNo))
      .orderBy(desc(readingsTable.recordedAt))
      .limit(RECENT_LIMIT),
  ]);

  if (devices.length === 0) {
    return (
      <div className="rounded-xl border border-dashed p-12 text-center">
        <p className="font-medium">No devices registered</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Register the meter with{" "}
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
            POST /api/devices
          </code>{" "}
          — the device only needs to send its serial number afterwards.
        </p>
      </div>
    );
  }

  const latest = readings[0];
  const level = latest ? moistureLevel(latest.moisture) : null;

  return (
    <div className="flex flex-col gap-6">
      {latest && level ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <section className="rounded-xl border bg-card p-6 text-card-foreground">
            <div className="flex items-center justify-between gap-4">
              <h2 className="text-sm font-medium text-muted-foreground">Soil moisture</h2>
              <span className={cn("rounded-full border px-2 py-0.5 text-xs font-medium", level.badge)}>
                {level.label}
              </span>
            </div>
            <p className="mt-4 text-5xl font-semibold tabular-nums">
              {latest.moisture.toFixed(1)}
              <span className="text-2xl text-muted-foreground">%</span>
            </p>
            <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className={cn("h-full rounded-full", level.bar)}
                style={{ width: clampPercent(latest.moisture) }}
              />
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              SN {latest.serialNo} · {latest.modelNo} · {latest.deviceId}
              <span className="block">Last reading {formatTimestamp(latest.recordedAt)}</span>
            </p>
          </section>

          <section className="rounded-xl border bg-card p-6 text-card-foreground">
            <div className="flex items-center justify-between gap-4">
              <h2 className="text-sm font-medium text-muted-foreground">Battery</h2>
              {latest.battery < 20 ? (
                <span className="rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
                  Low
                </span>
              ) : null}
            </div>
            <p className="mt-4 text-5xl font-semibold tabular-nums">
              {latest.battery.toFixed(0)}
              <span className="text-2xl text-muted-foreground">%</span>
            </p>
            <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className={cn(
                  "h-full rounded-full",
                  latest.battery < 20 ? "bg-destructive" : "bg-emerald-500",
                )}
                style={{ width: clampPercent(latest.battery) }}
              />
            </div>
          </section>
        </div>
      ) : (
        <div className="rounded-xl border border-dashed p-12 text-center">
          <p className="font-medium">No readings yet</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {devices.length} device{devices.length === 1 ? "" : "s"} registered — the dashboard
            fills in as soon as one posts to{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
              POST /api/telemetry
            </code>
            .
          </p>
        </div>
      )}

      <section className="rounded-xl border bg-card p-6 text-card-foreground">
        <h2 className="font-medium">
          Devices <span className="text-muted-foreground">({devices.length})</span>
        </h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="py-2 pr-4 font-medium">Serial no</th>
                <th className="py-2 pr-4 font-medium">Model no</th>
                <th className="py-2 pr-4 font-medium">Device ID</th>
                <th className="py-2 pr-4 font-medium">Readings</th>
                <th className="py-2 font-medium">Last seen</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => (
                <tr key={device.serialNo} className="border-b last:border-0">
                  <td className="py-2.5 pr-4 font-medium">{device.serialNo}</td>
                  <td className="py-2.5 pr-4">{device.modelNo}</td>
                  <td className="py-2.5 pr-4">{device.deviceId}</td>
                  <td className="py-2.5 pr-4 tabular-nums">{device.readings}</td>
                  <td className="py-2.5 whitespace-nowrap text-muted-foreground">
                    {device.lastReadingAt ? formatTimestamp(device.lastReadingAt) : "Never"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {readings.length > 0 ? (
        <section className="rounded-xl border bg-card p-6 text-card-foreground">
          <h2 className="font-medium">Recent readings</h2>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">Time</th>
                  <th className="py-2 pr-4 font-medium">Serial no</th>
                  <th className="py-2 pr-4 font-medium">Model / Device</th>
                  <th className="py-2 pr-4 font-medium">Moisture</th>
                  <th className="py-2 pr-4 font-medium">Battery</th>
                  <th className="py-2 font-medium">Message</th>
                </tr>
              </thead>
              <tbody>
                {readings.map((reading) => (
                  <tr key={reading.id} className="border-b last:border-0">
                    <td className="py-2.5 pr-4 whitespace-nowrap text-muted-foreground">
                      {formatTimestamp(reading.recordedAt)}
                    </td>
                    <td className="py-2.5 pr-4 font-medium">{reading.serialNo}</td>
                    <td className="py-2.5 pr-4">
                      {reading.modelNo}
                      <span className="block text-xs text-muted-foreground">{reading.deviceId}</span>
                    </td>
                    <td className="py-2.5 pr-4 tabular-nums">{reading.moisture.toFixed(1)}%</td>
                    <td className="py-2.5 pr-4 tabular-nums">{reading.battery.toFixed(0)}%</td>
                    <td className="py-2.5 text-muted-foreground">{reading.message ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="grid animate-pulse gap-4 sm:grid-cols-2">
      <div className="h-48 rounded-xl border bg-muted/40" />
      <div className="h-48 rounded-xl border bg-muted/40" />
    </div>
  );
}
