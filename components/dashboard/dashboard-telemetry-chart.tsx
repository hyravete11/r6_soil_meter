"use client";

import { useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { FiInfo, FiRadio, FiRefreshCw } from "react-icons/fi";
import type { Device, ReadingPoint } from "./dashboard-types";
import {
  findChargingWindows,
  findReadingGaps,
  formatAxisTime,
  formatTimestamp,
  isTimeRange,
  TIME_RANGES,
  TIME_RANGE_VALUES,
  type TimeRange,
} from "./dashboard-utils";

type DashboardTelemetryChartProps = {
  apiError: string;
  device: Device | null;
  deviceCount: number;
  loading: boolean;
  points: ReadingPoint[];
  totalReadings: number;
  timezone: string;
  timeRange: TimeRange;
  minimum: number | null;
  maximum: number | null;
  latestReading: ReadingPoint | null;
  readNowPending: boolean;
  readNowMessage: string;
  onRequestReading: () => void;
  onRefresh: () => void;
  onTimeRangeChange: (value: TimeRange) => void;
};

export function DashboardTelemetryChart({
  apiError,
  device,
  deviceCount,
  loading,
  points,
  totalReadings,
  timezone,
  timeRange,
  minimum,
  maximum,
  latestReading,
  readNowPending,
  readNowMessage,
  onRequestReading,
  onRefresh,
  onTimeRangeChange,
}: DashboardTelemetryChartProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  /** Stretches where the meter skipped uploads, shaded red on the chart. */
  const gaps = useMemo(() => findReadingGaps(points), [points]);
  /** Stretches where the meter was charging, shaded blue on the chart. */
  const chargingWindows = useMemo(() => findChargingWindows(points), [points]);
  // A charging stretch also looks like a gap, so drop the overlapping gaps.
  const silentGaps = useMemo(
    () =>
      gaps.filter(
        (gap) =>
          !chargingWindows.some(
            (window) => gap.start < window.end && gap.end > window.start,
          ),
      ),
    [gaps, chargingWindows],
  );
  const range = TIME_RANGES[timeRange];

  return (
    <section
      className="dashboard-card chart-card"
      role="region"
      aria-label="Soil moisture reading history"
    >
      <div className="card-heading">
        <div>
          <p className="eyebrow">Soil moisture</p>
          <h2>{device?.fieldName || "Not specified"}</h2>
          <p className="muted-copy">
            {timezone} · Last {range.label.toLowerCase()}
          </p>
        </div>
        <div className="chart-heading-actions">
          <select
            className="chart-range-select"
            value={timeRange}
            onChange={(event) => {
              if (isTimeRange(event.target.value)) onTimeRangeChange(event.target.value);
            }}
            aria-label="Chart time scale"
            title="Chart time scale"
          >
            {TIME_RANGE_VALUES.map((value) => (
              <option key={value} value={value}>
                {TIME_RANGES[value].label}
              </option>
            ))}
          </select>
          {/* <button
            type="button"
            className="secondary-button chart-read-button"
            onClick={onRequestReading}
            disabled={!device || readNowPending}
            aria-label={readNowPending ? "Waiting for a reading from the device" : "Ask the device to read now"}
          >
            <span className="chart-action-icon" aria-hidden="true">
              <FiRadio />
            </span>
            <span className="chart-read-label">{readNowPending ? "Waiting…" : "Read now"}</span>
          </button> */}
          <button
            type="button"
            className={
              detailsOpen ? "chart-info-button is-active" : "chart-info-button"
            }
            onClick={() => setDetailsOpen((open) => !open)}
            disabled={!device}
            aria-expanded={detailsOpen}
            aria-controls="chart-device-details"
            aria-label={detailsOpen ? "Hide device details" : "Show device details"}
            title={detailsOpen ? "Hide device details" : "Show device details"}
          >
            <span className="chart-action-icon" aria-hidden="true">
              <FiInfo />
            </span>
            <span className="chart-info-label">Info</span>
          </button>
          <button
            type="button"
            className="secondary-button chart-refresh-button"
            onClick={onRefresh}
            disabled={loading}
            aria-label={loading ? "Loading latest readings" : "Refresh readings"}
          >
            <span className="chart-action-icon" aria-hidden="true">
              <FiRefreshCw />
            </span>
            <span className="chart-refresh-label">{loading ? "Loading…" : "Refresh"}</span>
          </button>
        </div>
      </div>

      {device && detailsOpen && (
        <dl className="chart-device-details" id="chart-device-details">
          <div>
            <dt>Field</dt>
            <dd title={device.fieldName || undefined}>{device.fieldName || "Not specified"}</dd>
          </div>
          <div>
            <dt>Serial no</dt>
            <dd title={device.serialNo}>{device.serialNo}</dd>
          </div>
          <div>
            <dt>Device ID</dt>
            <dd title={device.deviceId}>{device.deviceId}</dd>
          </div>
          <div>
            <dt>Model no</dt>
            <dd title={device.modelNo}>{device.modelNo}</dd>
          </div>
        </dl>
      )}

      {apiError && (
        <p className="inline-error" role="alert">
          {apiError}
        </p>
      )}

      {readNowMessage && (
        <p className="read-now-status" role="status">
          {readNowMessage}
        </p>
      )}

      {loading ? (
        <div className="chart-state" role="status">
          Loading readings…
        </div>
      ) : deviceCount === 0 ? (
        <div className="chart-state">
          <strong>No devices added yet</strong>
          <span>Add a device below to see readings here.</span>
        </div>
      ) : points.length === 0 ? (
        <div className="chart-state">
          <strong>No readings in this period</strong>
          <span>Click Refresh after the next device upload.</span>
        </div>
      ) : (
        <div className="chart-frame">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points} margin={{ top: 16, right: 16, bottom: 8, left: -12 }}>
              <defs>
                <linearGradient id="moisture-area-gradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--chart-moisture)" stopOpacity={0.34} />
                  <stop offset="95%" stopColor="var(--chart-moisture)" stopOpacity={0.02} />
                </linearGradient>
                <linearGradient id="battery-area-gradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--chart-battery)" stopOpacity={0.26} />
                  <stop offset="95%" stopColor="var(--chart-battery)" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="var(--dash-grid)" strokeDasharray="4 4" vertical={false} />
              
              <Legend
                verticalAlign="top"
                align="right"
                height={26}
                iconType="circle"
                iconSize={9}
                formatter={(value: string) => (
                  <span style={{ color: "var(--dash-muted)", fontSize: 11, fontWeight: 600 }}>
                    {value}
                  </span>
                )}
              />
              <XAxis
                type="number"
                dataKey="timestamp"
                domain={["dataMin", "dataMax"]}
                tickFormatter={(value: number) =>
                  formatAxisTime(value, timezone, range.ms <= 5 * 60 * 1000)
                }
                tick={{ fill: "var(--dash-muted)", fontSize: 11 }}
                axisLine={{ stroke: "var(--dash-border)" }}
                tickLine={false}
                minTickGap={32}
              />
              <YAxis
                type="number"
                domain={[0, 100]}
                tickFormatter={(value: number) => `${value}%`}
                tick={{ fill: "var(--dash-muted)", fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                cursor={{ stroke: "var(--dash-muted)", strokeDasharray: "4 4" }}
                content={({ payload }) => {
                  const point = payload?.[0]?.payload as ReadingPoint | undefined;
                  if (!point) return null;

                  return (
                    <div className="chart-tooltip-details">
                      <strong>{formatTimestamp(point.recordedAt, timezone)}</strong>
                      <span>{point.moisture.toFixed(1)}% moisture</span>
                      <span>{point.battery.toFixed(0)}% battery</span>
                      <span>{point.message || "No message"}</span>
                    </div>
                  );
                }}
              />
              <Area
                name="Soil moisture"
                type="monotone"
                dataKey="moisture"
                stroke="var(--chart-moisture)"
                strokeWidth={2.5}
                fill="url(#moisture-area-gradient)"
                dot={{ r: 3, fill: "var(--chart-moisture)", stroke: "var(--dash-card)", strokeWidth: 2 }}
                activeDot={{ r: 5, fill: "var(--chart-moisture)", stroke: "var(--dash-card)", strokeWidth: 2 }}
                connectNulls
                isAnimationActive={false}
              />
              <Area
                name="Battery"
                type="monotone"
                dataKey="battery"
                stroke="var(--chart-battery)"
                strokeWidth={2}
                strokeDasharray="6 4"
                fill="url(#battery-area-gradient)"
                dot={false}
                activeDot={{ r: 5, fill: "var(--chart-battery)", stroke: "var(--dash-card)", strokeWidth: 2 }}
                connectNulls
                isAnimationActive={false}
              />

              {silentGaps.map((gap) => (
                <ReferenceArea
                  key={gap.start}
                  x1={gap.start}
                  x2={gap.end}
                  y1={0}
                  y2={100}
                  fill="var(--chart-gap)"
                  fillOpacity={1}
                  stroke="var(--chart-gap)"
                  strokeOpacity={0.45}
                  strokeDasharray="4 4"
                  label={{
                    value: "No data",
                    position: "center",
                    angle: -90,
                    fill: "var(--dash-bg)",
                    fontSize: 10,
                    fontWeight: 700,
                  }}
                />
              ))}

              {chargingWindows.map((window) => (
                <ReferenceArea
                  key={window.start}
                  x1={window.start}
                  x2={window.end}
                  y1={0}
                  y2={100}
                  fill="var(--chart-charging)"
                  fillOpacity={1}
                  stroke="var(--chart-charging)"
                  strokeOpacity={0.45}
                  strokeDasharray="4 4"
                  label={{
                    value: "Charging mode",
                    position: "center",
                    angle: -90,
                    fill: "var(--dash-bg)",
                    fontSize: 10,
                    fontWeight: 700,
                  }}
                />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}

      <div className="chart-summary">
        <span>
          <strong>{totalReadings}</strong> readings in period
        </span>
        <span>
          Min <strong>{minimum === null ? "—" : `${minimum.toFixed(1)}%`}</strong>
        </span>
        <span>
          Max <strong>{maximum === null ? "—" : `${maximum.toFixed(1)}%`}</strong>
        </span>
        <span>
          Latest{" "}
          <strong>{latestReading === null ? "—" : `${latestReading.moisture.toFixed(1)}%`}</strong>
        </span>
      </div>
    </section>
  );
}
