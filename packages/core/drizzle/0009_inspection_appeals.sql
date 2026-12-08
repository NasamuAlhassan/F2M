ALTER TABLE "f2m"."inspections" ADD COLUMN "appeal_due_at" bigint;--> statement-breakpoint
CREATE INDEX "inspections_inspector_idx" ON "f2m"."inspections" USING btree ("inspector_id");--> statement-breakpoint
CREATE UNIQUE INDEX "inspections_one_open_idx" ON "f2m"."inspections" USING btree ("contract_id") WHERE status in ('requested', 'assigned');