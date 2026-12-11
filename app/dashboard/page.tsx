import type { Metadata } from "next";
import { Suspense } from "react";
import { DashboardClient } from "@/components/dashboard/dashboard-client";
import "./dashboard.css";

export const metadata: Metadata = {
  title: "Dashboard | SoilMeter V1",
  description: "Live soil moisture readings reported by your IoT sensors.",
};

export default function Page() {
  return (
    <Suspense fallback={<DashboardFallback />}>
      <DashboardClient />
    </Suspense>
  );
}

function DashboardFallback() {
  return (
    <main className="dashboard-shell">
      <div className="dashboard-container">
        <p className="muted-copy">Loading dashboard…</p>
      </div>
    </main>
  );
}
