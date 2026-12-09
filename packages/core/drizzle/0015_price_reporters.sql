CREATE TABLE "f2m"."price_reporter_events" (
	"id" text PRIMARY KEY NOT NULL,
	"reporter_id" text,
	"observation_id" text,
	"action" text NOT NULL,
	"actor" text NOT NULL,
	"note" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "f2m"."price_reporters" (
	"id" text PRIMARY KEY NOT NULL,
	"auth_user_id" text,
	"phone" text NOT NULL,
	"name" text NOT NULL,
	"region_code" text NOT NULL,
	"kind" text NOT NULL,
	"ramp_start" bigint NOT NULL,
	"reliability" double precision DEFAULT 0.5 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"added_by" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "f2m"."price_reporter_events" ADD CONSTRAINT "price_reporter_events_reporter_id_price_reporters_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "f2m"."price_reporters"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."price_reporter_events" ADD CONSTRAINT "price_reporter_events_observation_id_price_observations_id_fk" FOREIGN KEY ("observation_id") REFERENCES "f2m"."price_observations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."price_reporters" ADD CONSTRAINT "price_reporters_region_code_regions_code_fk" FOREIGN KEY ("region_code") REFERENCES "f2m"."regions"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "price_reporter_events_reporter_idx" ON "f2m"."price_reporter_events" USING btree ("reporter_id");--> statement-breakpoint
CREATE UNIQUE INDEX "price_reporters_phone_idx" ON "f2m"."price_reporters" USING btree ("phone");--> statement-breakpoint
CREATE UNIQUE INDEX "price_reporters_auth_user_idx" ON "f2m"."price_reporters" USING btree ("auth_user_id");