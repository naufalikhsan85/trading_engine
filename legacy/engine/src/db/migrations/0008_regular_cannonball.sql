CREATE TYPE "public"."trading_mode" AS ENUM('PAPER', 'LIVE');--> statement-breakpoint
ALTER TABLE "daily_pnl" DROP CONSTRAINT "daily_pnl_date_unique";--> statement-breakpoint
ALTER TABLE "monthly_pnl" DROP CONSTRAINT "monthly_pnl_year_month_unique";--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "mode" "trading_mode" DEFAULT 'PAPER' NOT NULL;--> statement-breakpoint
ALTER TABLE "positions" ADD COLUMN "mode" "trading_mode" DEFAULT 'PAPER' NOT NULL;--> statement-breakpoint
ALTER TABLE "portfolio_snapshots" ADD COLUMN "mode" "trading_mode" DEFAULT 'PAPER' NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_pnl" ADD COLUMN "mode" "trading_mode" DEFAULT 'PAPER' NOT NULL;--> statement-breakpoint
ALTER TABLE "monthly_pnl" ADD COLUMN "mode" "trading_mode" DEFAULT 'PAPER' NOT NULL;--> statement-breakpoint
ALTER TABLE "fills" ADD COLUMN "mode" "trading_mode" DEFAULT 'PAPER' NOT NULL;--> statement-breakpoint
ALTER TABLE "trade_journal" ADD COLUMN "mode" "trading_mode" DEFAULT 'PAPER' NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_pnl" ADD CONSTRAINT "daily_pnl_mode_date_unique" UNIQUE("mode","date");--> statement-breakpoint
ALTER TABLE "monthly_pnl" ADD CONSTRAINT "monthly_pnl_mode_year_month_unique" UNIQUE("mode","year","month");