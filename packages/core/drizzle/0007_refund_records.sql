CREATE TABLE "f2m"."refund_records" (
	"id" text PRIMARY KEY NOT NULL,
	"contract_id" text NOT NULL,
	"buyer_id" text NOT NULL,
	"amount" bigint NOT NULL,
	"reference" text NOT NULL,
	"note" text,
	"recorded_by" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "f2m"."refund_records" ADD CONSTRAINT "refund_records_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "f2m"."contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."refund_records" ADD CONSTRAINT "refund_records_buyer_id_buyers_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "f2m"."buyers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "refund_records_contract_idx" ON "f2m"."refund_records" USING btree ("contract_id");