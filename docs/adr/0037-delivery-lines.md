# ADR 0037: Delivery lines on a single trip

## Decision

A delivery records one trip to one customer location. Each ordered line ships one order from one product bin. Composite foreign keys on the trip and order include the organization and customer location so every line has the same destination. Applications and stock allocations reference their delivery line.

## Rejected alternative

Recording a separate trip for each order would duplicate the vehicle, distance and transport evidence for a single journey.

Several source bins for one order on one delivery were rejected by the product owner (2026-12-07) as too hard to account for; mass still open on an order stays open for a later delivery. Deriving the destination from the orders was rejected too: the operator picks the customer location first, and it narrows the orders on offer.

## Consequences

Editing a draw shared with sibling lines reverses the affected bin’s withdrawals newest first and re-posts its retained lines in order. Migration 0181 converts each existing delivery into one line and moves its application and allocation links.
