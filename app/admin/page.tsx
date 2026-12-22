import type { Metadata } from "next";
import Link from "next/link";
import { AdminDevices } from "@/components/admin/admin-devices";

export const metadata: Metadata = {
  title: "Admin",
  description: "Add, edit and remove the soil meters known to the system.",
};



export default function Page() {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[0.625rem] font-medium tracking-wide text-muted-foreground uppercase">
            SoilMeter · Admin
          </p>
          <h1 className="font-heading text-xl font-semibold">Devices</h1>
          <p className="mt-1 text-xs/relaxed text-muted-foreground">
            Add, edit and remove the soil meters the system knows about.
          </p>
        </div>
        <Link
          href="/dashboard"
          className="text-xs text-primary underline-offset-4 hover:underline"
        >
          Go to dashboard
        </Link>
      </header>
      <AdminDevices />
    </main>
  );
}
