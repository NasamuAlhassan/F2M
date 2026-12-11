CREATE INDEX "demands_status_region_idx" ON "f2m"."demands" USING btree ("status","region_code");--> statement-breakpoint
CREATE INDEX "ledger_contract_idx" ON "f2m"."ledger_entries" USING btree ("contract_id");--> statement-breakpoint
CREATE INDEX "lots_status_region_idx" ON "f2m"."lots" USING btree ("status","region_code");--> statement-breakpoint
CREATE INDEX "offers_demand_idx" ON "f2m"."offers" USING btree ("demand_id");--> statement-breakpoint
CREATE INDEX "offers_contract_idx" ON "f2m"."offers" USING btree ("contract_id");--> statement-breakpoint
CREATE INDEX "price_obs_dataset_commodity_time_idx" ON "f2m"."price_observations" USING btree ("dataset","commodity_id","observed_at");--> statement-breakpoint
CREATE INDEX "price_obs_time_idx" ON "f2m"."price_observations" USING btree ("observed_at");--> statement-breakpoint
CREATE INDEX "ussd_sessions_phone_idx" ON "f2m"."ussd_sessions" USING btree ("phone");