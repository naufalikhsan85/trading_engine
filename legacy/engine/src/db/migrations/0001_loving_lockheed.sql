CREATE TABLE "market_snapshots" (
	"id" serial PRIMARY KEY NOT NULL,
	"exchange" "exchange" NOT NULL,
	"symbol" text NOT NULL,
	"bid" numeric(20, 8) NOT NULL,
	"ask" numeric(20, 8) NOT NULL,
	"spread" numeric(20, 8) NOT NULL,
	"volume_24h" numeric(20, 8) NOT NULL,
	"volatility" numeric(20, 8) NOT NULL,
	"bid_depth" numeric(20, 8) NOT NULL,
	"ask_depth" numeric(20, 8) NOT NULL,
	"imbalance" numeric(20, 8) NOT NULL,
	"snapshot_time" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "market_snapshots_symbol_idx" ON "market_snapshots" USING btree ("symbol");