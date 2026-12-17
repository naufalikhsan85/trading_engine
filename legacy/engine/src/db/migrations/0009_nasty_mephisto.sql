ALTER TABLE "orders" ADD COLUMN "client_order_id" text;--> statement-breakpoint
CREATE INDEX "orders_client_order_id_idx" ON "orders" USING btree ("client_order_id");