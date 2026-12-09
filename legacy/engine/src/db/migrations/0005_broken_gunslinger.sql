CREATE TYPE "public"."system_event_level" AS ENUM('INFO', 'WARNING', 'ERROR', 'CRITICAL');--> statement-breakpoint
CREATE TABLE "daily_pnl" (
	"id" serial PRIMARY KEY NOT NULL,
	"date" date NOT NULL,
	"realized_pnl" numeric(20, 8) NOT NULL,
	"unrealized_pnl" numeric(20, 8) NOT NULL,
	"equity" numeric(20, 8) NOT NULL,
	"return_pct" numeric(10, 4) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "daily_pnl_date_unique" UNIQUE("date")
);
--> statement-breakpoint
CREATE TABLE "monthly_pnl" (
	"id" serial PRIMARY KEY NOT NULL,
	"year" integer NOT NULL,
	"month" integer NOT NULL,
	"realized_pnl" numeric(20, 8) NOT NULL,
	"return_pct" numeric(10, 4) NOT NULL,
	"drawdown_pct" numeric(10, 4) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monthly_pnl_year_month_unique" UNIQUE("year","month")
);
--> statement-breakpoint
CREATE TABLE "bot_state" (
	"id" serial PRIMARY KEY NOT NULL,
	"is_paused" boolean DEFAULT false NOT NULL,
	"pause_reason" text,
	"kill_switch_triggered" boolean DEFAULT false NOT NULL,
	"consecutive_losses" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "system_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"level" "system_event_level" NOT NULL,
	"source" text NOT NULL,
	"message" text NOT NULL,
	"metadata_json" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "system_events_created_at_idx" ON "system_events" USING btree ("created_at");