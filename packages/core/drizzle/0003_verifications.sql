CREATE TABLE "f2m"."verifications" (
	"id" text PRIMARY KEY NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"level" text NOT NULL,
	"checks" text DEFAULT '[]' NOT NULL,
	"note" text,
	"reviewed_by" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "verifications_subject_idx" ON "f2m"."verifications" USING btree ("subject_kind","subject_id","created_at");