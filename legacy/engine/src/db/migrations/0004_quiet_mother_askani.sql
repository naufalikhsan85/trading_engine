CREATE TABLE "portfolio_snapshots" (
	"id" serial PRIMARY KEY NOT NULL,
	"total_equity" numeric(20, 8) NOT NULL,
	"active_capital" numeric(20, 8) NOT NULL,
	"reserve_capital" numeric(20, 8) NOT NULL,
	"realized_pnl" numeric(20, 8) NOT NULL,
	"unrealized_pnl" numeric(20, 8) NOT NULL,
	"snapshot_time" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "portfolio_snapshots_snapshot_time_idx" ON "portfolio_snapshots" USING btree ("snapshot_time");