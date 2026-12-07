/**
 * Playwright Global Teardown
 *
 * Sweeps ALL E2E test data from the database after the entire test suite finishes.
 * This is the safety net that catches anything the per-test fixture cleanup missed,
 * including:
 * - Entities created via the browser UI (not tracked by fixtures)
 * - Orphaned data from tests that failed mid-cleanup
 * - Accumulated data from interrupted test runs
 *
 * Identification strategy:
 * - Code columns: LIKE 'E2E-%'
 * - Name columns: LIKE 'E2E %' OR LIKE 'UI %' OR LIKE 'Chain %'
 * - User IDs: LIKE 'e2e-%'
 * - User emails: LIKE '%@e2e.local'
 * - Project names: LIKE 'E2E Test Project%'
 * - Credential fixture organizations: ID LIKE 'e2e-credentials-org-%'
 */
import { Pool } from "pg";
import { DEC_ORG_ID } from "@/db/org-defaults";
import { APP_FORM_CREDENTIAL_PREFIX } from "@/config/operations";
import { isLocalHost } from "../helpers/local-host";
import { E2E_CERTIFIER_ORG_ID_PREFIX } from "./fixtures/certifier-credentials";

export default async function globalTeardown() {
  const databaseUrl =
    process.env.DATABASE_URL ||
    "postgresql://postgres:postgres@localhost:5432/app_template_test";

  const url = new URL(databaseUrl);
  const dbName = url.pathname.replace(/^\//, "");
  const hostname = url.hostname;
  // Locally the sweep runs against the dev server's DB (prefix-scoped
  // deletes), so the name is not checked; a remote host never is allowed.
  // pg lets a host/hostaddr query parameter override the URL's host.
  const hostOverridden = url.searchParams.has("host") || url.searchParams.has("hostaddr");
  if (!isLocalHost(hostname) || hostOverridden) {
    console.error(
      `[global-teardown] ABORTED: database "${dbName}" is on host "${hostname}". ` +
      `The E2E sweep only runs against a local database.`
    );
    process.exit(1);
  }

  const pool = new Pool({ connectionString: databaseUrl });

  try {
    console.log("\n[global-teardown] Sweeping E2E test data...");

    // Use a single connection for the entire cleanup to avoid pool exhaustion
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      // API-key specs use the seeded organization and the shared name prefixes.
      // Deleting the plugin row cascades to api_key_owners, even if its user is gone.
      await client.query(`
        DELETE FROM api_keys
        WHERE reference_id = $1
          AND (name LIKE 'E2E %' OR name LIKE 'UI %' OR name LIKE 'Chain %')
      `, [DEC_ORG_ID]);

      // Freeze fixture lineage before deleting parents. UI-created codes are automatic.
      await client.query(`CREATE TEMP TABLE e2e_scope_facilities ON COMMIT DROP AS SELECT id FROM facilities WHERE code LIKE 'E2E-%' OR name LIKE 'UI %' OR name LIKE 'Chain %' OR name LIKE 'Duplicate Test %'`);
      await client.query(`CREATE TEMP TABLE e2e_scope_bins ON COMMIT DROP AS SELECT id FROM storage_locations WHERE code LIKE 'E2E-%' OR facility_id IN (SELECT id FROM e2e_scope_facilities)`);
      await client.query(`CREATE TEMP TABLE e2e_scope_runs ON COMMIT DROP AS SELECT id FROM production_runs WHERE code LIKE 'E2E-%' OR facility_id IN (SELECT id FROM e2e_scope_facilities) OR biochar_storage_location_id IN (SELECT id FROM e2e_scope_bins) OR id IN (SELECT production_run_id FROM production_run_feedstock_draws WHERE storage_location_id IN (SELECT id FROM e2e_scope_bins)) OR reactor_id IN (SELECT id FROM reactors WHERE code LIKE 'E2E-%' OR identifier LIKE 'UI %' OR identifier LIKE 'Chain %')`);
      await client.query(`CREATE TEMP TABLE e2e_scope_products ON COMMIT DROP AS SELECT id FROM biochar_products WHERE code LIKE 'E2E-%' OR facility_id IN (SELECT id FROM e2e_scope_facilities) OR storage_location_id IN (SELECT id FROM e2e_scope_bins) OR source_biochar_storage_location_id IN (SELECT id FROM e2e_scope_bins) OR formulation_id IN (SELECT id FROM formulations WHERE code LIKE 'E2E-%') OR id IN (SELECT biochar_product_id FROM product_ingredient_snapshots WHERE source_storage_location_id IN (SELECT id FROM e2e_scope_bins)) OR linked_production_run_id IN (SELECT id FROM e2e_scope_runs) OR id IN (SELECT biochar_product_id FROM biochar_product_source_allocations WHERE production_run_id IN (SELECT id FROM e2e_scope_runs))`);
      await client.query(`CREATE TEMP TABLE e2e_scope_orders ON COMMIT DROP AS SELECT id FROM orders WHERE code LIKE 'E2E-%' OR formulation_id IN (SELECT id FROM formulations WHERE code LIKE 'E2E-%') OR facility_id IN (SELECT id FROM e2e_scope_facilities)`);
      await client.query(`CREATE TEMP TABLE e2e_scope_deliveries ON COMMIT DROP AS SELECT id FROM deliveries WHERE code LIKE 'E2E-%' OR facility_id IN (SELECT id FROM e2e_scope_facilities) OR id IN (SELECT delivery_id FROM delivery_lines WHERE storage_location_id IN (SELECT id FROM e2e_scope_bins) OR order_id IN (SELECT id FROM e2e_scope_orders) OR id IN (SELECT delivery_line_id FROM output_stock_allocations WHERE biochar_product_id IN (SELECT id FROM e2e_scope_products)))`);
      await client.query(`CREATE TEMP TABLE e2e_scope_delivery_lines ON COMMIT DROP AS SELECT id FROM delivery_lines WHERE delivery_id IN (SELECT id FROM e2e_scope_deliveries)`);
      await client.query(`CREATE TEMP TABLE e2e_scope_applications ON COMMIT DROP AS SELECT id FROM applications WHERE code LIKE 'E2E-%' OR delivery_line_id IN (SELECT id FROM e2e_scope_delivery_lines) OR id IN (SELECT application_id FROM application_output_allocations WHERE biochar_product_id IN (SELECT id FROM e2e_scope_products) OR production_run_id IN (SELECT id FROM e2e_scope_runs))`);
      await client.query(`CREATE TEMP TABLE e2e_scope_output_allocations ON COMMIT DROP AS SELECT id FROM output_stock_allocations WHERE source_storage_location_id IN (SELECT id FROM e2e_scope_bins) OR biochar_product_id IN (SELECT id FROM e2e_scope_products) OR target_biochar_product_id IN (SELECT id FROM e2e_scope_products) OR delivery_line_id IN (SELECT id FROM e2e_scope_delivery_lines) OR production_run_id IN (SELECT id FROM e2e_scope_runs)`);
      await client.query(`CREATE TEMP TABLE e2e_scope_credit_batches ON COMMIT DROP AS SELECT id FROM credit_batches WHERE code LIKE 'E2E-%' OR facility_id IN (SELECT id FROM e2e_scope_facilities)`);
      await client.query(`CREATE TEMP TABLE e2e_scope_feedstocks ON COMMIT DROP AS SELECT id FROM feedstocks WHERE code LIKE 'E2E-%' OR facility_id IN (SELECT id FROM e2e_scope_facilities)`);
      await client.query(`CREATE TEMP TABLE e2e_scope_samples ON COMMIT DROP AS SELECT id FROM samples WHERE sample_code LIKE 'E2E-%' OR production_run_id IN (SELECT id FROM e2e_scope_runs) OR credit_batch_id IN (SELECT id FROM e2e_scope_credit_batches)`);
      await client.query(`
        CREATE TEMP TABLE e2e_scope_transport_legs ON COMMIT DROP AS
        SELECT id FROM transport_legs
        WHERE (entity_type = 'feedstock' AND entity_id IN (SELECT id FROM e2e_scope_feedstocks))
           OR (entity_type = 'biochar' AND entity_id IN (SELECT id FROM e2e_scope_products))
           OR (entity_type = 'sample' AND entity_id IN (SELECT id FROM e2e_scope_samples))
      `);
      await client.query(`
        CREATE TEMP TABLE e2e_scope_documents ON COMMIT DROP AS
        SELECT id FROM documents
        WHERE (entity_type = 'credit_batch' AND entity_id IN (SELECT id FROM e2e_scope_credit_batches))
           OR (entity_type = 'production_run' AND entity_id IN (SELECT id FROM e2e_scope_runs))
           OR (entity_type = 'biochar_product' AND entity_id IN (SELECT id FROM e2e_scope_products))
           OR (entity_type = 'application' AND entity_id IN (SELECT id FROM e2e_scope_applications))
           OR (entity_type = 'delivery' AND entity_id IN (SELECT id FROM e2e_scope_deliveries))
           OR (entity_type = 'order' AND entity_id IN (SELECT id FROM e2e_scope_orders))
           OR (entity_type = 'feedstock' AND entity_id IN (SELECT id FROM e2e_scope_feedstocks))
           OR (entity_type = 'sample' AND entity_id IN (SELECT id FROM e2e_scope_samples))
           OR (entity_type = 'transport_leg' AND entity_id IN (SELECT id FROM e2e_scope_transport_legs))
           OR (entity_type = 'facility' AND entity_id IN (SELECT id FROM e2e_scope_facilities))
           OR (entity_type = 'reactor' AND entity_id IN (SELECT id FROM reactors WHERE code LIKE 'E2E-%' OR identifier LIKE 'UI %' OR identifier LIKE 'Chain %' OR facility_id IN (SELECT id FROM e2e_scope_facilities)))
           OR (entity_type = 'production_incident' AND entity_id IN (SELECT id FROM incident_reports WHERE production_run_id IN (SELECT id FROM e2e_scope_runs)))
           OR (entity_type = 'production_sample' AND entity_id IN (SELECT id FROM production_samples WHERE production_run_id IN (SELECT id FROM e2e_scope_runs)))
      `);
      // Sweep actorless and UI-created fixture history too.
      await client.query(`
        DELETE FROM activity_events
        WHERE actor_user_id LIKE 'e2e-%'
           OR facility_id IN (SELECT id FROM e2e_scope_facilities)
           OR credit_batch_id IN (SELECT id FROM e2e_scope_credit_batches)
           OR (entity_type = 'credit_batch' AND entity_id IN (SELECT id::text FROM e2e_scope_credit_batches))
           OR (entity_type = 'document' AND entity_id IN (SELECT id::text FROM e2e_scope_documents))
           OR (entity_type = 'transport_leg' AND entity_id IN (SELECT id::text FROM e2e_scope_transport_legs))
           OR production_run_id IN (SELECT id FROM e2e_scope_runs)
           OR (entity_type = 'production_run' AND entity_id IN (SELECT id::text FROM e2e_scope_runs))
           OR (entity_type = 'biochar_product' AND entity_id IN (SELECT id::text FROM e2e_scope_products))
           OR (entity_type = 'order' AND entity_id IN (SELECT id::text FROM e2e_scope_orders))
           OR (entity_type = 'delivery' AND entity_id IN (SELECT id::text FROM e2e_scope_deliveries))
           OR (entity_type = 'application' AND entity_id IN (SELECT id::text FROM e2e_scope_applications))
      `);
      await client.query(`DELETE FROM application_output_allocations WHERE application_id IN (SELECT id FROM e2e_scope_applications) OR delivery_line_id IN (SELECT id FROM e2e_scope_delivery_lines) OR biochar_product_id IN (SELECT id FROM e2e_scope_products) OR production_run_id IN (SELECT id FROM e2e_scope_runs)`);
      await client.query(`DELETE FROM output_stock_run_allocations WHERE allocation_id IN (SELECT id FROM e2e_scope_output_allocations)`);
      await client.query(`DELETE FROM output_stock_allocations WHERE id IN (SELECT id FROM e2e_scope_output_allocations)`);
      await client.query(`DELETE FROM output_stock_moisture_readings WHERE storage_location_id IN (SELECT id FROM e2e_scope_bins) OR biochar_product_id IN (SELECT id FROM e2e_scope_products) OR production_run_id IN (SELECT id FROM e2e_scope_runs)`);
      await client.query(`DELETE FROM bin_movements WHERE storage_location_id IN (SELECT id FROM e2e_scope_bins)`);
      await client.query(`DELETE FROM product_ingredient_snapshots WHERE biochar_product_id IN (SELECT id FROM e2e_scope_products)`);

      await client.query(`DELETE FROM credit_batch_production_runs WHERE production_run_id IN (SELECT id FROM e2e_scope_runs)`);
      await client.query(`DELETE FROM incident_reports WHERE production_run_id IN (SELECT id FROM e2e_scope_runs)`);

      // ─── Junction tables first (no FKs pointing to them) ───

      // production_run_feedstock_draws
      await client.query(`
        DELETE FROM production_run_feedstock_draws
        WHERE production_run_id IN (
          SELECT id FROM production_runs
          WHERE code LIKE 'E2E-%'
             OR facility_id IN (
                  SELECT id FROM facilities
                  WHERE code LIKE 'E2E-%'
                     OR name LIKE 'UI %'
                     OR name LIKE 'Chain %'
                     OR name LIKE 'Duplicate Test %'
                )
             OR reactor_id IN (
                  SELECT id FROM reactors
                  WHERE code LIKE 'E2E-%'
                     OR identifier LIKE 'UI %'
                     OR identifier LIKE 'Chain %'
                )
             OR id IN (SELECT id FROM e2e_scope_runs)
             OR biochar_storage_location_id IN (
                  SELECT id FROM storage_locations WHERE code LIKE 'E2E-%'
                )
        )
        OR storage_location_id IN (
          SELECT id FROM storage_locations WHERE code LIKE 'E2E-%'
        )
      `);

      // credit_batch_production_runs
      await client.query(`
        DELETE FROM credit_batch_production_runs
        WHERE credit_batch_id IN (
          SELECT id FROM credit_batches WHERE code LIKE 'E2E-%'
        )
      `);

      // credit_batch_applications (legacy)
      await client.query(`
        DELETE FROM credit_batch_applications
        WHERE credit_batch_id IN (
          SELECT id FROM credit_batches WHERE code LIKE 'E2E-%'
        )
      `);

      // production_run_feedstocks
      await client.query(`
        DELETE FROM production_run_feedstocks
        WHERE production_run_id IN (
          SELECT id FROM production_runs
          WHERE code LIKE 'E2E-%'
             OR facility_id IN (
                  SELECT id FROM facilities
                  WHERE code LIKE 'E2E-%'
                     OR name LIKE 'UI %'
                     OR name LIKE 'Chain %'
                     OR name LIKE 'Duplicate Test %'
                )
             OR reactor_id IN (
                  SELECT id FROM reactors
                  WHERE code LIKE 'E2E-%'
                     OR identifier LIKE 'UI %'
                     OR identifier LIKE 'Chain %'
                )
             OR id IN (SELECT id FROM e2e_scope_runs)
             OR biochar_storage_location_id IN (
                  SELECT id FROM storage_locations WHERE code LIKE 'E2E-%'
                )
        )
        OR feedstock_id IN (
          SELECT id FROM feedstocks WHERE code LIKE 'E2E-%'
        )
      `);

      // ─── Leaf entities (nothing references them) ───

      // samples (references production_runs)
      await client.query(`
        DELETE FROM samples
        WHERE sample_code LIKE 'E2E-%'
           OR production_run_id IN (
                SELECT id FROM production_runs
                WHERE code LIKE 'E2E-%'
                   OR facility_id IN (
                        SELECT id FROM facilities
                        WHERE code LIKE 'E2E-%'
                           OR name LIKE 'UI %'
                           OR name LIKE 'Chain %'
                           OR name LIKE 'Duplicate Test %'
                      )
                   OR reactor_id IN (
                        SELECT id FROM reactors
                        WHERE code LIKE 'E2E-%'
                           OR identifier LIKE 'UI %'
                           OR identifier LIKE 'Chain %'
                      )
                   OR id IN (SELECT id FROM e2e_scope_runs)
                   OR biochar_storage_location_id IN (
                        SELECT id FROM storage_locations WHERE code LIKE 'E2E-%'
                      )
              )
      `);

      // production_samples (references production_runs)
      await client.query(`
        DELETE FROM production_samples
        WHERE production_run_id IN (
          SELECT id FROM production_runs
          WHERE code LIKE 'E2E-%'
             OR facility_id IN (
                  SELECT id FROM facilities
                  WHERE code LIKE 'E2E-%'
                     OR name LIKE 'UI %'
                     OR name LIKE 'Chain %'
                     OR name LIKE 'Duplicate Test %'
                )
             OR reactor_id IN (
                  SELECT id FROM reactors
                  WHERE code LIKE 'E2E-%'
                     OR identifier LIKE 'UI %'
                     OR identifier LIKE 'Chain %'
                )
             OR id IN (SELECT id FROM e2e_scope_runs)
             OR biochar_storage_location_id IN (
                  SELECT id FROM storage_locations WHERE code LIKE 'E2E-%'
                )
        )
      `);

      // ─── Certifier sync events + submissions for E2E credit batches ───
      // No FK constraint to credit_batches (entity_id is polymorphic text,
      // local_entity_id a plain uuid), but stale rows would accumulate across
      // runs. Sweep before the credit_batches delete so the local_entity_id
      // values can still be resolved.
      await client.query(`
        DELETE FROM certifier_sync_events
        WHERE entity_type = 'creditBatch'
          AND entity_id IN (
            SELECT id::text FROM credit_batches
            WHERE code LIKE 'E2E-%'
               OR facility_id IN (
                    SELECT id FROM facilities
                    WHERE code LIKE 'E2E-%'
                       OR name LIKE 'UI %'
                       OR name LIKE 'Chain %'
                       OR name LIKE 'Duplicate Test %'
                  )
          )
      `);
      await client.query(`
        DELETE FROM certification_submissions
        WHERE local_entity_type = 'creditBatch'
          AND local_entity_id IN (
            SELECT id FROM credit_batches
            WHERE code LIKE 'E2E-%'
               OR facility_id IN (
                    SELECT id FROM facilities
                    WHERE code LIKE 'E2E-%'
                       OR name LIKE 'UI %'
                       OR name LIKE 'Chain %'
                       OR name LIKE 'Duplicate Test %'
                  )
          )
      `);

      // ─── Emissions entries of E2E credit batches (FK to credit_batches) ───
      // A re-entered entry points at the sent one it replaces (replaces_entry_id
      // self-FK), so the links go first. Template observations are referenced by
      // entries, so they follow.
      await client.query(`
        DELETE FROM emission_entry_values
        WHERE entry_id IN (
          SELECT id FROM emission_entries
          WHERE credit_batch_id IN (
            SELECT id FROM credit_batches
            WHERE code LIKE 'E2E-%'
               OR facility_id IN (
                    SELECT id FROM facilities
                    WHERE code LIKE 'E2E-%'
                       OR name LIKE 'UI %'
                       OR name LIKE 'Chain %'
                       OR name LIKE 'Duplicate Test %'
                  )
          )
        )
      `);
      await client.query(`
        UPDATE emission_entries SET replaces_entry_id = NULL
        WHERE credit_batch_id IN (
          SELECT id FROM credit_batches
          WHERE code LIKE 'E2E-%'
               OR facility_id IN (
                    SELECT id FROM facilities
                    WHERE code LIKE 'E2E-%'
                       OR name LIKE 'UI %'
                       OR name LIKE 'Chain %'
                       OR name LIKE 'Duplicate Test %'
                  )
        )
      `);
      await client.query(`
        DELETE FROM emission_entries
        WHERE credit_batch_id IN (
          SELECT id FROM credit_batches
          WHERE code LIKE 'E2E-%'
               OR facility_id IN (
                    SELECT id FROM facilities
                    WHERE code LIKE 'E2E-%'
                       OR name LIKE 'UI %'
                       OR name LIKE 'Chain %'
                       OR name LIKE 'Duplicate Test %'
                  )
        )
      `);
      // The returned Removal spec's template (tests/e2e/fixtures/returned-removal-seed.ts).
      await client.query(`DELETE FROM removal_template_observations WHERE external_template_id LIKE 'e2e-%'`);

      // ─── Credit batches ───
      // Delete by code prefix AND by facility reference (UI-created batches have auto-generated codes)
      await client.query(`
        DELETE FROM credit_batch_production_runs
        WHERE credit_batch_id IN (
          SELECT id FROM credit_batches
          WHERE facility_id IN (
            SELECT id FROM facilities
            WHERE code LIKE 'E2E-%'
               OR name LIKE 'UI %'
               OR name LIKE 'Chain %'
               OR name LIKE 'Duplicate Test %'
          )
        )
      `);
      await client.query(`
        DELETE FROM credit_batch_applications
        WHERE credit_batch_id IN (
          SELECT id FROM credit_batches
          WHERE facility_id IN (
            SELECT id FROM facilities
            WHERE code LIKE 'E2E-%'
               OR name LIKE 'UI %'
               OR name LIKE 'Chain %'
               OR name LIKE 'Duplicate Test %'
          )
        )
      `);
      await client.query(`
        DELETE FROM credit_batches
        WHERE code LIKE 'E2E-%'
           OR facility_id IN (
                SELECT id FROM facilities
                WHERE code LIKE 'E2E-%'
                   OR name LIKE 'UI %'
                   OR name LIKE 'Chain %'
                   OR name LIKE 'Duplicate Test %'
              )
      `);

      await client.query(`DELETE FROM credit_batch_applications WHERE application_id IN (SELECT id FROM e2e_scope_applications)`);
      await client.query(`DELETE FROM soil_temperature_measurements WHERE application_id IN (SELECT id FROM e2e_scope_applications)`);
      await client.query(`DELETE FROM certifier_biochar_applications WHERE application_id IN (SELECT id FROM e2e_scope_applications)`);
      // Delete the frozen descendant closure before its parent orders.
      await client.query(`DELETE FROM applications WHERE id IN (SELECT id FROM e2e_scope_applications)`);
      await client.query(`DELETE FROM deliveries WHERE id IN (SELECT id FROM e2e_scope_deliveries)`);
      await client.query(`DELETE FROM orders WHERE id IN (SELECT id FROM e2e_scope_orders)`);

      // ─── Biochar storage inventory (FK: biochar_product_id, storage_location_id) ───
      await client.query(`
        DELETE FROM biochar_storage_inventory
        WHERE biochar_product_id IN (SELECT id FROM e2e_scope_products)
           OR storage_location_id IN (SELECT id FROM storage_locations WHERE code LIKE 'E2E-%')
      `);

      // ─── Biochar products ───
      await client.query(`DELETE FROM biochar_product_source_allocations WHERE biochar_product_id IN (SELECT id FROM e2e_scope_products)`);
      await client.query(`DELETE FROM biochar_products WHERE id IN (SELECT id FROM e2e_scope_products)`);

      // ─── Production-run readings documents and telemetry ───
      await client.query(`
        DELETE FROM documents
        WHERE entity_type = 'production_run'
          AND entity_id IN (
            SELECT id FROM production_runs
            WHERE code LIKE 'E2E-%'
               OR facility_id IN (
                    SELECT id FROM facilities
                    WHERE code LIKE 'E2E-%'
                       OR name LIKE 'UI %'
                       OR name LIKE 'Chain %'
                       OR name LIKE 'Duplicate Test %'
                  )
               OR reactor_id IN (
                    SELECT id FROM reactors
                    WHERE code LIKE 'E2E-%'
                       OR identifier LIKE 'UI %'
                       OR identifier LIKE 'Chain %'
                  )
               OR id IN (SELECT id FROM e2e_scope_runs)
               OR biochar_storage_location_id IN (
                    SELECT id FROM storage_locations WHERE code LIKE 'E2E-%'
                  )
          )
      `);
      await client.query(`
        DELETE FROM production_run_readings
        WHERE production_run_id IN (
          SELECT id FROM production_runs
          WHERE code LIKE 'E2E-%'
             OR facility_id IN (
                  SELECT id FROM facilities
                  WHERE code LIKE 'E2E-%'
                     OR name LIKE 'UI %'
                     OR name LIKE 'Chain %'
                     OR name LIKE 'Duplicate Test %'
                )
             OR reactor_id IN (
                  SELECT id FROM reactors
                  WHERE code LIKE 'E2E-%'
                     OR identifier LIKE 'UI %'
                     OR identifier LIKE 'Chain %'
                )
             OR id IN (SELECT id FROM e2e_scope_runs)
             OR biochar_storage_location_id IN (
                  SELECT id FROM storage_locations WHERE code LIKE 'E2E-%'
                )
        )
      `);

      // ─── Production runs ───
      await client.query(`DELETE FROM production_runs WHERE code LIKE 'E2E-%'`);
      await client.query(`
        DELETE FROM production_runs
        WHERE facility_id IN (
          SELECT id FROM facilities
          WHERE code LIKE 'E2E-%'
             OR name LIKE 'UI %'
             OR name LIKE 'Chain %'
             OR name LIKE 'Duplicate Test %'
        )
        OR reactor_id IN (
          SELECT id FROM reactors
          WHERE code LIKE 'E2E-%'
             OR identifier LIKE 'UI %'
             OR identifier LIKE 'Chain %'
        )
        OR id IN (SELECT id FROM e2e_scope_runs)
        OR biochar_storage_location_id IN (
          SELECT id FROM storage_locations WHERE code LIKE 'E2E-%'
        )
      `);

      // ─── Feedstocks ───
      await client.query(`
        DELETE FROM feedstocks
        WHERE code LIKE 'E2E-%'
           OR facility_id IN (
                SELECT id FROM facilities
                WHERE code LIKE 'E2E-%'
                   OR name LIKE 'UI %'
                   OR name LIKE 'Chain %'
                   OR name LIKE 'Duplicate Test %'
              )

      `);

      // ─── Formulations ───
      await client.query(`DELETE FROM formulations WHERE code LIKE 'E2E-%' OR name LIKE 'E2E %'`);

      // ─── Customer locations (references customers) ───
      await client.query(`
        DELETE FROM customer_locations
        WHERE customer_id IN (
          SELECT id FROM customers WHERE code LIKE 'E2E-%'
        )
        OR name LIKE 'E2E %'
        OR name LIKE 'Farm Location %'
      `);

      // ─── Customers ───
      await client.query(`DELETE FROM customers WHERE code LIKE 'E2E-%'`);

      // ─── Supplier locations (references suppliers) ───
      await client.query(`
        DELETE FROM supplier_locations
        WHERE supplier_id IN (
          SELECT id FROM suppliers WHERE code LIKE 'E2E-%'
        )
        OR name LIKE 'E2E %'
      `);

      // ─── Suppliers ───
      await client.query(`DELETE FROM suppliers WHERE code LIKE 'E2E-%'`);

      // ─── Production processes (FK to facilities + feedstock_types) ───
      // Must go after credit_batches (production_process_id FKs this table)
      // and before feedstock_types/facilities. Without this sweep a single
      // orphaned row aborts the whole transaction (it's all-or-nothing).
      await client.query(`
        DELETE FROM production_processes
        WHERE facility_id IN (
                SELECT id FROM facilities
                WHERE code LIKE 'E2E-%'
                   OR name LIKE 'UI %'
                   OR name LIKE 'Chain %'
                   OR name LIKE 'Duplicate Test %'
              )
           OR feedstock_type_id IN (
                SELECT id FROM feedstock_types WHERE code LIKE 'E2E-%'
              )
      `);

      // ─── Feedstock types ───
      await client.query(`DELETE FROM feedstock_types WHERE code LIKE 'E2E-%'`);

      // ─── Vehicles ───
      await client.query(`DELETE FROM vehicles WHERE code LIKE 'E2E-%'`);

      // ─── Storage locations (references facilities) ───
      await client.query(`DELETE FROM storage_locations WHERE id IN (SELECT id FROM e2e_scope_bins)`);

      // ─── Reactors (references facilities) ───
      // Delete by code prefix, identifier prefix, or facility reference
      await client.query(`
        DELETE FROM reactors
        WHERE code LIKE 'E2E-%'
           OR identifier LIKE 'UI %'
           OR identifier LIKE 'Chain %'
           OR facility_id IN (
                SELECT id FROM facilities
                WHERE code LIKE 'E2E-%'
                   OR name LIKE 'UI %'
                   OR name LIKE 'Chain %'
                   OR name LIKE 'Duplicate Test %'
              )
      `);

      // ─── Certifier projects (FK to facilities) ───
      await client.query(`
        DELETE FROM certifier_projects
        WHERE facility_id IN (
          SELECT id FROM facilities
          WHERE code LIKE 'E2E-%'
             OR name LIKE 'UI %'
             OR name LIKE 'Chain %'
             OR name LIKE 'Duplicate Test %'
        )
      `);

      // ─── Removal submission ledger rows ───
      // No FK to certifier_removals (local_entity_id is a plain uuid), but
      // stale rows would accumulate across runs. Sweep before the
      // certifier_removals delete so local_entity_id can still resolve.
      await client.query(`
        DELETE FROM certification_submissions
        WHERE local_entity_type = 'removal'
          AND local_entity_id IN (
            SELECT id FROM certifier_removals
            WHERE facility_id IN (
              SELECT id FROM facilities
              WHERE code LIKE 'E2E-%'
                 OR name LIKE 'UI %'
                 OR name LIKE 'Chain %'
                 OR name LIKE 'Duplicate Test %'
            )
          )
      `);

      // ─── Certifier removals (FK to facilities; also FKs ghg_statements) ───
      // Must go before certifier_ghg_statements (removal.ghg_statement_id FKs
      // it) and before facilities. credit_batches.removal_id FKs this table and
      // is already swept above, so removals can now be deleted.
      await client.query(`
        DELETE FROM certifier_removals
        WHERE facility_id IN (
          SELECT id FROM facilities
          WHERE code LIKE 'E2E-%'
             OR name LIKE 'UI %'
             OR name LIKE 'Chain %'
             OR name LIKE 'Duplicate Test %'
        )
      `);

      // ─── GHG statement submission ledger rows (local_entity_id is a plain uuid) ───
      await client.query(`
        DELETE FROM certification_submissions
        WHERE local_entity_type = 'ghgStatement'
          AND local_entity_id IN (
            SELECT id FROM certifier_ghg_statements
            WHERE facility_id IN (
              SELECT id FROM facilities
              WHERE code LIKE 'E2E-%'
                 OR name LIKE 'UI %'
                 OR name LIKE 'Chain %'
                 OR name LIKE 'Duplicate Test %'
            )
          )
      `);

      // ─── Certifier GHG statements (FK to facilities) ───
      await client.query(`
        DELETE FROM certifier_ghg_statements
        WHERE facility_id IN (
          SELECT id FROM facilities
          WHERE code LIKE 'E2E-%'
             OR name LIKE 'UI %'
             OR name LIKE 'Chain %'
             OR name LIKE 'Duplicate Test %'
        )
      `);

      // ─── Stockpile events (FK to facilities) ───
      await client.query(`
        DELETE FROM stockpile_events
        WHERE facility_id IN (
          SELECT id FROM facilities
          WHERE code LIKE 'E2E-%'
             OR name LIKE 'UI %'
             OR name LIKE 'Chain %'
             OR name LIKE 'Duplicate Test %'
        )
      `);

      // ─── Power procurement evidence (FK to facilities) ───
      await client.query(`
        DELETE FROM power_procurement_evidence
        WHERE facility_id IN (
          SELECT id FROM facilities
          WHERE code LIKE 'E2E-%'
             OR name LIKE 'UI %'
             OR name LIKE 'Chain %'
             OR name LIKE 'Duplicate Test %'
        )
      `);

      // ─── Facility emission factors (FK to facilities) ───
      await client.query(`
        DELETE FROM facility_emission_factors
        WHERE facility_id IN (
          SELECT id FROM facilities
          WHERE code LIKE 'E2E-%'
             OR name LIKE 'UI %'
             OR name LIKE 'Chain %'
             OR name LIKE 'Duplicate Test %'
        )
      `);

      // ─── Facilities ───
      await client.query(`
        DELETE FROM facilities
        WHERE code LIKE 'E2E-%'
           OR name LIKE 'UI %'
           OR name LIKE 'Chain %'
           OR name LIKE 'Duplicate Test %'
      `);

      // ─── Auth data: sessions, accounts, users ───

      // Attempts do not cascade from clients; remove them before the registry sweep.
      await client.query(`
        DELETE FROM oauth_authorization_attempts
        WHERE client_id IN (SELECT client_id FROM oauth_clients WHERE name LIKE 'E2E %')
      `);
      // Client deletion cascades grants, consents, tokens, assertions and resource links.
      await client.query(`DELETE FROM oauth_clients WHERE name LIKE 'E2E %'`);
      await client.query(`DELETE FROM oauth_resources WHERE id LIKE 'e2e-oauth-resource-%'`);
      // Organization deletion also cascades any attempts not yet bound to a client.
      await client.query(`DELETE FROM organizations WHERE name LIKE 'E2E OAuth Organization %'`);

      // App create intents (#1238) saved by E2E users in the test organization.
      // The credential uses APP_FORM_CREDENTIAL_PREFIX and E2E user ids start `e2e-`. The
      // worker fixtures delete their users first, so match the id, not a join.
      // Nothing outside DEC_ORG_ID is touched.
      await client.query(`
        DELETE FROM api_idempotency_records
        WHERE organization_id = $1
          AND credential_id LIKE $2 || 'e2e-%'
      `, [DEC_ORG_ID, APP_FORM_CREDENTIAL_PREFIX]);

      // Credential and dedicated-org fixtures (tests/e2e/fixtures/dedicated-org.ts).
      // Credentials go before their organization (no cascade). The organizations
      // go before the users: an org's membership cascades with it, while deleting
      // its only Admin user first is refused by the last-Admin trigger.
      await client.query(`
        DELETE FROM certifier_credentials
        WHERE organization_id LIKE $1 || '%'
      `, [E2E_CERTIFIER_ORG_ID_PREFIX]);
      await client.query(`
        DELETE FROM organizations
        WHERE id LIKE $1 || '%'
      `, [E2E_CERTIFIER_ORG_ID_PREFIX]);
      // Organizations created through Platform Organizations (platform-organizations.spec.ts)
      // get random ids, so they are found by name. Their starter catalog
      // (seedOrgDefaults) and invitations go first.
      const platformSpecOrgs = `SELECT id FROM organizations WHERE name LIKE 'E2E Platform %'`;
      await client.query(`DELETE FROM formulations WHERE organization_id IN (${platformSpecOrgs})`);
      await client.query(`DELETE FROM feedstock_types WHERE organization_id IN (${platformSpecOrgs})`);
      await client.query(`DELETE FROM invitations WHERE organization_id IN (${platformSpecOrgs})`);
      await client.query(`DELETE FROM organizations WHERE name LIKE 'E2E Platform %'`);

      // Sessions for E2E users
      await client.query(`DELETE FROM session WHERE user_id LIKE 'e2e-%'`);

      // Accounts for E2E users
      await client.query(`DELETE FROM account WHERE user_id LIKE 'e2e-%'`);

      // Users
      await client.query(`DELETE FROM users WHERE id LIKE 'e2e-%' OR email LIKE '%@e2e.local'`);


      await client.query("COMMIT");
      console.log("[global-teardown] E2E test data cleanup complete.");
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("[global-teardown] Cleanup failed, rolled back:", error);
      // A green browser run must also leave its fixture cleanup complete.
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}
