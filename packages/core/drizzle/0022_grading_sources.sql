ALTER TABLE "f2m"."gradings" ADD COLUMN "photo_ids" text;--> statement-breakpoint
ALTER TABLE "f2m"."gradings" ADD COLUMN "photos_hash" text;--> statement-breakpoint
ALTER TABLE "f2m"."gradings" ADD COLUMN "read_at" bigint;--> statement-breakpoint
ALTER TABLE "f2m"."gradings" ADD COLUMN "reused_from" text;--> statement-breakpoint
CREATE INDEX "gradings_photos_hash_idx" ON "f2m"."gradings" USING btree ("photos_hash");