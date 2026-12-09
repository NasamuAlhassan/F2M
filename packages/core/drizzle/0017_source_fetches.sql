CREATE TABLE "f2m"."source_fetches" (
	"source" text PRIMARY KEY NOT NULL,
	"last_run_at" bigint,
	"last_ok_at" bigint,
	"last_rows" bigint,
	"last_data_date" text,
	"last_error" text
);
