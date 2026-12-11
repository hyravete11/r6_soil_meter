"use client";

import { useEffect, useRef } from "react";
import { FiX } from "react-icons/fi";

type DeleteDeviceDialogProps = {
  open: boolean;
  label: string;
  serialNo: string;
  pending: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: () => void;
};

/** Confirms that a device — and everything it reported — should be removed. */
export function DeleteDeviceDialog({
  open,
  label,
  serialNo,
  pending,
  error,
  onCancel,
  onConfirm,
}: DeleteDeviceDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) dialog.showModal();
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className="delete-device-dialog"
      aria-labelledby="delete-device-title"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <div className="device-dialog-heading">
        <div>
          <p className="eyebrow">Delete device</p>
          <h2 id="delete-device-title">Delete “{label}”?</h2>
        </div>
        <button
          type="button"
          className="device-modal-close"
          aria-label="Close delete confirmation"
          onClick={onCancel}
          disabled={pending}
          autoFocus
        >
          <FiX aria-hidden="true" />
        </button>
      </div>
      <p className="muted-copy">
        Serial no <strong>{serialNo}</strong>. This removes the device, its field details and every
        reading it sent. This cannot be undone.
      </p>
      <div className="device-form-actions">
        <button type="button" className="secondary-button" onClick={onCancel} disabled={pending}>
          Cancel
        </button>
        <button type="button" className="danger-button" onClick={onConfirm} disabled={pending}>
          {pending ? "Deleting…" : "Delete device"}
        </button>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </dialog>
  );
}
