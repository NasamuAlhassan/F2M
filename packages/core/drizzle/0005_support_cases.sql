CREATE TABLE "f2m"."support_case_events" (
	"id" text PRIMARY KEY NOT NULL,
	"case_id" text NOT NULL,
	"actor" text NOT NULL,
	"kind" text NOT NULL,
	"text" text,
	"to_status" text,
	"visible_to_reporter" boolean DEFAULT true NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "f2m"."support_cases" (
	"id" text PRIMARY KEY NOT NULL,
	"reference" text NOT NULL,
	"reporter_kind" text NOT NULL,
	"reporter_id" text NOT NULL,
	"category" text NOT NULL,
	"contract_id" text,
	"channel" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"assignee" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "f2m"."support_case_events" ADD CONSTRAINT "support_case_events_case_id_support_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "f2m"."support_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."support_cases" ADD CONSTRAINT "support_cases_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "f2m"."contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_case_events_case_idx" ON "f2m"."support_case_events" USING btree ("case_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "support_cases_reference_idx" ON "f2m"."support_cases" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "support_cases_reporter_idx" ON "f2m"."support_cases" USING btree ("reporter_kind","reporter_id");--> statement-breakpoint
CREATE INDEX "support_cases_status_idx" ON "f2m"."support_cases" USING btree ("status");