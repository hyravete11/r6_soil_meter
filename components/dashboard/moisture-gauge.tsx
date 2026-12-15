import type { CSSProperties } from "react";
import type { GaugeMetric } from "./dashboard-types";

type MoistureGaugeProps = {
  metric: GaugeMetric;
  value: number | null;
  /** Battery voltage in volts, shown with the battery reading. */
  voltage: number | null;
};

const CENTER_X = 120;
const CENTER_Y = 112;
const OUTER_RADIUS = 100;
const INNER_RADIUS = 57;
const NEEDLE_RADIUS = 80;
const NEEDLE_ANGLE_PER_POINT = 1.8;
const SCORE_COLORS = ["#e7473d", "#f39818", "#e7d926", "#138a35"] as const;
const METRIC_NAMES: Record<GaugeMetric, string> = {
  moisture: "Soil moisture",
  battery: "Battery",
};

function pointAt(radius: number, degrees: number) {
  const radians = (degrees * Math.PI) / 180;
  return {
    x: CENTER_X + Math.cos(radians) * radius,
    y: CENTER_Y + Math.sin(radians) * radius,
  };
}

function segmentPath(startAngle: number, endAngle: number) {
  const outerStart = pointAt(OUTER_RADIUS, startAngle);
  const outerEnd = pointAt(OUTER_RADIUS, endAngle);
  const innerEnd = pointAt(INNER_RADIUS, endAngle);
  const innerStart = pointAt(INNER_RADIUS, startAngle);

  return [
    `M ${outerStart.x} ${outerStart.y}`,
    `A ${OUTER_RADIUS} ${OUTER_RADIUS} 0 0 1 ${outerEnd.x} ${outerEnd.y}`,
    `L ${innerEnd.x} ${innerEnd.y}`,
    `A ${INNER_RADIUS} ${INNER_RADIUS} 0 0 0 ${innerStart.x} ${innerStart.y}`,
    "Z",
  ].join(" ");
}

// The needle is drawn once pointing left (score 0) and rotated to the reading.
const NEEDLE_TIP = pointAt(NEEDLE_RADIUS, 180);
const NEEDLE_PATH = [
  `M ${NEEDLE_TIP.x} ${NEEDLE_TIP.y}`,
  `L ${CENTER_X} ${CENTER_Y - 3}`,
  `L ${CENTER_X} ${CENTER_Y + 3}`,
  "Z",
].join(" ");

export function MoistureGauge({ metric, value, voltage }: MoistureGaugeProps) {
  const metricName = METRIC_NAMES[metric];
  const hasReading = typeof value === "number" && Number.isFinite(value);
  const score = hasReading ? Math.max(0, Math.min(100, value)) : null;
  const displayValue =
    score === null ? "—" : Number.isInteger(score) ? score.toFixed(0) : score.toFixed(1);
  // Voltage belongs to the battery reading, so the moisture view leaves it out.
  const hasVoltage =
    metric === "battery" && typeof voltage === "number" && Number.isFinite(voltage);
  const voltageText = hasVoltage ? `${voltage.toFixed(2)} V` : null;
  const needleStyle =
    score === null
      ? undefined
      : ({ "--needle-rotation": `${score * NEEDLE_ANGLE_PER_POINT}deg` } as CSSProperties);
  const readingDescription =
    score === null
      ? `No ${metricName.toLowerCase()} reading available`
      : `${metricName} ${displayValue} percent out of 100${
          hasVoltage ? `, ${voltage.toFixed(2)} volts` : ""
        }`;

  return (
    <div className="moisture-score" role="img" aria-label={readingDescription}>
      <svg className="moisture-score-scale" viewBox="0 0 240 126" aria-hidden="true">
        {SCORE_COLORS.map((color, index) => {
          const startAngle = 180 + index * 45;

          return (
            <path key={color} d={segmentPath(startAngle, startAngle + 45)} fill={color} />
          );
        })}
        {score !== null && (
          <path
            key={score}
            className="moisture-score-needle"
            d={NEEDLE_PATH}
            style={needleStyle}
          />
        )}
        <circle className="moisture-score-hub" cx={CENTER_X} cy={CENTER_Y} r="7" />
        <text className="moisture-score-endpoint" x="18" y="123">
          0
        </text>
        <text className="moisture-score-endpoint" x="222" y="123" textAnchor="end">
          100
        </text>
      </svg>
      <div className="moisture-score-value" aria-hidden="true">
        <strong>
          {score === null
            ? "No reading"
            : `${metricName}: ${displayValue}%${hasVoltage ? ` / ${voltageText}` : ""}`}
        </strong>
      </div>
    </div>
  );
}
