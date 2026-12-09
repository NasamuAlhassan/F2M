CREATE TABLE "f2m"."organisation_members" (
	"id" text PRIMARY KEY NOT NULL,
	"organisation_id" text NOT NULL,
	"farmer_id" text NOT NULL,
	"status" text DEFAULT 'invited' NOT NULL,
	"invited_at" bigint NOT NULL,
	"answered_at" bigint,
	"answer_channel" text,
	"ended_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "f2m"."organisations" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"region_code" text NOT NULL,
	"community" text,
	"representative_farmer_id" text NOT NULL,
	"verified_at" bigint,
	"verified_by" text,
	"closed_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "f2m"."demands" ADD COLUMN "combined_min_kg" double precision;--> statement-breakpoint
ALTER TABLE "f2m"."demands" ADD COLUMN "combined_ready_at" bigint;--> statement-breakpoint
ALTER TABLE "f2m"."demands" ADD COLUMN "combined_confirmed_at" bigint;--> statement-breakpoint
ALTER TABLE "f2m"."offers" ADD COLUMN "organisation_id" text;--> statement-breakpoint
ALTER TABLE "f2m"."organisation_members" ADD CONSTRAINT "organisation_members_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "f2m"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."organisation_members" ADD CONSTRAINT "organisation_members_farmer_id_farmers_id_fk" FOREIGN KEY ("farmer_id") REFERENCES "f2m"."farmers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."organisations" ADD CONSTRAINT "organisations_region_code_regions_code_fk" FOREIGN KEY ("region_code") REFERENCES "f2m"."regions"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."organisations" ADD CONSTRAINT "organisations_representative_farmer_id_farmers_id_fk" FOREIGN KEY ("representative_farmer_id") REFERENCES "f2m"."farmers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "organisation_members_farmer_idx" ON "f2m"."organisation_members" USING btree ("farmer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "organisation_members_open_idx" ON "f2m"."organisation_members" USING btree ("organisation_id","farmer_id") WHERE status in ('invited', 'active');--> statement-breakpoint
CREATE INDEX "organisations_representative_idx" ON "f2m"."organisations" USING btree ("representative_farmer_id");--> statement-breakpoint
ALTER TABLE "f2m"."offers" ADD CONSTRAINT "offers_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "f2m"."organisations"("id") ON DELETE no action ON UPDATE no action;