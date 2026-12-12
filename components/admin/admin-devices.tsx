"use client";

import { useCallback, useEffect, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { Add01Icon, Delete02Icon, Edit02Icon, RefreshIcon } from "@hugeicons/core-free-icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DeleteDeviceDialog } from "./delete-device-dialog";
import { DeviceFormDialog, type DeviceFormValues } from "./device-form-dialog";

export type AdminDevice = {
  serialNo: string;
  modelNo: string;
  deviceId: string;
  registeredAt: string | null;
};

const EMPTY_FORM: DeviceFormValues = { serialNo: "", modelNo: "", deviceId: "" };

function isDevice(value: unknown): value is AdminDevice {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<AdminDevice>;
  return (
    typeof candidate.serialNo === "string" &&
    typeof candidate.modelNo === "string" &&
    typeof candidate.deviceId === "string"
  );
}

function errorMessage(payload: unknown, fallback: string) {
  if (payload && typeof payload === "object" && "error" in payload) {
    const { error } = payload as { error: unknown };
    if (typeof error === "string") return error;
  }
  return fallback;
}

function formatRegisteredAt(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

/** The /admin panel: the register of soil meters, backed by /api/admin/devices. */
export function AdminDevices() {
  const [devices, setDevices] = useState<AdminDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AdminDevice | null>(null);
  const [formPending, setFormPending] = useState(false);
  const [formError, setFormError] = useState("");

  const [pendingDelete, setPendingDelete] = useState<AdminDevice | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError("");
    try {
      const response = await fetch("/api/admin/devices", { cache: "no-store", signal });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(errorMessage(payload, "Unable to load the devices."));

      const list =
        payload && typeof payload === "object" && "devices" in payload
          ? (payload as { devices: unknown }).devices
          : null;
      if (!Array.isArray(list)) throw new Error("The server returned an unexpected response.");

      setDevices(list.filter(isDevice));
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setLoadError(error instanceof Error ? error.message : "Unable to load the devices.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    async function loadDevices() {
      await refresh(controller.signal);
    }
    void loadDevices();
    return () => controller.abort();
  }, [refresh]);

  function openCreateForm() {
    setEditing(null);
    setFormError("");
    setFormOpen(true);
  }

  function openEditForm(device: AdminDevice) {
    setEditing(device);
    setFormError("");
    setFormOpen(true);
  }

  function closeForm() {
    if (formPending) return;
    setFormOpen(false);
    setEditing(null);
    setFormError("");
  }

  async function saveDevice(values: DeviceFormValues) {
    setFormError("");
    setFormPending(true);
    const isEditing = editing !== null;

    try {
      const response = await fetch("/api/admin/devices", {
        method: isEditing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          errorMessage(payload, `Unable to ${isEditing ? "update" : "add"} this device.`),
        );
      }

      const saved =
        payload && typeof payload === "object" && "device" in payload
          ? (payload as { device: unknown }).device
          : null;
      if (!isDevice(saved)) throw new Error("The server returned an unexpected response.");

      setDevices((current) =>
        [...current.filter((device) => device.serialNo !== saved.serialNo), saved].sort(
          (left, right) => left.serialNo.localeCompare(right.serialNo),
        ),
      );
      setFormOpen(false);
      setEditing(null);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Unable to save this device.");
    } finally {
      setFormPending(false);
    }
  }

  function askDelete(device: AdminDevice) {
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
    const { serialNo } = pendingDelete;

    try {
      const response = await fetch(`/api/admin/devices?serialNo=${encodeURIComponent(serialNo)}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null);
        throw new Error(errorMessage(payload, "Unable to delete this device."));
      }

      setDevices((current) => current.filter((device) => device.serialNo !== serialNo));
      setPendingDelete(null);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Unable to delete this device.");
    } finally {
      setDeletePending(false);
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {loading ? "Loading devices…" : `${devices.length} registered`}
        </p>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={() => void refresh()} disabled={loading}>
            <HugeiconsIcon icon={RefreshIcon} strokeWidth={2} />
            Refresh
          </Button>
          <Button onClick={openCreateForm}>
            <HugeiconsIcon icon={Add01Icon} strokeWidth={2} />
            Add device
          </Button>
        </div>
      </div>

      {loadError && (
        <p className="text-xs text-destructive" role="alert">
          {loadError}
        </p>
      )}

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Serial no</TableHead>
              <TableHead>Model no</TableHead>
              <TableHead>Device ID</TableHead>
              <TableHead>Registered</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {devices.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="h-24 text-center text-muted-foreground">
                  {loading ? "Loading…" : "No devices registered yet."}
                </TableCell>
              </TableRow>
            ) : (
              devices.map((device) => (
                <TableRow key={device.serialNo}>
                  <TableCell className="font-medium">{device.serialNo}</TableCell>
                  <TableCell>
                    <Badge variant="secondary">{device.modelNo}</Badge>
                  </TableCell>
                  <TableCell className="font-mono">{device.deviceId}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {formatRegisteredAt(device.registeredAt)}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Edit ${device.serialNo}`}
                        onClick={() => openEditForm(device)}
                      >
                        <HugeiconsIcon icon={Edit02Icon} strokeWidth={2} />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                        aria-label={`Delete ${device.serialNo}`}
                        onClick={() => askDelete(device)}
                      >
                        <HugeiconsIcon icon={Delete02Icon} strokeWidth={2} />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <DeviceFormDialog
        open={formOpen}
        editing={editing !== null}
        initialValues={
          editing
            ? { serialNo: editing.serialNo, modelNo: editing.modelNo, deviceId: editing.deviceId }
            : EMPTY_FORM
        }
        pending={formPending}
        error={formError}
        onOpenChange={(next) => (next ? setFormOpen(true) : closeForm())}
        onSubmit={(values) => void saveDevice(values)}
      />

      <DeleteDeviceDialog
        open={pendingDelete !== null}
        label={pendingDelete?.serialNo ?? ""}
        serialNo={pendingDelete?.serialNo ?? ""}
        pending={deletePending}
        error={deleteError}
        onOpenChange={(next) => {
          if (!next) closeDeleteDialog();
        }}
        onConfirm={() => void confirmDelete()}
      />
    </section>
  );
}
