CREATE TYPE "public"."exchange_health_status" AS ENUM('HEALTHY', 'DEGRADED', 'OFFLINE');--> statement-breakpoint
CREATE TYPE "public"."reconciliation_status" AS ENUM('SUCCESS', 'WARNING', 'FAILED');--> statement-breakpoint
CREATE TABLE "exchange_health" (
	"id" serial PRIMARY KEY NOT NULL,
	"exchange" "exchange" NOT NULL,
	"status" "exchange_health_status" NOT NULL,
	"latency_ms" integer,
	"last_success" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reconciliation_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"exchange" "exchange" NOT NULL,
	"status" "reconciliation_status" NOT NULL,
	"details" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "exchange_health_exchange_idx" ON "exchange_health" USING btree ("exchange");--> statement-breakpoint
CREATE INDEX "reconciliation_logs_exchange_idx" ON "reconciliation_logs" USING btree ("exchange");