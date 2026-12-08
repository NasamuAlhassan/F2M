CREATE TABLE "f2m"."driver_strikes" (
	"id" text PRIMARY KEY NOT NULL,
	"driver_id" text NOT NULL,
	"job_id" text NOT NULL,
	"kind" text NOT NULL,
	"waived_at" bigint,
	"waived_by" text,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "f2m"."driver_strikes" ADD CONSTRAINT "driver_strikes_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "f2m"."drivers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "f2m"."driver_strikes" ADD CONSTRAINT "driver_strikes_job_id_delivery_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "f2m"."delivery_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "driver_strikes_driver_idx" ON "f2m"."driver_strikes" USING btree ("driver_id");