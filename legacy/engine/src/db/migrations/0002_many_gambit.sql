CREATE TABLE "opportunities" (
	"id" serial PRIMARY KEY NOT NULL,
	"exchange" "exchange" NOT NULL,
	"symbol" text NOT NULL,
	"spread_score" numeric(5, 2) NOT NULL,
	"liquidity_score" numeric(5, 2) NOT NULL,
	"volatility_score" numeric(5, 2) NOT NULL,
	"momentum_score" numeric(5, 2) NOT NULL,
	"depth_score" numeric(5, 2) NOT NULL,
	"fill_probability" numeric(5, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "opportunities_created_at_idx" ON "opportunities" USING btree ("created_at");