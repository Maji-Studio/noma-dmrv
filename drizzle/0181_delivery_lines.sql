CREATE TABLE "delivery_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"organization_id" text NOT NULL,
	"delivery_id" uuid NOT NULL,
	"customer_location_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"storage_location_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"delivered_wet_mass_kg" numeric(14, 3) NOT NULL,
	"moisture_content_percent" numeric(9, 6),
	"mass_dry_kg" numeric(14, 3),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_lines_delivery_order_unique" UNIQUE("delivery_id","order_id"),
	CONSTRAINT "delivery_lines_id_org_unique" UNIQUE("id","organization_id"),
	CONSTRAINT "delivery_lines_mass_dry_non_negative" CHECK ("delivery_lines"."mass_dry_kg" is null or "delivery_lines"."mass_dry_kg" >= 0),
	CONSTRAINT "delivery_lines_delivered_wet_mass_non_negative" CHECK ("delivery_lines"."delivered_wet_mass_kg" is null or "delivery_lines"."delivered_wet_mass_kg" >= 0),
	CONSTRAINT "delivery_lines_mass_dry_lte_wet_mass" CHECK ("delivery_lines"."mass_dry_kg" is null or "delivery_lines"."delivered_wet_mass_kg" is null or "delivery_lines"."mass_dry_kg" <= "delivery_lines"."delivered_wet_mass_kg")
);
--> statement-breakpoint
ALTER TABLE deliveries ADD COLUMN customer_location_id uuid;
--> statement-breakpoint
UPDATE deliveries d SET customer_location_id = o.customer_location_id
FROM orders o WHERE o.id = d.order_id AND o.organization_id = d.organization_id;
--> statement-breakpoint
ALTER TABLE deliveries ALTER COLUMN customer_location_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_id_location_org_unique" UNIQUE("id","customer_location_id","organization_id");
--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_id_location_org_unique" UNIQUE("id","customer_location_id","organization_id");
--> statement-breakpoint
-- Each existing trip becomes a single order withdrawal in delivery_lines.
INSERT INTO delivery_lines (id, organization_id, delivery_id, customer_location_id, order_id,
  storage_location_id, position, delivered_wet_mass_kg, moisture_content_percent, mass_dry_kg, created_at, updated_at)
SELECT gen_random_uuid(), organization_id, id, customer_location_id, order_id,
  storage_location_id, 0, delivered_wet_mass_kg, moisture_content_percent, mass_dry_kg, created_at, updated_at
