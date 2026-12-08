ALTER TABLE "f2m"."delivery_jobs" ADD COLUMN "driver_lat" double precision;--> statement-breakpoint
ALTER TABLE "f2m"."delivery_jobs" ADD COLUMN "driver_lng" double precision;--> statement-breakpoint
ALTER TABLE "f2m"."delivery_jobs" ADD COLUMN "driver_seen_at" bigint;