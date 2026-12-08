CREATE TABLE "f2m"."ratings" (
	"id" text PRIMARY KEY NOT NULL,
	"contract_id" text NOT NULL,
	"rater_kind" text NOT NULL,
	"rater_id" text NOT NULL,
	"ratee_kind" text NOT NULL,
	"ratee_id" text NOT NULL,
	"stars" integer NOT NULL,
	"comment" text,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "f2m"."ratings" ADD CONSTRAINT "ratings_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "f2m"."contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ratings_once_idx" ON "f2m"."ratings" USING btree ("contract_id","rater_kind","rater_id","ratee_kind","ratee_id");--> statement-breakpoint
CREATE INDEX "ratings_ratee_idx" ON "f2m"."ratings" USING btree ("ratee_kind","ratee_id");