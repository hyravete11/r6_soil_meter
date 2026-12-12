"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type DeleteDeviceDialogProps = {
  open: boolean;
  label: string;
  serialNo: string;
  pending: boolean;
  error: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
};

/** Confirms that a device — and everything it reported — should be removed. */
export function DeleteDeviceDialog({
  open,
  label,
  serialNo,
  pending,
  error,
  onOpenChange,
  onConfirm,
}: DeleteDeviceDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete “{label}”?</DialogTitle>
          <DialogDescription>
            Serial no <span className="font-medium text-foreground">{serialNo}</span>. This removes
            the device, its field details and every reading it sent. This cannot be undone.
          </DialogDescription>
        </DialogHeader>

        {error && (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={onConfirm} disabled={pending}>
            {pending ? "Deleting…" : "Delete device"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
