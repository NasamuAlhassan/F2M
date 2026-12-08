CREATE TABLE "f2m"."consents" (
	"id" text PRIMARY KEY NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"version" text NOT NULL,
	"channel" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "f2m"."deletion_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"channel" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"decided_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "consents_subject_idx" ON "f2m"."consents" USING btree ("subject_kind","subject_id");--> statement-breakpoint
CREATE INDEX "deletion_requests_subject_idx" ON "f2m"."deletion_requests" USING btree ("subject_kind","subject_id");--> statement-breakpoint
CREATE INDEX "deletion_requests_status_idx" ON "f2m"."deletion_requests" USING btree ("status");