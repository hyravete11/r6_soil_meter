"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type DeviceFormValues = {
  serialNo: string;
  modelNo: string;
  deviceId: string;
};

type DeviceFormDialogProps = {
  open: boolean;
  editing: boolean;
  initialValues: DeviceFormValues;
  pending: boolean;
  error: string;
  onOpenChange: (open: boolean) => void;
  onSubmit: (values: DeviceFormValues) => void;
};

/** Add a new meter, or correct the model number / IMEI of one already registered. */
export function DeviceFormDialog({
  open,
  editing,
  initialValues,
  pending,
  error,
  onOpenChange,
  onSubmit,
}: DeviceFormDialogProps) {
  const [values, setValues] = useState(initialValues);
  const [wasOpen, setWasOpen] = useState(false);

  // Seed the fields from the selected device every time the dialog opens.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setValues(initialValues);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit({
      serialNo: values.serialNo.trim(),
      modelNo: values.modelNo.trim(),
      deviceId: values.deviceId.trim(),
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing ? "Edit device" : "Add device"}</DialogTitle>
          <DialogDescription>
            {editing
              ? "Correct the model number or IMEI for this serial number."
              : "Register a meter by its serial number, model number and IMEI."}
          </DialogDescription>
        </DialogHeader>

        <form className="grid gap-3" onSubmit={handleSubmit}>
          <div className="grid gap-1.5">
            <Label htmlFor="admin-serialNo">Serial no</Label>
            <Input
              id="admin-serialNo"
              value={values.serialNo}
              onChange={(event) =>
                setValues((current) => ({ ...current, serialNo: event.target.value }))
              }
              maxLength={100}
              required
              readOnly={editing}
              aria-readonly={editing}
              placeholder="R6L-SMS1-0001"
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="admin-modelNo">Model no</Label>
            <Input
              id="admin-modelNo"
              value={values.modelNo}
              onChange={(event) =>
                setValues((current) => ({ ...current, modelNo: event.target.value }))
              }
              maxLength={100}
              required
              placeholder="R6L-SMS1-V1.0"
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="admin-deviceId">Device ID (IMEI)</Label>
            <Input
              id="admin-deviceId"
              value={values.deviceId}
              onChange={(event) =>
                setValues((current) => ({ ...current, deviceId: event.target.value }))
              }
              maxLength={15}
              inputMode="numeric"
              required
              placeholder="861234567890126"
            />
          </div>

          {error && (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {editing ? (pending ? "Saving…" : "Save changes") : pending ? "Adding…" : "Add device"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
