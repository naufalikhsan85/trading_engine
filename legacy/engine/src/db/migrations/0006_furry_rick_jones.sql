CREATE TABLE "fills" (
	"id" serial PRIMARY KEY NOT NULL,
	"exchange" "exchange" NOT NULL,
	"exchange_trade_id" text,
	"order_id" integer NOT NULL,
	"symbol" text NOT NULL,
	"side" "order_side" NOT NULL,
	"price" numeric(20, 8) NOT NULL,
	"quantity" numeric(20, 8) NOT NULL,
	"fee" numeric(20, 8) DEFAULT '0' NOT NULL,
	"fee_asset" text NOT NULL,
	"executed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "position_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"position_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"message" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trade_journal" (
	"id" serial PRIMARY KEY NOT NULL,
	"position_id" integer NOT NULL,
	"exchange" "exchange" NOT NULL,
	"symbol" text NOT NULL,
	"opportunity_score" numeric(5, 2) NOT NULL,
	"safety_score" numeric(5, 2) NOT NULL,
	"confidence_score" numeric(5, 2) NOT NULL,
	"reason_json" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "metadata_json" jsonb;--> statement-breakpoint
CREATE INDEX "fills_order_id_idx" ON "fills" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "position_events_position_id_idx" ON "position_events" USING btree ("position_id");--> statement-breakpoint
CREATE INDEX "trade_journal_position_id_idx" ON "trade_journal" USING btree ("position_id");