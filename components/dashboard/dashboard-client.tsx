"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { FiEdit2, FiPlus, FiTrash2 } from "react-icons/fi";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { DashboardHeader } from "./dashboard-header";
import { DashboardTelemetryChart } from "./dashboard-telemetry-chart";
import { DeleteDeviceDialog } from "./delete-device-dialog";
import { DeviceRegistrationDialog } from "./device-registration-dialog";
import { LocationMap } from "./location-map";
import { MoistureGauge } from "./moisture-gauge";
import type { Device, GaugeMetric, Reading, Theme } from "./dashboard-types";
import {
  DEFAULT_TIME_RANGE,
  findLatestReading,
  formatTimestamp,
  isChargingNow,
  isDeviceList,
  isReadingList,
  isTheme,
  TIMEZONES,
  toReadingPoints,
  type TimeRange,
} from "./dashboard-utils";

const THEME_STORAGE_KEY = "soilmeter:theme";
const TIMEZONE_STORAGE_KEY = "soilmeter:timezone";
/** How often the dashboard checks for the reading a "read now" request asked for. */
const READ_NOW_POLL_MS = 4000;
/** How many times it checks before giving up (about 90 seconds). */
const READ_NOW_ATTEMPTS = 23;
const GAUGE_METRICS: { value: GaugeMetric; label: string }[] = [
  { value: "moisture", label: "Moisture" },
  { value: "battery", label: "Battery" },
];
/** Battery percent below which the gauge shows a blinking low-battery warning. */
const LOW_BATTERY_THRESHOLD = 20;

