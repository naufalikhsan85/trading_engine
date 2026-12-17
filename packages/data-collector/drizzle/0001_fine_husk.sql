CREATE TABLE "md_fx_rates" (
	"source" text NOT NULL,
	"pair" text NOT NULL,
	"ts" bigint NOT NULL,
	"rate" numeric NOT NULL,
	CONSTRAINT "md_fx_rates_source_pair_ts_pk" PRIMARY KEY("source","pair","ts")
);
--> statement-breakpoint
CREATE INDEX "md_fx_ts_idx" ON "md_fx_rates" USING btree ("ts");