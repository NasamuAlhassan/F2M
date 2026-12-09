CREATE TABLE "f2m"."flag_events" (
	"id" text PRIMARY KEY NOT NULL,
	"flag_id" text NOT NULL,
	"at" bigint NOT NULL,
	"kind" text NOT NULL,
	"to_status" text,
	"note" text,
	"reviewer" text
);
--> statement-breakpoint
CREATE TABLE "f2m"."risk_flags" (
	"id" text PRIMARY KEY NOT NULL,
	"rule" text NOT NULL,
	"category" text NOT NULL,
	"severity" text NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"sentence" text NOT NULL,
	"evidence" text DEFAULT '{}' NOT NULL,
	"minimum_evidence" text DEFAULT '{}' NOT NULL,
	"found" text DEFAULT '{}' NOT NULL,
	"harmless_explanations" text DEFAULT '[]' NOT NULL,
	"money_at_stake" bigint,
	"suggested_actions" text DEFAULT '[]' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"shadow" boolean DEFAULT true NOT NULL,
	"dedupe_key" text NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	"closed_at" bigint
);
--> statement-breakpoint
ALTER TABLE "f2m"."contracts" ADD COLUMN "ended_by" text;--> statement-breakpoint
ALTER TABLE "f2m"."contracts" ADD COLUMN "end_reason_key" text;--> statement-breakpoint
ALTER TABLE "f2m"."lots" ADD COLUMN "client_key" text;--> statement-breakpoint
ALTER TABLE "f2m"."flag_events" ADD CONSTRAINT "flag_events_flag_id_risk_flags_id_fk" FOREIGN KEY ("flag_id") REFERENCES "f2m"."risk_flags"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "flag_events_flag_idx" ON "f2m"."flag_events" USING btree ("flag_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "risk_flags_dedupe_idx" ON "f2m"."risk_flags" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "risk_flags_status_idx" ON "f2m"."risk_flags" USING btree ("status","shadow");--> statement-breakpoint
CREATE INDEX "risk_flags_subject_idx" ON "f2m"."risk_flags" USING btree ("subject_kind","subject_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lots_farmer_client_key_idx" ON "f2m"."lots" USING btree ("farmer_id","client_key") WHERE client_key is not null;