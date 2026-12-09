CREATE TABLE "rankings" (
	"id" serial PRIMARY KEY NOT NULL,
	"exchange" "exchange" NOT NULL,
	"symbol" text NOT NULL,
	"opportunity_score" numeric(5, 2) NOT NULL,
	"safety_score" numeric(5, 2) NOT NULL,
	"confidence_score" numeric(5, 2) NOT NULL,
	"final_score" numeric(5, 2) NOT NULL,
	"rank" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "rankings_created_at_idx" ON "rankings" USING btree ("created_at");