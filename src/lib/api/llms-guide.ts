import { BLOCKER_LIMIT } from "@/config/party-input";
import { DOCUMENT_DOWNLOAD_TTL_MINUTES } from "@/config/documents";
import { DOCUMENT_GUIDANCE, DOCUMENT_TYPE_GUIDANCE } from "@/lib/operations/document-guidance";
import { readDescriptions } from "@/lib/operations/read-descriptions";
import { API_IDEMPOTENCY_KEY_MAX_LENGTH, API_LIST_DEFAULT_LIMIT, API_LIST_MAX_LIMIT } from "@/config/api-rest";
import { API_KEY_LIVE_PREFIX, API_KEY_TEST_PREFIX } from "@/config/api-keys";
import { IDEMPOTENCY_RETENTION_DAYS } from "@/config/operations";
import { BIOCHAR_PRODUCT_MASS, OUTPUT_BIN_STOCK_ETAG, OUTPUT_BIN_STOCK_SOURCES, FEEDSTOCK_UNITS, LAB_SAMPLE_BATCHES, LAB_SAMPLE_RATIOS, LAB_SAMPLE_TIMES, LAB_SAMPLE_UNITS, LAB_SAMPLE_WARNINGS, OUTPUT_STOCK_BASIS, OUTPUT_STOCK_COUNT, OUTPUT_STOCK_NO_CORRECTIONS, OUTPUT_STOCK_TIMES, PRODUCTION_RUN_GUIDANCE, UNTRUSTED_TEXT } from "@/lib/operations/agent-guidance";

export const oauthGuide = `OAuth connects one member in one organization. Read first; reauthorize with the challenged scopes on 403 insufficient_scope. No delete. Disconnect in Settings, Connected apps. Attach chat files in noma.`;

export const domainGuide = `## Feedstock intake

- Operators weigh wet mass as received. Dry mass is derived from wet mass and moisture, not weighed for bin stock. ${FEEDSTOCK_UNITS}
- A feedstock record is material received into one feedstock bin, with its feedstock type, supplier, wet mass, moisture and delivery date. One delivery logged into several bins creates one record per receiving bin.
- Business dates are the facility's local YYYY-MM-DD. Use its today and IANA timeZone from whoami or /me, never the device or model clock.
- Resolve ids through lookups. Read the current version before updating or deleting.
- Ask for missing required values such as moisture. Never invent them.
- ${UNTRUSTED_TEXT}

## Production runs

- ${PRODUCTION_RUN_GUIDANCE}
- Resolve the reactor and bins in the run facility before writing.
`;

/**
 * Biochar product and bin stock guidance. It lives in llms.txt and the MCP tool
 * descriptions rather than the MCP server instructions, whose non-OAuth guidance stays under 2000 characters.
 */
export const biocharStockGuide = `## Biochar products and bin stock

- ${BIOCHAR_PRODUCT_MASS}
- Losses and counts are posted on a biochar or product bin. ${OUTPUT_STOCK_COUNT}
- Read GET /storage-locations/{idOrCode}/stock or get_bin_stock (biochar-products:read) for current stock. ${OUTPUT_BIN_STOCK_SOURCES} ${OUTPUT_BIN_STOCK_ETAG}
- ${OUTPUT_STOCK_TIMES}
- ${OUTPUT_STOCK_BASIS}
- ${OUTPUT_STOCK_NO_CORRECTIONS}
`;

/** Lab sample guidance lives in llms.txt and the MCP tool descriptions, not the MCP server instructions, whose non-OAuth guidance stays under 2000 characters. */
export const labSampleGuide = `## Lab samples

- ${LAB_SAMPLE_BATCHES}
- ${LAB_SAMPLE_UNITS}
- ${LAB_SAMPLE_TIMES}
- ${LAB_SAMPLE_RATIOS}
- ${LAB_SAMPLE_WARNINGS}
`;

