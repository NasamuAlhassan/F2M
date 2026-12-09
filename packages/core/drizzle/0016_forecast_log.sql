CREATE TABLE "f2m"."forecast_log" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"commodity_id" text NOT NULL,
	"region_code" text,
	"method" text NOT NULL,
	"status" text NOT NULL,
	"issued_at" bigint NOT NULL,
	"target_at" bigint NOT NULL,
	"point" bigint,
	"low" bigint,
	"high" bigint,
	"interval_level" double precision,
	"baseline_point" bigint,
	"direction" text,
	"payload" text DEFAULT '{}' NOT NULL,
	"actual" bigint,
	"resolved_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "f2m"."forecast_log" ADD CONSTRAINT "forecast_log_commodity_id_commodities_id_fk" FOREIGN KEY ("commodity_id") REFERENCES "f2m"."commodities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."forecast_log" ADD CONSTRAINT "forecast_log_region_code_regions_code_fk" FOREIGN KEY ("region_code") REFERENCES "f2m"."regions"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "forecast_log_commodity_idx" ON "f2m"."forecast_log" USING btree ("commodity_id","issued_at");--> statement-breakpoint
CREATE INDEX "forecast_log_open_idx" ON "f2m"."forecast_log" USING btree ("resolved_at");