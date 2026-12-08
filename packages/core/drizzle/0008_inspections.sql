CREATE TABLE "f2m"."inspections" (
	"id" text PRIMARY KEY NOT NULL,
	"contract_id" text NOT NULL,
	"requested_by_kind" text NOT NULL,
	"requested_by_id" text NOT NULL,
	"channel" text NOT NULL,
	"reason" text,
	"status" text DEFAULT 'requested' NOT NULL,
	"inspector_id" text,
	"due_at" bigint NOT NULL,
	"completed_at" bigint,
	"grade_band" text,
	"measured_kg" double precision,
	"moisture_percent" double precision,
	"sample_note" text,
	"observations" text,
	"applied_as_grade" boolean DEFAULT false NOT NULL,
	"cancel_reason" text,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "f2m"."inspectors" (
	"id" text PRIMARY KEY NOT NULL,
	"auth_user_id" text NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"region_code" text NOT NULL,
	"credentials" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"added_by" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "f2m"."inspections" ADD CONSTRAINT "inspections_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "f2m"."contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."inspections" ADD CONSTRAINT "inspections_inspector_id_inspectors_id_fk" FOREIGN KEY ("inspector_id") REFERENCES "f2m"."inspectors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inspections_contract_idx" ON "f2m"."inspections" USING btree ("contract_id");--> statement-breakpoint
CREATE INDEX "inspections_status_idx" ON "f2m"."inspections" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "inspectors_auth_user_idx" ON "f2m"."inspectors" USING btree ("auth_user_id");