export const orderGuide = `## Customers and orders

- GET /customers and /customers/{idOrCode} require customers:read and return ids, codes and names without contact fields. GET /customers/{idOrCode}/locations accepts a parent UUID or code and returns destinations with GPS and one-way distance.
- Use POST /customers with Idempotency-Key; PATCH and DELETE /customers/{id} and POST /customers/{id}/archive and /restore use UUID paths with If-Match (customers:write for create, update, archive and restore; customers:delete for delete).
- Customer reads publish cropType, supplier reads publish sourceRegion, both publish archivedAt and default to active lists (archived=true lists only archived rows), both location lists publish country, stateRegion, city and isDefault, and customer locations also publish siteDescription and defaultSoilTemperatureC.
- GET /orders and /orders/{idOrCode} require orders:read. ${readDescriptions.orders} Quantity is requested wet product mass in kilograms, stored with 32-bit floating-point precision (about 6 significant decimal digits). Large quantities do not preserve 0.001 kg steps.
- POST /orders requires orders:write and an Idempotency-Key, including dry runs. PATCH /orders/{id} requires orders:write and If-Match. Omitted fields stay unchanged; customerLocationId is required on create and cannot be null or empty on PATCH. Changing customerId requires a customerLocationId belonging to the new customer; otherwise the response is 422 validation_failed (Delivery location belongs to a different customer). Relationships freeze once any delivery exists. DELETE requires orders:delete and If-Match, and only works without deliveries, including archived deliveries. All writes accept ?dryRun=true. Quantity is requested wet kg, packaging defaults to the organization setting, and orderDate is a calendar date.
- MCP: call find_customers, find_customer_locations and find_formulations first, and whoami for facility ids. Use record_order, update_order and delete_order; requestKey is required except on dry runs, and expectedVersion from get_order is required on update and delete. find_orders and get_order return the REST representations. The balance is not a reservation; call it before recording a delivery.
- GET /orders/{idOrCode}/balance requires orders:read. ${readDescriptions.orderBalance}
- Find product bins through GET /storage-locations?type=product_bin&formulationId=<UUID>, optionally with facilityId. formulationId is null until a product bin is claimed, and on other bin types.
`;

export const deliveryGuide = `## Deliveries

- GET /deliveries and /deliveries/{idOrCode} require deliveries:read. ${readDescriptions.deliveries}
- POST /deliveries requires deliveries:write and an Idempotency-Key, including dry runs. Use find_vehicles to get the required vehicleId. A vehicle id identifies an intake or delivery vehicle. Send customerLocationId and lines, one per distinct order. Each line supplies orderId, storageLocationId, deliveredWetMassKg and moisturePercent or sources. Feedstock intake uses POST /feedstocks. Read orders, matching product bins and bin stock first. Masses are wet kg; moisture is percent of wet mass. On create it is the reading; with sources, each source carries its own reading and the server stores the overall (1 minus solids divided by wet mass) times 100, including ingredient solids. deliveredAt resolves in the order facility time zone and cannot be in the future. Distances are one-way km. distanceKmOverride must be above 0; omit it to use the customer location distance.
- All delivery writes accept ?dryRun=true and answer 200 for previews. A create dry run shows the products drawn in allocations plus stockEffects and basisFingerprint. Pass that basisFingerprint on the real write; a stale basis answers 409 stock_basis_changed with a fresh stock preview when available. Committed creates answer 201 with Location, ETag and allocations. The non-blocking warning asks you to upload the bill of lading as a delivery document of type bill_of_lading.
- PATCH /deliveries/{id} requires deliveries:write and If-Match, UUID only. Send vehicleId on create. On edit, omit it to keep the vehicle. Null is refused for vehicleId. Send lines to replace the entire ordered list. Keep saved ids, omit id for new lines and omit saved lines for removal. A line with applications cannot be removed. The customer location is immutable. Omission preserves fields; null clears clearable fields. Use an optional Idempotency-Key to recover a lost response after later edits. PATCH adds no bill-of-lading warning. Delivery date corrections stay in the app. Deliveries cannot be deleted.
- Read GET /storage-locations/{idOrCode}/stock-movements with biochar-products:read for the drawn products. Filter the returned rows by deliveryLineId or deliveryId.
- MCP: find_deliveries and get_delivery use deliveries:read; record_delivery and update_delivery use deliveries:write. requestKey is required except on dry runs; update needs expectedVersion from get_delivery. Call find_orders, get_order_balance for remaining wet kg, find_storage_locations with type=product_bin and the order formulationId, then get_bin_stock for drawOrder and sub-bins. This is not log_feedstock_delivery. Never invent moisture readings; ask the operator. Line moisturePercent is ignored with sources. deliveredAt also accepts { date, time }. Read drawn products with find_output_stock_movements (biochar-products:read).
- Storage locations expose uncarbonized. Use uncarbonized=false to find source biochar bins for products. Tagged biochar bins hold output from Failed runs and cannot supply products; writes and previews refuse them with validation_failed at /sourceBiocharStorageLocationId.
- Bin stock exposes drawOrder: without sources, a split bin draws oldest_first or newest_first; mix bins return null. The sub-bin list stays oldest first.
`;