export function DashboardClient() {
  const [timezone, setTimezone] = useState("UTC");
  const [theme, setTheme] = useState<Theme>("system");
  const [devices, setDevices] = useState<Device[]>([]);
  const [readings, setReadings] = useState<Reading[]>([]);
  const [selectedSerialNo, setSelectedSerialNo] = useState("");
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState("");

  const [deviceFormOpen, setDeviceFormOpen] = useState(false);
  const [editingSerialNo, setEditingSerialNo] = useState<string | null>(null);
  const [deviceFormPending, setDeviceFormPending] = useState(false);
  const [deviceFormError, setDeviceFormError] = useState("");
  const [locationStatus, setLocationStatus] = useState("");
  const [serialNo, setSerialNo] = useState("");
  const [fieldName, setFieldName] = useState("");
  const [cropType, setCropType] = useState("");
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [pendingDelete, setPendingDelete] = useState<Device | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [gaugeMetric, setGaugeMetric] = useState<GaugeMetric>("moisture");
  const [timeRange, setTimeRange] = useState<TimeRange>(DEFAULT_TIME_RANGE);
  const [readNowPending, setReadNowPending] = useState(false);
  const [readNowMessage, setReadNowMessage] = useState("");
  const openedDialogForEmptyWorkspaceRef = useRef(false);
  const readNowPollRef = useRef<number | null>(null);

  useEffect(() => {
    const storedTimezone = window.localStorage.getItem(TIMEZONE_STORAGE_KEY);
    setTimezone(storedTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");

    const storedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (storedTheme && isTheme(storedTheme)) setTheme(storedTheme);
  }, []);

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setApiError("");
      try {
        const [devicesResponse, readingsResponse] = await Promise.all([
          fetch("/api/devices", { cache: "no-store", signal }),
          fetch(`/api/telemetry?range=${timeRange}`, { cache: "no-store", signal }),
        ]);
        if (!devicesResponse.ok || !readingsResponse.ok) {
          throw new Error("Unable to load the dashboard data.");
        }

        const devicesPayload: unknown = await devicesResponse.json();
        const readingsPayload: unknown = await readingsResponse.json();
        if (!isDeviceList(devicesPayload)) {
          throw new Error("The device list returned an unexpected response.");
        }
        if (!isReadingList(readingsPayload)) {
          throw new Error("The readings returned an unexpected response.");
        }

        setDevices(devicesPayload.devices);
        setReadings(readingsPayload.readings);
        setSelectedSerialNo((current) =>
          devicesPayload.devices.some((device) => device.serialNo === current)
            ? current
            : devicesPayload.devices[0]?.serialNo ?? "",
        );
        if (!openedDialogForEmptyWorkspaceRef.current) {
          openedDialogForEmptyWorkspaceRef.current = true;
          if (devicesPayload.devices.length === 0) setDeviceFormOpen(true);
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setApiError(error instanceof Error ? error.message : "Unable to load the dashboard.");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [timeRange],
  );

  /** Stops whatever poll is waiting for a requested reading to show up. */
  const stopReadNowPolling = useCallback(() => {
    if (readNowPollRef.current !== null) {
      window.clearTimeout(readNowPollRef.current);
      readNowPollRef.current = null;
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => stopReadNowPolling, [stopReadNowPolling]);

  const timezoneOptions = useMemo(() => {
    if (TIMEZONES.includes(timezone as (typeof TIMEZONES)[number])) return TIMEZONES;
    return [timezone, ...TIMEZONES];
  }, [timezone]);

  const points = useMemo(() => toReadingPoints(readings), [readings]);
  const devicePoints = useMemo(
    () => points.filter((point) => point.serialNo === selectedSerialNo),
    [points, selectedSerialNo],
  );
  const moistureValues = devicePoints.map((point) => point.moisture);
  /**
   * The gauge keeps showing the newest reading whatever the chart is zoomed to,
   * so it ignores the selected window instead of using `devicePoints`.
   */
  const latestReading = useMemo(
    () => findLatestReading(readings, selectedSerialNo),
    [readings, selectedSerialNo],
  );
  const minimum = moistureValues.length ? Math.min(...moistureValues) : null;
  const maximum = moistureValues.length ? Math.max(...moistureValues) : null;
  const selectedDevice = devices.find((device) => device.serialNo === selectedSerialNo) ?? null;
  /** The value the gauge is showing, so the reading follows the active tab. */
  const gaugeValue =
    gaugeMetric === "battery"
      ? latestReading?.battery ?? null
      : latestReading?.moisture ?? null;
  /**
   * Battery percent to warn about. It does not depend on the active tab, so the
   * warning shows on both the moisture and battery views.
   */
  const batteryReading = latestReading?.battery ?? null;
  const lowBatteryPercent =
    typeof batteryReading === "number" && batteryReading < LOW_BATTERY_THRESHOLD
      ? Math.round(batteryReading)
      : null;
  /** True while the meter's newest reading reports it is charging. */
  const chargingNow = useMemo(() => isChargingNow(devicePoints), [devicePoints]);

  function changeTimezone(value: string) {
    setTimezone(value);
    window.localStorage.setItem(TIMEZONE_STORAGE_KEY, value);
  }

  function changeTheme(value: string) {
    if (!isTheme(value)) return;
    setTheme(value);
    window.localStorage.setItem(THEME_STORAGE_KEY, value);
  }

  function detectLocation() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setLocationStatus("Location detection is unavailable. Enter coordinates or leave both blank.");
      return;
    }

    setLocationStatus("Detecting your location…");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLatitude(coords.latitude.toFixed(6));
        setLongitude(coords.longitude.toFixed(6));
        setLocationStatus("Location detected.");
      },
      () => setLocationStatus("Location could not be detected. Enter coordinates manually."),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  }

  function resetDeviceForm() {
    setSerialNo("");
    setFieldName("");
    setCropType("");
    setLatitude("");
    setLongitude("");
    setLocationStatus("");
    setDeviceFormError("");
    setEditingSerialNo(null);
  }

  function openDeviceForm() {
    resetDeviceForm();
    setDeviceFormOpen(true);
    detectLocation();
  }

  function openEditForm(device: Device) {
    setDeviceFormError("");
    setLocationStatus("");
    setEditingSerialNo(device.serialNo);
    setSerialNo(device.serialNo);
    setFieldName(device.fieldName ?? "");
    setCropType(device.cropType ?? "");
    setLatitude(device.latitude === null ? "" : String(device.latitude));
    setLongitude(device.longitude === null ? "" : String(device.longitude));
    setDeviceFormOpen(true);
  }

  function closeDeviceForm() {
    if (deviceFormPending) return;
    setDeviceFormOpen(false);
    resetDeviceForm();
  }

  async function saveDevice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDeviceFormError("");
    setDeviceFormPending(true);

    const isEditing = editingSerialNo !== null;
    const details = {
      serialNo: serialNo.trim(),
      fieldName: fieldName.trim(),
      cropType: cropType.trim(),
      latitude: Number(latitude),
      longitude: Number(longitude),
    };

    try {
      const response = await fetch("/api/devices", {
        method: isEditing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(details),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message =
          payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string"
            ? payload.error
            : `Unable to ${isEditing ? "update" : "add"} this device.`;
        throw new Error(message);
      }

      // The model number and device ID stay as the database has them.
      const previous = devices.find((device) => device.serialNo === details.serialNo);
      const nextDevice: Device = {
        serialNo: details.serialNo,
        modelNo: previous?.modelNo ?? "",
        deviceId: previous?.deviceId ?? "",
        registeredAt: previous?.registeredAt ?? null,
        fieldName: details.fieldName,
        cropType: details.cropType,
        latitude: details.latitude,
        longitude: details.longitude,
      };

      setDevices((current) =>
        [...current.filter((device) => device.serialNo !== nextDevice.serialNo), nextDevice].sort(
          (left, right) => left.serialNo.localeCompare(right.serialNo),
        ),
      );
      setSelectedSerialNo(nextDevice.serialNo);
      setDeviceFormOpen(false);
      resetDeviceForm();
    } catch (error) {
      setDeviceFormError(error instanceof Error ? error.message : "Unable to save this device.");
    } finally {
      setDeviceFormPending(false);
    }
  }

  function askDelete(device: Device) {
    setDeleteError("");
    setPendingDelete(device);
  }

  function closeDeleteDialog() {
    if (deletePending) return;
    setPendingDelete(null);
    setDeleteError("");
  }

  async function confirmDelete() {
    if (!pendingDelete) return;

    setDeleteError("");
    setDeletePending(true);
    const { serialNo: deletingSerialNo } = pendingDelete;

    try {
      const response = await fetch(`/api/devices?serialNo=${encodeURIComponent(deletingSerialNo)}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null);
        const message =
          payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string"
            ? payload.error
            : "Unable to delete this device.";
        throw new Error(message);
      }

      const remaining = devices.filter((item) => item.serialNo !== deletingSerialNo);
      setDevices(remaining);
      setReadings((current) => current.filter((reading) => reading.serialNo !== deletingSerialNo));
      setSelectedSerialNo((current) =>
        current === deletingSerialNo ? (remaining[0]?.serialNo ?? "") : current,
      );
      setPendingDelete(null);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Unable to delete this device.");
    } finally {
      setDeletePending(false);
    }
  }

  /**
   * Queues a "read now" request for the selected meter, then waits for the fresh
   * reading it triggers so the chart and gauge pick it up on their own.
   */
  async function requestReading() {
    if (!selectedDevice || readNowPending) return;

    const serialNo = selectedDevice.serialNo;
    const previousId = latestReading?.id ?? null;

    stopReadNowPolling();
    setReadNowPending(true);
    setReadNowMessage("Asking the device for a reading…");

    try {
      const response = await fetch("/api/telemetry/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serialNo }),
      });
      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null);
        const message =
          payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string"
            ? payload.error
            : "Unable to reach this device.";
        throw new Error(message);
      }

      setReadNowMessage("Waiting for the device to send a fresh reading…");
      waitForRequestedReading(serialNo, previousId, READ_NOW_ATTEMPTS);
    } catch (error) {
      setReadNowPending(false);
      setReadNowMessage(error instanceof Error ? error.message : "Unable to reach this device.");
    }
  }

  /** Polls the readings until one from this meter arrives, or the wait runs out. */
  function waitForRequestedReading(
    serialNo: string,
    previousId: number | null,
    attemptsLeft: number,
  ) {
    readNowPollRef.current = window.setTimeout(async () => {
      readNowPollRef.current = null;

      try {
        const response = await fetch("/api/telemetry?limit=1", { cache: "no-store" });
        if (response.ok) {
          const payload: unknown = await response.json();
          const newest = isReadingList(payload) ? payload.readings[0] : undefined;
          const isFresh =
            newest &&
            newest.serialNo === serialNo &&
            (previousId === null || newest.id > previousId);

          if (isFresh) {
            setReadNowPending(false);
            setReadNowMessage("Fresh reading received.");
            void refresh();
            return;
          }
        }
      } catch {
        // A dropped poll is not fatal: keep waiting while attempts remain.
      }

      if (attemptsLeft <= 1) {
        setReadNowPending(false);
        setReadNowMessage("No reading arrived in time. The device may be offline — try again.");
        return;
      }

      waitForRequestedReading(serialNo, previousId, attemptsLeft - 1);
    }, READ_NOW_POLL_MS);
  }

  function changeSelectedDevice(nextSerialNo: string) {
    stopReadNowPolling();
    setReadNowPending(false);
    setReadNowMessage("");
    setSelectedSerialNo(nextSerialNo);
  }

  return (
    <main className="dashboard-shell" data-theme={theme}>
      <div className="dashboard-container">
        <DashboardHeader
          timezone={timezone}
          theme={theme}
          timezoneOptions={timezoneOptions}
          onTimezoneChange={changeTimezone}
          onThemeChange={changeTheme}
        />

        <section className="dashboard-top-grid">
          <div className="dashboard-main-column">
            <section className="device-toolbar" aria-label="Your devices">
              <div className="device-toolbar-left">
                <button type="button" className="primary-button device-toolbar-add" onClick={openDeviceForm}>
                  <span className="device-toolbar-add-icon" aria-hidden="true">
                    <FiPlus />
                  </span>
                  Add<span className="device-toolbar-add-suffix"> device</span>
                </button>
              </div>

              <div className="device-toolbar-right">
                <Combobox
                  items={devices}
                  itemToStringLabel={(device) => device.fieldName || device.serialNo}
                  itemToStringValue={(device) => device.fieldName || device.serialNo}
                  value={selectedDevice}
                  onValueChange={(device) => changeSelectedDevice(device?.serialNo ?? "")}
                  disabled={devices.length === 0}
                >
                  <ComboboxInput
                    aria-label="Select a device"
                    placeholder={devices.length === 0 ? "No devices yet" : "Select a device"}
                    disabled={devices.length === 0}
                    className="device-combobox"
                  />
                  <ComboboxContent>
                    <ComboboxEmpty>No devices found.</ComboboxEmpty>
                    <ComboboxList>
                      {(device) => (
                        <ComboboxItem key={device.serialNo} value={device}>
                          {device.fieldName || device.serialNo}
                        </ComboboxItem>
                      )}
                    </ComboboxList>
                  </ComboboxContent>
                </Combobox>

                <button
                  type="button"
                  className="device-toolbar-icon"
                  aria-label="Edit device details"
                  title="Edit device"
                  onClick={() => selectedDevice && openEditForm(selectedDevice)}
                  disabled={!selectedDevice}
                >
                  <FiEdit2 aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="device-toolbar-icon is-danger"
                  aria-label="Delete device"
                  title="Delete device"
                  onClick={() => selectedDevice && askDelete(selectedDevice)}
                  disabled={!selectedDevice}
                >
                  <FiTrash2 aria-hidden="true" />
                </button>
              </div>
            </section>

            <DashboardTelemetryChart
              apiError={apiError}
              device={selectedDevice}
              deviceCount={devices.length}
              loading={loading}
              points={devicePoints}
              totalReadings={devicePoints.length}
              timezone={timezone}
              minimum={minimum}
              maximum={maximum}
              latestReading={latestReading}
              timeRange={timeRange}
              onTimeRangeChange={setTimeRange}
              readNowPending={readNowPending}
              readNowMessage={readNowMessage}
              onRequestReading={() => void requestReading()}
              onRefresh={() => void refresh()}
            />
          </div>

          <div className="right-stack">
            <section className="dashboard-card gauge-card" aria-label="Current soil moisture and battery">
              <div className="flex w-full items-center justify-center gap-2">
                <div className="gauge-metric-toggle" role="group" aria-label="Choose which reading the gauge shows">
                  {GAUGE_METRICS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={
                        option.value === gaugeMetric
                          ? "gauge-metric-button is-active"
                          : "gauge-metric-button"
                      }
                      aria-pressed={option.value === gaugeMetric}
                      onClick={() => setGaugeMetric(option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                {chargingNow ? (
                  <p className="gauge-charging" role="status">
                    Battery is charging
                  </p>
                ) : (
                  lowBatteryPercent !== null && (
                    <p className="gauge-warning" role="status">
                      Low battery: {lowBatteryPercent}%
                    </p>
                  )
                )}
              </div>
             
              <MoistureGauge
                metric={gaugeMetric}
                value={gaugeValue}
                voltage={latestReading?.battery_voltage ?? null}
              />
             
            </section>

            <section className="dashboard-card location-card" aria-label="Device location">
              <div className="card-heading compact-heading">
                <div>
                  <p className="eyebrow">Device location</p>
                  <h2>{selectedDevice?.fieldName || "Field details"}</h2>
                </div>
                {selectedDevice && <span className="device-pill">{selectedDevice.deviceId}</span>}
              </div>
              <LocationMap
                device={
                  selectedDevice
                    ? {
                        serialNo: selectedDevice.serialNo,
                        fieldName: selectedDevice.fieldName,
                        latitude: selectedDevice.latitude,
                        longitude: selectedDevice.longitude,
                      }
                    : null
                }
              />
              <div className="metadata-row">
                <span>Crop type</span>
                <strong>{selectedDevice?.cropType || "Not specified"}</strong>
              </div>
            </section>
          </div>
        </section>

        <DeviceRegistrationDialog
          open={deviceFormOpen}
          editing={editingSerialNo !== null}
          pending={deviceFormPending}
          error={deviceFormError}
          locationStatus={locationStatus}
          serialNo={serialNo}
          fieldName={fieldName}
          cropType={cropType}
          latitude={latitude}
          longitude={longitude}
          onSerialNoChange={setSerialNo}
          onFieldNameChange={setFieldName}
          onCropTypeChange={setCropType}
          onLatitudeChange={(value) => {
            setLatitude(value);
            setLocationStatus("Using manually entered coordinates.");
          }}
          onLongitudeChange={(value) => {
            setLongitude(value);
            setLocationStatus("Using manually entered coordinates.");
          }}
          onDetectLocation={detectLocation}
          onClose={closeDeviceForm}
          onSubmit={saveDevice}
        />

        <DeleteDeviceDialog
          open={pendingDelete !== null}
          label={pendingDelete ? pendingDelete.fieldName || pendingDelete.serialNo : ""}
          serialNo={pendingDelete?.serialNo ?? ""}
          pending={deletePending}
          error={deleteError}
          onCancel={closeDeleteDialog}
          onConfirm={() => void confirmDelete()}
        />
      </div>
    </main>
  );
}
