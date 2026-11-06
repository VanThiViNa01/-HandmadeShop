# Handmade deposit intent — prepared migration only

**Not deployed. Do not run either SQL file against a live database.** The
application code and legacy-page UI are prepared behind the
`HANDMADE_PREORDER_DEPOSIT_ENABLED` flag and a second QR-live readiness gate.
The flag remains off by default; no environment file was changed. Until the
migration exists and the gate passes, the existing workflow stays active.

The future opt-in requires both `HANDMADE_PREORDER_DEPOSIT_ENABLED=true` and
the already existing `BANK_TRANSFER_QR_MODE=live`, plus a passing schema gate.
Do not add these values to the active `.env` as part of this task. The feature
gate intentionally reports disabled unless all three conditions pass.

## Current flow found in source

The current customer approval route confirms the sample and quotation together.
The admin then calls the existing `POST /custom-requests/admin/:id/create-order`;
the backend creates the order, its order item, and a pending 50% deposit payment
in one transaction. Thus the current order exists before deposit confirmation.
The order table's `uq_orders_custom_request` and the locked request/order checks
are the existing duplicate-order protection. Payment confirmation locks the
order and uses staged payment uniqueness and a confirmation key. Do not infer
that any of this implements pre-order deposit collection.

## Proposed table

`handmade_deposit_intents` stores an immutable snapshot of the confirmed quote,
the 50% merchandise deposit, shipping and recipient details, a unique QR memo,
status, bank transaction reference, admin confirmation audit fields, and the
eventual order/payment IDs. Money columns use `DECIMAL(12,2)`, matching the
quote/order/payment source definitions. The application must calculate deposit
from merchandise subtotal only, using the existing whole-VND rounding rule;
shipping remains in the balance.

Unique keys prevent QR-reference reuse, bank transaction reuse, confirmation-key
replay, linking one order/payment to multiple intents, and two non-canceled
intents for the same quotation. Canceling an intent releases its generated
`active_quotation_id`; a confirmed intent continues to occupy the quotation.
The existing `orders.custom_request_id` unique key remains the final one-order-
per-request guard. Existing `payments` is not altered.

## Schema metadata supplied for preflight review

The project owner reports that phpMyAdmin showed MariaDB 11.5.2, all seven
source tables using InnoDB, 20/20 migration type checks matching, 30/30 runtime
columns present, 12 foreign keys, the expected order and payment-stage unique
keys, and no `handmade_deposit_intents` table. The payment confirmation key is
reported as `payments.uq_payments_confirmation_key` on `confirmation_key`.
The migration preflight now checks that exact index name and also requires it
to be UNIQUE, have exactly one indexed column, and put `confirmation_key` at
sequence 1. It no longer expects the stale name `uq_payment_confirmation`.

Foreign keys independently retain references to request, quote, customer, admin,
order and payment. The future confirmation transaction must additionally verify
that the quotation belongs to the request/customer and that the selected payment
belongs to the resulting order; this prepared schema does not add composite
indexes to existing tables. It must lock the intent row, create the order and
deposit payment, attach both IDs, and mark the intent confirmed in one InnoDB
transaction. Idempotency must return the already-created order on exact replay.

## Preflight and deployment checklist (future, not performed)

The SQL begins with a stored-procedure preflight that fails closed unless the
server is MariaDB 10.2+, all seven referenced tables (including `users`) exist
as InnoDB, source-expected IDs/money columns and the staged payment schema match,
`orders.uq_orders_custom_request` exists, the payment-stage key and the exact
confirmation-key unique index exist, and the new table does not already exist.
The owner-supplied metadata has not been independently queried by this agent;
full `SHOW CREATE TABLE` review, foreign-key creation against a schema-only test
copy, privileges, and execution of this preflight/migration on an isolated
database remain outstanding. Do not weaken the preflight to force execution.

Before any future execution: stop all order/payment writers, take a complete
consistent backup (schema, rows, routines, triggers and events), verify SHA256,
restore it into a separate database, record `SHOW CREATE TABLE` for all
referenced tables, verify the preflight succeeds, rehearse this DDL and rollback
there, and obtain explicit approval. MariaDB DDL auto-commits; the preflight
procedure may remain if a later statement is interrupted. A rerun will not
automatically drop an existing helper procedure; inspect metadata and remove
only that exact helper procedure after review.

The rollback file only drops the new table when it is empty. Once any intent,
confirmation, transaction reference, order/payment link or customer audit data
exists, do not drop it; preserve the records and use a forward fix. No rollback
was run.

## Tests and implementation boundary

The static migration contract test checks expected columns/constraints and
guards against DML, changes to existing tables, or destructive statements in
the forward migration. The new service tests use an in-memory transaction fake;
they exercise orchestration and rollback logic but do not prove MariaDB lock,
DDL or constraint behavior. Existing `paymentService.depositCents()` tests cover
the current 50%-of-subtotal calculation (shipping is not an input).

`TEST_PLAN.md` lists behavior-level tests that cannot truthfully run until a
transactional intent service exists. In particular, concurrency, rollback,
bank-reference reuse and quote-state authorization remain unimplemented and
untested here.
