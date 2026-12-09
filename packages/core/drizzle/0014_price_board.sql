ALTER TABLE "f2m"."price_observations" ADD COLUMN "reporter_key" text;--> statement-breakpoint
ALTER TABLE "f2m"."price_observations" ADD COLUMN "status" text DEFAULT 'accepted' NOT NULL;--> statement-breakpoint
ALTER TABLE "f2m"."price_observations" ADD COLUMN "unit_code" text;