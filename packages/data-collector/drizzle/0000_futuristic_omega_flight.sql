CREATE TABLE "md_candles" (
	"exchange" text NOT NULL,
	"symbol" text NOT NULL,
	"interval" text NOT NULL,
	"open_time" bigint NOT NULL,
	"open" numeric NOT NULL,
	"high" numeric NOT NULL,
	"low" numeric NOT NULL,
	"close" numeric NOT NULL,
	"volume" numeric NOT NULL,
	"quote_volume" numeric,
	"trades" integer,
	"taker_buy_volume" numeric,
	CONSTRAINT "md_candles_exchange_symbol_interval_open_time_pk" PRIMARY KEY("exchange","symbol","interval","open_time")
);
--> statement-breakpoint
CREATE TABLE "md_orderbook_snapshots" (
	"exchange" text NOT NULL,
	"symbol" text NOT NULL,
	"ts" bigint NOT NULL,
	"bids" jsonb NOT NULL,
	"asks" jsonb NOT NULL,
	"spread_bps" numeric,
	"imbalance" numeric,
	CONSTRAINT "md_orderbook_snapshots_exchange_symbol_ts_pk" PRIMARY KEY("exchange","symbol","ts")
);
--> statement-breakpoint
CREATE TABLE "md_symbols" (
	"exchange" text NOT NULL,
	"symbol" text NOT NULL,
	"base" text NOT NULL,
	"quote" text NOT NULL,
	"status" text NOT NULL,
	"tick_size" numeric,
	"step_size" numeric,
	"min_notional" numeric,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "md_symbols_exchange_symbol_pk" PRIMARY KEY("exchange","symbol")
);
--> statement-breakpoint
CREATE TABLE "md_tickers" (
	"exchange" text NOT NULL,
	"symbol" text NOT NULL,
	"ts" bigint NOT NULL,
	"last" numeric NOT NULL,
	"bid" numeric,
	"ask" numeric,
	"volume_base" numeric NOT NULL,
	"volume_quote" numeric NOT NULL,
	"high" numeric NOT NULL,
	"low" numeric NOT NULL,
	"change_pct" numeric,
	CONSTRAINT "md_tickers_exchange_symbol_ts_pk" PRIMARY KEY("exchange","symbol","ts")
);
--> statement-breakpoint
CREATE TABLE "md_trades" (
	"exchange" text NOT NULL,
	"symbol" text NOT NULL,
	"trade_id" text NOT NULL,
	"ts" bigint NOT NULL,
	"price" numeric NOT NULL,
	"qty" numeric NOT NULL,
	"side" text NOT NULL,
	CONSTRAINT "md_trades_exchange_symbol_trade_id_pk" PRIMARY KEY("exchange","symbol","trade_id")
);
--> statement-breakpoint
CREATE INDEX "md_book_ts_idx" ON "md_orderbook_snapshots" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "md_tickers_ts_idx" ON "md_tickers" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "md_trades_sym_ts_idx" ON "md_trades" USING btree ("exchange","symbol","ts");--> statement-breakpoint
CREATE INDEX "md_trades_ts_idx" ON "md_trades" USING btree ("ts");