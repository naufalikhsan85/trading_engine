CREATE TABLE "md_trending" (
	"source" text NOT NULL,
	"ts" bigint NOT NULL,
	"kind" text NOT NULL,
	"rank" integer NOT NULL,
	"symbol" text NOT NULL,
	"name" text NOT NULL,
	"market_cap_rank" integer,
	CONSTRAINT "md_trending_source_ts_kind_rank_pk" PRIMARY KEY("source","ts","kind","rank")
);
--> statement-breakpoint
CREATE INDEX "md_trending_ts_idx" ON "md_trending" USING btree ("ts");