CREATE TABLE "device_fields" (
	"serialNo" varchar(100) PRIMARY KEY,
	"deviceId" varchar(15) NOT NULL,
	"fieldName" varchar(120) NOT NULL,
	"cropType" varchar(80) NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "devices" (
	"serialNo" varchar(100) PRIMARY KEY,
	"modelNo" varchar(100) NOT NULL,
	"deviceId" varchar(15) NOT NULL UNIQUE,
	"registeredAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "read_requests" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "read_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"serialNo" varchar(100) NOT NULL,
	"requestedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"fulfilledAt" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "readings" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "readings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"serialNo" varchar(100) NOT NULL,
	"moisture" real NOT NULL,
	"battery" real NOT NULL,
	"battery_voltage" real NOT NULL,
	"message" text,
	"recordedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "device_fields" ADD CONSTRAINT "device_fields_serialNo_devices_serialNo_fkey" FOREIGN KEY ("serialNo") REFERENCES "devices"("serialNo") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "read_requests" ADD CONSTRAINT "read_requests_serialNo_devices_serialNo_fkey" FOREIGN KEY ("serialNo") REFERENCES "devices"("serialNo") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "readings" ADD CONSTRAINT "readings_serialNo_devices_serialNo_fkey" FOREIGN KEY ("serialNo") REFERENCES "devices"("serialNo");