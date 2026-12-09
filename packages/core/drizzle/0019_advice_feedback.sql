CREATE TABLE "f2m"."advice_feedback" (
	"id" text PRIMARY KEY NOT NULL,
	"rule_id" text NOT NULL,
	"rule_version" integer NOT NULL,
	"role" text NOT NULL,
	"rating" text NOT NULL,
	"note" text,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "f2m"."advice_switches" (
	"rule_id" text PRIMARY KEY NOT NULL,
	"suppressed" boolean DEFAULT true NOT NULL,
	"note" text NOT NULL,
	"reviewer" text NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "advice_feedback_rule_idx" ON "f2m"."advice_feedback" USING btree ("rule_id","rating");