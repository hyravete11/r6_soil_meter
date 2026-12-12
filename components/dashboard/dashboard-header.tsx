"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { FiFeather, FiGlobe, FiMoon, FiSun } from "react-icons/fi";
import type { Theme } from "./dashboard-types";

type DashboardHeaderProps = {
  timezone: string;
  theme: Theme;
  timezoneOptions: readonly string[];
  onTimezoneChange: (value: string) => void;
  onThemeChange: (value: string) => void;
};

export function DashboardHeader({
  timezone,
  theme,
  timezoneOptions,
  onTimezoneChange,
  onThemeChange,
}: DashboardHeaderProps) {
  const timezonePopoverRef = useRef<HTMLDetailsElement>(null);
  const isDarkMode = theme === "dark";
  const themeAction = isDarkMode ? "light" : "dark";

  useEffect(() => {
    function closePopoverOnOutsidePointer(event: PointerEvent) {
      if (!(event.target instanceof Node)) return;
      if (!timezonePopoverRef.current?.contains(event.target)) {
        if (timezonePopoverRef.current) timezonePopoverRef.current.open = false;
      }
    }

    document.addEventListener("pointerdown", closePopoverOnOutsidePointer);
    return () => {
      document.removeEventListener("pointerdown", closePopoverOnOutsidePointer);
    };
  }, []);

  return (
    <header className="dashboard-header">
      <Link href="/" className="dashboard-brand" aria-label="SoilMeter V1 home">
        <span className="dashboard-brand-mark" aria-hidden="true">
          <img src="/robo6_logo.jpeg" alt="SoilMeter V1" />
        
        </span>
        <span className="dashboard-brand-name">
          SoilMeter 
        </span>
      </Link>

      <div className="dashboard-header-right">
        <details ref={timezonePopoverRef} className="header-popover timezone-popover">
          <summary className="timezone-trigger" aria-label={`Timezone: ${timezone}`} title={timezone}>
            <FiGlobe aria-hidden="true" />
            <span className="timezone-trigger-label">{timezone}</span>
          </summary>
          <div className="header-popover-panel timezone-popover-panel">
            <label className="header-select-label" htmlFor="dashboard-timezone">
              Time zone
            </label>
            <select
              id="dashboard-timezone"
              value={timezone}
              onChange={(event) => onTimezoneChange(event.target.value)}
            >
              {timezoneOptions.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
          </div>
        </details>

        <button
          type="button"
          className="theme-toggle-button"
          onClick={() => onThemeChange(themeAction)}
          aria-label={`Switch to ${themeAction} mode`}
          title={`Switch to ${themeAction} mode`}
          aria-pressed={isDarkMode}
        >
          {isDarkMode ? <FiSun aria-hidden="true" /> : <FiMoon aria-hidden="true" />}
        </button>
      </div>
    </header>
  );
}
