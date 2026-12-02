/**
 * Lineage node and edge ids: one definition for the totals, the bin routes
 * and the graph, which match bin edges and flow keys by these strings. A leaf
 * module, so the bin routes and the totals both import it without a cycle.
 */
export const productionRunNodeId = (id: string) => `production-run:${id}`;
export const productNodeId = (id: string) => `biochar-product:${id}`;
export const applicationNodeId = (id: string) => `application:${id}`;
export const deliveryNodeId = (id: string) => `delivery:${id}`;
export const feedstockNodeId = (id: string) => `feedstock:${id}`;
export const storageBinNodeId = (id: string) => `storage-bin:${id}`;
export const flowEdgeId = (from: string, to: string) => `${from}->${to}`;
