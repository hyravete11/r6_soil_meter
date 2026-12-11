"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { FiChevronLeft, FiChevronRight, FiEdit2, FiPlus, FiTrash2 } from "react-icons/fi";
import { DashboardHeader } from "./dashboard-header";
import { DashboardTelemetryChart } from "./dashboard-telemetry-chart";
import { DeleteDeviceDialog } from "./delete-device-dialog";
import { DeviceRegistrationDialog } from "./device-registration-dialog";
import { LocationMap } from "./location-map";
import { MoistureGauge } from "./moisture-gauge";
import type { Device, GaugeMetric, Reading, Theme } from "./dashboard-types";
import { formatTimestamp, isDeviceList, isReadingList, isTheme, TIMEZONES, toReadingPoints } from "./dashboard-utils";

const READING_LIMIT = 200;
const THEME_STORAGE_KEY = "soilmeter:theme";
const TIMEZONE_STORAGE_KEY = "soilmeter:timezone";
const GAUGE_METRICS: { value: GaugeMetric; label: string }[] = [
  { value: "moisture", label: "Moisture" },
  { value: "battery", label: "Battery" },
];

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
  const [tabScroll, setTabScroll] = useState({ left: false, right: false });
  const [gaugeMetric, setGaugeMetric] = useState<GaugeMetric>("moisture");
  const tabsRef = useRef<HTMLDivElement>(null);
  const openedDialogForEmptyWorkspaceRef = useRef(false);

  useEffect(() => {
    const storedTimezone = window.localStorage.getItem(TIMEZONE_STORAGE_KEY);
    setTimezone(storedTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");

    const storedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (storedTheme && isTheme(storedTheme)) setTheme(storedTheme);
  }, []);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setApiError("");
    try {
      const [devicesResponse, readingsResponse] = await Promise.all([
        fetch("/api/devices", { cache: "no-store", signal }),
        fetch(`/api/telemetry?limit=${READING_LIMIT}`, { cache: "no-store", signal }),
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
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  const syncTabArrows = useCallback(() => {
    const strip = tabsRef.current;
    if (!strip) return;
    const furthest = strip.scrollWidth - strip.clientWidth;
    setTabScroll({ left: strip.scrollLeft > 1, right: strip.scrollLeft < furthest - 1 });
  }, []);

  useEffect(() => {
    syncTabArrows();
    window.addEventListener("resize", syncTabArrows);
    return () => window.removeEventListener("resize", syncTabArrows);
  }, [syncTabArrows, devices.length]);

  const timezoneOptions = useMemo(() => {
    if (TIMEZONES.includes(timezone as (typeof TIMEZONES)[number])) return TIMEZONES;
    return [timezone, ...TIMEZONES];
  }, [timezone]);

  const points = useMemo(() => toReadingPoints(readings, Date.now()), [readings]);
  const devicePoints = useMemo(
    () => points.filter((point) => point.serialNo === selectedSerialNo),
    [points, selectedSerialNo],
  );
  const moistureValues = devicePoints.map((point) => point.moisture);
  const latestReading = devicePoints.at(-1) ?? null;
  const minimum = moistureValues.length ? Math.min(...moistureValues) : null;
  const maximum = moistureValues.length ? Math.max(...moistureValues) : null;
  const selectedDevice = devices.find((device) => device.serialNo === selectedSerialNo) ?? null;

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

  function scrollTabs(direction: -1 | 1) {
    const strip = tabsRef.current;
    if (!strip) return;
    strip.scrollBy({ left: direction * Math.max(strip.clientWidth * 0.75, 160), behavior: "smooth" });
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
            onRefresh={() => void refresh()}
          />

          <div className="right-stack">
            <section className="dashboard-card gauge-card" aria-label="Current soil moisture and battery">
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
              <MoistureGauge
                metric={gaugeMetric}
                value={
                  gaugeMetric === "battery"
                    ? latestReading?.battery ?? null
                    : latestReading?.moisture ?? null
                }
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

          <section className="device-switcher" aria-label="Your devices">
            <div className="device-tabs-bar">
              <button
                type="button"
                className="device-tabs-arrow"
                aria-label="Scroll devices left"
                title="Scroll left"
                onClick={() => scrollTabs(-1)}
                disabled={!tabScroll.left}
              >
                <FiChevronLeft aria-hidden="true" />
              </button>
              <div className="device-tabs" ref={tabsRef} onScroll={syncTabArrows}>
                {devices.map((device) => {
                  const label = device.fieldName || device.serialNo;
                  const isSelected = device.serialNo === selectedSerialNo;
                  return (
                    <div key={device.serialNo} className={`device-tab-group${isSelected ? " is-selected" : ""}`}>
                      <button
                        type="button"
                        className="device-tab"
                        aria-pressed={isSelected}
                        title={label}
                        onClick={() => setSelectedSerialNo(device.serialNo)}
                      >
                        {label}
                      </button>
                      <div className="device-tab-actions">
                        <button
                          type="button"
                          className="device-tab-action"
                          aria-label={`Edit ${label}`}
                          title="Edit device"
                          onClick={() => openEditForm(device)}
                        >
                          <FiEdit2 aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="device-tab-action is-danger"
                          aria-label={`Delete ${label}`}
                          title="Delete device"
                          onClick={() => askDelete(device)}
                        >
                          <FiTrash2 aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
                <button
                  type="button"
                  className="device-add-button"
                  aria-label="Add device"
                  title="Add device"
                  onClick={openDeviceForm}
                >
                  <span aria-hidden="true">
                    <FiPlus />
                  </span>
                  <small>
                    {devices.length} {devices.length === 1 ? "device" : "devices"}
                  </small>
                </button>
              </div>
              <button
                type="button"
                className="device-tabs-arrow"
                aria-label="Scroll devices right"
                title="Scroll right"
                onClick={() => scrollTabs(1)}
                disabled={!tabScroll.right}
              >
                <FiChevronRight aria-hidden="true" />
              </button>
            </div>
          </section>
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
