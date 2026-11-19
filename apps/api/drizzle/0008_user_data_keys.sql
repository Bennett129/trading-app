CREATE TABLE "user_data_keys" (
	"user_id" text PRIMARY KEY NOT NULL,
	"encrypted" text NOT NULL,
	"hint" text NOT NULL,
	"feed" text DEFAULT 'iex' NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_data_keys" ADD CONSTRAINT "user_data_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;