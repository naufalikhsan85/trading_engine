CREATE TABLE "md_funding_rates" (
	"exchange" text NOT NULL,
	"symbol" text NOT NULL,
	"ts" bigint NOT NULL,
	"rate" numeric NOT NULL,
	CONSTRAINT "md_funding_rates_exchange_symbol_ts_pk" PRIMARY KEY("exchange","symbol","ts")
);
--> statement-breakpoint
CREATE INDEX "md_funding_ts_idx" ON "md_funding_rates" USING btree ("ts");