FROM deliveries;
--> statement-breakpoint
ALTER TABLE applications ADD COLUMN delivery_line_id uuid;
--> statement-breakpoint
UPDATE applications target SET delivery_line_id = line.id
FROM delivery_lines line
WHERE target.delivery_id = line.delivery_id AND target.organization_id = line.organization_id;
--> statement-breakpoint
ALTER TABLE applications ALTER COLUMN delivery_line_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE application_output_allocations ADD COLUMN delivery_line_id uuid;
--> statement-breakpoint
UPDATE application_output_allocations target SET delivery_line_id = line.id
FROM delivery_lines line
WHERE target.delivery_id = line.delivery_id AND target.organization_id = line.organization_id;
--> statement-breakpoint
ALTER TABLE application_output_allocations ALTER COLUMN delivery_line_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE output_stock_allocations ADD COLUMN delivery_line_id uuid;
--> statement-breakpoint
UPDATE output_stock_allocations target SET delivery_line_id = line.id
FROM delivery_lines line
WHERE target.delivery_id = line.delivery_id AND target.organization_id = line.organization_id;
--> statement-breakpoint
ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_mass_dry_non_negative";
--> statement-breakpoint
ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_delivered_wet_mass_non_negative";
--> statement-breakpoint
ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_mass_dry_lte_wet_mass";
--> statement-breakpoint
ALTER TABLE "output_stock_allocations" DROP CONSTRAINT "output_stock_allocations_delivery_wet_required";
--> statement-breakpoint
ALTER TABLE "application_output_allocations" DROP CONSTRAINT "application_output_allocations_delivery_id_organization_id_deliveries_id_organization_id_fk";
--> statement-breakpoint
ALTER TABLE "applications" DROP CONSTRAINT "applications_delivery_id_organization_id_deliveries_id_organization_id_fk";
--> statement-breakpoint
ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_storage_location_id_storage_locations_id_fk";
--> statement-breakpoint
ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_biochar_storage_inventory_id_biochar_storage_inventory_id_fk";
--> statement-breakpoint
ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_order_id_organization_id_orders_id_organization_id_fk";
--> statement-breakpoint
ALTER TABLE "output_stock_allocations" DROP CONSTRAINT "output_stock_allocations_delivery_id_organization_id_deliveries_id_organization_id_fk";
--> statement-breakpoint
DROP INDEX "application_output_allocations_org_delivery_idx";
--> statement-breakpoint
DROP INDEX "applications_organization_id_delivery_id_application_date_idx";
--> statement-breakpoint
DROP INDEX "deliveries_organization_id_order_id_delivery_date_idx";
--> statement-breakpoint
DROP INDEX "output_stock_allocations_org_delivery_idx";
--> statement-breakpoint
ALTER TABLE "delivery_lines" ADD CONSTRAINT "delivery_lines_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_lines" ADD CONSTRAINT "delivery_lines_delivery_location_org_fk" FOREIGN KEY ("delivery_id","customer_location_id","organization_id") REFERENCES "public"."deliveries"("id","customer_location_id","organization_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_lines" ADD CONSTRAINT "delivery_lines_order_location_org_fk" FOREIGN KEY ("order_id","customer_location_id","organization_id") REFERENCES "public"."orders"("id","customer_location_id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_lines" ADD CONSTRAINT "delivery_lines_bin_org_fk" FOREIGN KEY ("storage_location_id","organization_id") REFERENCES "public"."storage_locations"("id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "application_output_allocations" ADD CONSTRAINT "application_output_allocations_delivery_line_id_organization_id_delivery_lines_id_organization_id_fk" FOREIGN KEY ("delivery_line_id","organization_id") REFERENCES "public"."delivery_lines"("id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_delivery_line_id_organization_id_delivery_lines_id_organization_id_fk" FOREIGN KEY ("delivery_line_id","organization_id") REFERENCES "public"."delivery_lines"("id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_location_org_fk" FOREIGN KEY ("customer_location_id","organization_id") REFERENCES "public"."customer_locations"("id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "output_stock_allocations" ADD CONSTRAINT "output_stock_allocations_delivery_line_id_organization_id_delivery_lines_id_organization_id_fk" FOREIGN KEY ("delivery_line_id","organization_id") REFERENCES "public"."delivery_lines"("id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "output_stock_allocations" ADD CONSTRAINT "output_stock_allocations_delivery_line_wet_required" CHECK ("output_stock_allocations"."delivery_line_id" is null or "output_stock_allocations"."wet_mass_kg" is not null);
--> statement-breakpoint
CREATE INDEX "delivery_lines_org_order_idx" ON "delivery_lines" USING btree ("organization_id","order_id");
--> statement-breakpoint
CREATE INDEX "delivery_lines_org_delivery_idx" ON "delivery_lines" USING btree ("organization_id","delivery_id");
--> statement-breakpoint
CREATE INDEX "application_output_allocations_org_delivery_line_idx" ON "application_output_allocations" USING btree ("organization_id","delivery_line_id");
--> statement-breakpoint
CREATE INDEX "applications_org_delivery_line_date_idx" ON "applications" USING btree ("organization_id","delivery_line_id","application_date");
--> statement-breakpoint
CREATE INDEX "deliveries_org_location_delivery_date_idx" ON "deliveries" USING btree ("organization_id","customer_location_id","delivery_date");
--> statement-breakpoint
CREATE INDEX "output_stock_allocations_org_delivery_line_idx" ON "output_stock_allocations" USING btree ("organization_id","delivery_line_id");
--> statement-breakpoint
ALTER TABLE "application_output_allocations" DROP COLUMN "delivery_id";
--> statement-breakpoint
ALTER TABLE "applications" DROP COLUMN "delivery_id";
--> statement-breakpoint
ALTER TABLE "output_stock_allocations" DROP COLUMN "delivery_id";
--> statement-breakpoint
ALTER TABLE "deliveries" DROP COLUMN "order_id";
--> statement-breakpoint
ALTER TABLE "deliveries" DROP COLUMN "storage_location_id";
--> statement-breakpoint
ALTER TABLE "deliveries" DROP COLUMN "biochar_storage_inventory_id";
--> statement-breakpoint
ALTER TABLE "deliveries" DROP COLUMN "moisture_content_percent";
--> statement-breakpoint
ALTER TABLE "deliveries" DROP COLUMN "delivered_wet_mass_kg";
--> statement-breakpoint
ALTER TABLE "deliveries" DROP COLUMN "mass_dry_kg";
