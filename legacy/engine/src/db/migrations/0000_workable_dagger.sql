CREATE TYPE "public"."exchange" AS ENUM('BINANCE', 'INDODAX');--> statement-breakpoint
CREATE TYPE "public"."order_side" AS ENUM('BUY', 'SELL');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('PENDING', 'PLACED', 'PARTIAL', 'FILLED', 'CANCELLED', 'REJECTED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."position_status" AS ENUM('OPEN', 'PARTIAL', 'EXITING', 'CLOSED', 'FAILED');--> statement-breakpoint
CREATE TABLE "settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"active_capital_pct" numeric(5, 2) NOT NULL,
	"reserve_capital_pct" numeric(5, 2) NOT NULL,
	"min_score" numeric(5, 2) NOT NULL,
	"min_confidence" numeric(5, 2) NOT NULL,
	"daily_stop_loss" numeric(5, 2) NOT NULL,
	"weekly_stop_loss" numeric(5, 2) NOT NULL,
	"monthly_stop_loss" numeric(5, 2) NOT NULL,
	"max_pair_exposure" numeric(5, 2) NOT NULL,
	"max_active_exposure" numeric(5, 2) NOT NULL,
	"max_open_positions" integer NOT NULL,
	"paper_mode" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" serial PRIMARY KEY NOT NULL,
	"exchange" "exchange" NOT NULL,
	"exchange_order_id" text,
	"symbol" text NOT NULL,
	"side" "order_side" NOT NULL,
	"price" numeric(20, 8) NOT NULL,
	"quantity" numeric(20, 8) NOT NULL,
	"filled_quantity" numeric(20, 8) DEFAULT '0' NOT NULL,
	"status" "order_status" DEFAULT 'PENDING' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "positions" (
	"id" serial PRIMARY KEY NOT NULL,
	"exchange" "exchange" NOT NULL,
	"symbol" text NOT NULL,
	"side" "order_side" NOT NULL,
	"entry_price" numeric(20, 8) NOT NULL,
	"exit_price" numeric(20, 8),
	"quantity" numeric(20, 8) NOT NULL,
	"realized_pnl" numeric(20, 8) DEFAULT '0' NOT NULL,
	"unrealized_pnl" numeric(20, 8) DEFAULT '0' NOT NULL,
	"status" "position_status" DEFAULT 'OPEN' NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "balances" (
	"id" serial PRIMARY KEY NOT NULL,
	"exchange" "exchange" NOT NULL,
	"asset" text NOT NULL,
	"available" numeric(20, 8) NOT NULL,
	"locked" numeric(20, 8) NOT NULL,
	"total" numeric(20, 8) NOT NULL,
	"snapshot_time" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_type" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"message" text NOT NULL,
	"metadata_json" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "orders_exchange_order_id_idx" ON "orders" USING btree ("exchange_order_id");--> statement-breakpoint
CREATE INDEX "orders_status_idx" ON "orders" USING btree ("status");--> statement-breakpoint
CREATE INDEX "positions_status_idx" ON "positions" USING btree ("status");--> statement-breakpoint
CREATE INDEX "positions_symbol_idx" ON "positions" USING btree ("symbol");