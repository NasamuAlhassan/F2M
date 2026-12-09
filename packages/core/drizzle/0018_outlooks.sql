CREATE TABLE "f2m"."crop_calendar" (
	"id" text PRIMARY KEY NOT NULL,
	"zone" text,
	"region_code" text,
	"commodity_id" text,
	"kind" text NOT NULL,
	"month_from" bigint,
	"month_to" bigint,
	"source_title" text NOT NULL,
	"source_url" text NOT NULL,
	"read_on" text NOT NULL,
	"note" text,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "f2m"."outlook_switches" (
	"id" text PRIMARY KEY NOT NULL,
	"commodity_id" text NOT NULL,
	"kind" text NOT NULL,
	"suppressed" boolean DEFAULT true NOT NULL,
	"note" text NOT NULL,
	"reviewer" text NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "f2m"."supply_intentions" (
	"id" text PRIMARY KEY NOT NULL,
	"farmer_id" text NOT NULL,
	"commodity_id" text NOT NULL,
	"region_code" text NOT NULL,
	"expected_kg" double precision DEFAULT 0 NOT NULL,
	"expected_month" text NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "f2m"."crop_calendar" ADD CONSTRAINT "crop_calendar_region_code_regions_code_fk" FOREIGN KEY ("region_code") REFERENCES "f2m"."regions"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."crop_calendar" ADD CONSTRAINT "crop_calendar_commodity_id_commodities_id_fk" FOREIGN KEY ("commodity_id") REFERENCES "f2m"."commodities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."outlook_switches" ADD CONSTRAINT "outlook_switches_commodity_id_commodities_id_fk" FOREIGN KEY ("commodity_id") REFERENCES "f2m"."commodities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."supply_intentions" ADD CONSTRAINT "supply_intentions_farmer_id_farmers_id_fk" FOREIGN KEY ("farmer_id") REFERENCES "f2m"."farmers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."supply_intentions" ADD CONSTRAINT "supply_intentions_commodity_id_commodities_id_fk" FOREIGN KEY ("commodity_id") REFERENCES "f2m"."commodities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."supply_intentions" ADD CONSTRAINT "supply_intentions_region_code_regions_code_fk" FOREIGN KEY ("region_code") REFERENCES "f2m"."regions"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "crop_calendar_commodity_idx" ON "f2m"."crop_calendar" USING btree ("commodity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "outlook_switches_crop_kind_idx" ON "f2m"."outlook_switches" USING btree ("commodity_id","kind");--> statement-breakpoint
CREATE INDEX "supply_intentions_farmer_idx" ON "f2m"."supply_intentions" USING btree ("farmer_id","commodity_id");--> statement-breakpoint
CREATE INDEX "supply_intentions_crop_month_idx" ON "f2m"."supply_intentions" USING btree ("commodity_id","expected_month");