CREATE TYPE "public"."order_class" AS ENUM('simple', 'bracket', 'oco');--> statement-breakpoint
ALTER TYPE "public"."order_status" ADD VALUE 'held' BEFORE 'open';--> statement-breakpoint
ALTER TYPE "public"."order_type" ADD VALUE 'stop';--> statement-breakpoint
ALTER TYPE "public"."order_type" ADD VALUE 'stop_limit';--> statement-breakpoint
ALTER TYPE "public"."order_type" ADD VALUE 'trailing_stop';--> statement-breakpoint
CREATE TABLE "corporate_action_applications" (
	"account_id" uuid NOT NULL,
	"action_id" text NOT NULL,
	"kind" text NOT NULL,
	"symbol" text NOT NULL,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "corporate_action_applications_account_id_action_id_pk" PRIMARY KEY("account_id","action_id")
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "order_class" "order_class" DEFAULT 'simple' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "stop_price" numeric(20, 4);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "trail_percent" numeric(10, 4);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "trail_price" numeric(20, 4);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "watermark" numeric(20, 4);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "oco_group" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "triggered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "activated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "corporate_action_applications" ADD CONSTRAINT "corporate_action_applications_account_id_paper_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."paper_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_parent_id_orders_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_parent_idx" ON "orders" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "orders_oco_group_idx" ON "orders" USING btree ("oco_group");