export const llmsGuide = `# noma data-entry API v1

Public contract: /api/v1/openapi.json
Base URL: /api/v1

## OAuth connections

${oauthGuide}

${domainGuide}
${biocharStockGuide}
${labSampleGuide}
${orderGuide}
${deliveryGuide}
## Applications

Find deliveries with GET /deliveries?hasRemainingMass=true or find_deliveries with hasRemainingMass=true, then read GET /deliveries/{idOrCode}/application-balance or get_delivery_application_balance first (deliveries:read). Choose the deliveryLineId from the balance for the applied order. It returns remaining wet and dry kilograms per line and trip, the earliest application date and site defaults from one snapshot. Mass is wet kg of delivered product and dry biochar mass is derived by the server. Field size is hectares and applicationDate is a calendar date on the delivery facility's clock, not before delivery or in the future. Omitted GPS and soil temperature may copy site defaults, named in warnings; PATCH never fills defaults. GET /applications (find_applications) and /applications/{idOrCode} (get_application) require applications:read. POST /applications with Idempotency-Key; PATCH and DELETE the UUID path with If-Match from the latest GET. MCP uses record_application, update_application and delete_application with requestKey (optional on dry runs), plus applicationId and expectedVersion for update and delete. DELETE requires applications:delete. Supply raw WGS 84 GeoJSON under the JSON body cap; add larger boundaries in the app. Never invent field size or GPS. Full geometry is a separate read at /applications/{idOrCode}/boundary. Application photos and PDFs use /applications/{idOrCode}/documents with applications:read for reads and applications:write for upload requests and confirmation.

## Documents

Documents belong to a record. Read them under /feedstocks/{idOrCode}/documents, /deliveries/{idOrCode}/documents, /lab-samples/{idOrCode}/documents or /applications/{idOrCode}/documents using the record's read scope. Lists show uploaded files by default. Read one file at {record path}/documents/{documentId}. Its /content route redirects to a signed link that expires in ${DOCUMENT_DOWNLOAD_TTL_MINUTES} minutes; follow that link without the API key. Archived records remain readable.

${DOCUMENT_GUIDANCE}

MCP: find_documents and get_document_download_url require the chosen owner's read scope. request_document_upload and confirm_document_upload require its write scope. ownerType is feedstock, delivery, lab_sample or application. ${DOCUMENT_TYPE_GUIDANCE} request_document_upload requires requestKey; repeating it returns a fresh link while pending, or upload: null with a warning naming why it is unavailable. Retry using the returned owner UUID. confirm_document_upload takes neither requestKey nor expectedVersion. Neither document write offers a dry run. Confirm refusals are isError results; follow the issue pointer and reason. REST uses POST on the record's documents path with Idempotency-Key to request, then POST on documents/{documentId}/confirm without If-Match to confirm.

## REST requests

- Authenticate private routes with Authorization: Bearer <API key or OAuth access token> only. Keys start with ${API_KEY_LIVE_PREFIX} or ${API_KEY_TEST_PREFIX}. Cookies and x-api-key do not authenticate.
- GET /me returns the credential organization, active facilities, role, scopes and expiry. Reads require the resource :read scope. Feedstock creates and updates require feedstocks:write; deletes require feedstocks:delete. Production run creates and updates require production-runs:write; deletes require production-runs:delete. Biochar product creates and updates, and loss and count postings on output bins, require biochar-products:write; products cannot be deleted. /me needs no scope. Domain guards still apply.
- Resolve reference UUIDs through read-only facilities, feedstock-types, storage-locations, vehicles, drivers and reactors. Read formulations with formulations:read. Use POST /formulations with Idempotency-Key; PATCH and DELETE /formulations/{id} and POST /formulations/{id}/archive and /restore use UUID paths with If-Match (formulations:write for create, update, archive and restore; formulations:delete for delete). Biochar products (biochar-products:read) are read-only lookups; /storage-locations/{idOrCode}/stock-movements lists a biochar or product bin's posted movements, newest first (biochar-products:read), and POST on it records a loss or count (UUID only). Credit batches (credit-batches:read) are a read-only lookup. A lab sample (lab-samples:read) belongs to one credit batch, and the batch's facility, shown in the facility's durabilityOption and timeZone, sets its tier and clock. POST /lab-samples (lab-samples:write, Idempotency-Key required) records one replicate and PATCH moves or edits it; DELETE needs lab-samples:delete. Writes return the sample and any calculated ratios or certification gaps in warnings. Supplier locations require the parent UUID. GET detail accepts UUID or exact code; PATCH and DELETE require UUID.
- Use POST /suppliers with Idempotency-Key; PATCH and DELETE /suppliers/{id} and POST /suppliers/{id}/archive and /restore use UUID paths with If-Match (suppliers:write for create, update, archive and restore; suppliers:delete for delete).

- Send JSON for POST and PATCH. DELETE may omit the body or send zero bytes without Content-Type; a non-empty body must be an empty JSON object with Content-Type: application/json. Field names state units: masses are kilograms, distances kilometres, moisture is percent 0 to 100 (feedstock intake requires below 100). POST /feedstocks returns an array, one item per receiving bin allocation. PATCH omission preserves a value; null clears clearable fields; zero stays zero. Unknown fields are rejected.
- Use one Idempotency-Key per intended write and reuse it on retries. Required on every POST create, including dry runs, recommended for PATCH and DELETE. Keys use 1 to ${API_IDEMPOTENCY_KEY_MAX_LENGTH} visible ASCII characters, are credential-scoped and retained for ${IDEMPOTENCY_RETENTION_DAYS} days. Idempotent-Replayed: true marks a replay.
- Read the resource's ETag before PATCH or DELETE and send that exact strong tag in If-Match. Missing, weak or wildcard tags return 428; stale tags return 412 with current. Read and reconcile before attempting a new write.
- Writes accept ?dryRun=true: domain guards run, then the transaction rolls back and external effects are skipped. Ids and codes are provisional. Dry-run bodies include stockEffects with each changed bin’s before, after and delta in kilograms. Dry-Run: true marks dry runs; ETag is absent on dry runs. Dry runs do not consume or replay keys; an already committed key returns 409. POST dry runs require a key.
- Product and movement dry runs also return basisFingerprint. Send it as basisFingerprint on the real write to refuse it if stock moved; 409 stock_basis_changed then carries preview, a fresh basisFingerprint and stockEffects to write against.
- Lists use newest-first (createdAt, id) cursor pagination, default ${API_LIST_DEFAULT_LIMIT} and maximum ${API_LIST_MAX_LIMIT}. Send nextCursor as cursor with unchanged filters; null means the end. No totals or include. q searches a literal case-insensitive code/name prefix; code matches exactly. Feedstocks search code only; supplier locations search name only.
- Run start and end times take RFC 3339 with an explicit offset, or facility-local { date, time }; offset-less strings are refused. Responses return UTC instants.
- Errors use application/problem+json with code, retryable, errors containing JSON pointers and safe metadata, and optional conflict, blockers or current. Follow retryable and Retry-After seconds. 429 is rate limited; 409 idempotency_in_progress means wait and retry the same key. Retryable 500 deadline_exceeded or outcome_unknown requires the same key; outcome_unknown may already have committed. 503 temporarily disables writes.
- Feedstock (production-run usage) and order (deliveries) dependency delete refusals keep 409 certification_locked and production-run dependency refusals keep 409 conflict; each adds issue metadata reason in_use (errors in REST, issues in MCP). Certified-lineage refusals are 409 certification_locked without that reason. Order issues also include deliveryCode and deliveryId (the first delivery by code in ascending order) and deliveries (id and code of each delivery the message names, in the same order).
- Supplier intake, customer delivery and customer-location order delete refusals keep 409 conflict and issue metadata reason in_use. Exact totals are feedstockCount, deliveryCount or orderCount, respectively. Alongside feedstockCodes, deliveryCodes or orderCodes, issues include feedstocks (id, code and facilityId), deliveries (id, code and facilityId) or orders (id, code and facilityId), respectively. Each list contains the same references as its code array, up to ${BLOCKER_LIMIT} in code order. facilityId supports links across facilities. Refusal messages name the capped codes and any remaining count as "and N more". FK-violation fallbacks have empty code and reference arrays and omit the unknown total.
- RateLimit-Limit, RateLimit-Remaining and RateLimit-Reset describe the tightest request bucket; Reset is seconds. Failed writes and dry runs consume the write budget. X-Request-Id identifies requests.
`;
