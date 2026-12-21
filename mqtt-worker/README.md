# mqtt-worker

Standalone Mosquitto MQTT worker for the **SoilMeter M1** project.

This package is intentionally **separate from the Next.js application**. It runs
as its own Node.js process so the existing Vercel + Neon deployment keeps
working exactly as it does today.

> **Status: placeholder only.** No MQTT connection, database writes or control
> commands are implemented yet. This folder currently contains only the
> structure and basic placeholder files.

## Purpose

The worker will eventually:

1. Connect to the Mosquitto broker.
2. Subscribe to the device telemetry topic(s).
3. Validate incoming readings and persist them to the existing Neon database
   (no schema changes).
4. Publish control commands (for example "read now") back to devices.

## Structure

```
mqtt-worker/
├── src/
│   └── index.ts     # Worker entry point (placeholder)
├── .env.example     # Example environment variables (no real secrets)
├── package.json     # Independent package manifest
├── tsconfig.json    # TypeScript config for the worker
└── README.md        # This file
```

## Getting started (once implemented)

Dependencies are intentionally **not installed yet**. When the MQTT integration
is built, add an MQTT client and database driver here, then:

```bash
# from the mqtt-worker folder
cp .env.example .env   # then fill in real values
npm install
npm run dev            # tsx watch src/index.ts
npm run build          # tsc -p tsconfig.json
npm start              # node dist/index.js
```

## Boundaries

- Does **not** modify the Next.js app, its API routes or the existing DB schema.
- Does **not** modify the existing firmware.
- Never commit real credentials or connection strings.
