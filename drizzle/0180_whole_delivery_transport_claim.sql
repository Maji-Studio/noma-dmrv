ALTER TABLE "deliveries" ADD COLUMN "transport_claimed_by_removal_id" uuid;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "transport_reserved_by_submission_id" uuid;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_transport_claimed_by_removal_id_certifier_removals_id_fk" FOREIGN KEY ("transport_claimed_by_removal_id") REFERENCES "public"."certifier_removals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deliveries_transport_claim_idx" ON "deliveries" USING btree ("transport_claimed_by_removal_id");--> statement-breakpoint
CREATE INDEX "deliveries_transport_reservation_idx" ON "deliveries" USING btree ("transport_reserved_by_submission_id");