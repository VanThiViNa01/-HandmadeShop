# Multi-payment deployment (not executed by implementation)

The new application refuses payment creation/confirmation until the schema passes
its compatibility check. Deploy during a maintenance window. Do not start a new
application against the old schema for normal checkout traffic.

## Before production approval

1. Stop ALL order/payment writers, including old app processes and admin sessions.
2. Record `SHOW CREATE TABLE orders`, `SHOW CREATE TABLE payments`, payment rows
   ordered by ID, totals per status/order, and order payment statuses. Secure the
   exports: they contain customer data. Record application versions.
3. Dump the complete database with a transaction-consistent MariaDB backup,
   including schema, data, triggers, routines and events. Do not pass passwords on
   a command line. Calculate SHA256, and test restoration in a separate database.
4. Run automated tests in a dedicated `handmade_payment_test_*` database. Also
   rehearse against the restored full database and manually exercise both UIs.
5. Review orders with empty/invalid payment status, failed attempts, partial or
   mismatched sums. No migration in this change repairs those records. They stay
   blocked for manual reconciliation; do not invent historical audit metadata.
6. Review migration SQL and obtain the user's explicit production approval.

## Reviewed migration commands

`node scripts/prepareMultiPayments.js` is a read-only preflight. It reports payment
IDs requiring review, count and a SHA256 of original payment columns.

Only after approval, set these environment values in the deployment session:
`ALLOW_MULTI_PAYMENT_MIGRATION=yes`, `PAYMENT_WRITES_STOPPED=yes`,
`PAYMENT_RESTORE_TESTED=yes`, `PAYMENT_BACKUP_PATH` and `PAYMENT_BACKUP_SHA256`.
Then `node scripts/prepareMultiPayments.js --apply` performs DDL.
These acknowledgements are operational gates, not proof of a valid backup.

The migration adds nullable metadata (no backfill), adds a nonunique order index
before dropping `uq_payments_order`, and adds unique order/stage and confirmation
key indexes. It never updates/deletes payment rows, never narrows enums, and never
activates the separate Handmade proposal workflow. MariaDB DDL auto-commits;
inspect actual schema after interruption and rerun only after review.

Verify original payment hashes/counts and per-order totals, original order rows,
foreign keys, indexes and schema gate before reopening writes. A failed hash
comparison is a stop condition, not permission to restore automatically.

## Rollback

Keep writers stopped and take a fresh backup before rollback.
Before new receipts exist, restore the recorded old index/schema only after
checking every order still has at most one payment. Added nullable columns may
remain; do not needlessly drop audit data. Application and schema must be deployed
together because the old app cannot safely handle multiple payments.

After an order has multiple receipts, NEVER recreate `UNIQUE(order_id)` and never
delete/merge receipts to fit it. Prefer a forward fix or a compatible application
release. Restoring the pre-migration full database requires explicit approval and
a reconciled preservation/replay plan for every post-backup order and receipt.
There is intentionally no automatic destructive down migration.

## Historical records and API

Historical `payment_stage=NULL` records stay unchanged during migration. A single
paid historical deposit is usable only when amount, paid_at and stored order
status agree. A pending historical row may be confirmed only when its original
amount exactly matches the requested next stage. Confirmation adds audit metadata
but does not change that amount. Other cases return 409 without writes.

`PATCH /api/orders/admin/:id/payment/confirm` requires `payment_scope` (`deposit`,
`balance`, `full`), `amount`, `expected_paid_amount`, and `confirmation_key`.
Reuse the SAME payload/key after an uncertain response. The UI retains the key in
the open confirmation dialog. A different key for an already-completed stage is
rejected. A key reused with changed order/stage/amount/paid-before is rejected.
Only an authenticated admin confirmation sets `paid`. Payment details expose no
confirmation keys to customers. Amounts use exact integer cents internally;
deposit is rounded to whole VND as before, with shipping in the balance.

## Tests

`npm run test:payments` and `npm run test:handmade-workflow` use no production DB.
Integration test is opt-in: `RUN_PAYMENT_DB_TESTS=yes node --test
tests/paymentDatabase.test.js`. It uses `PAYMENT_TEST_HOST`, `PAYMENT_TEST_USER`,
`PAYMENT_TEST_PASSWORD` (not the app database config), creates a uniquely named
`handmade_payment_test_*` database and leaves it for inspection. It does not select
the app database, load `.env`, or drop any database. Remove the specific test
database later only after separately verifying its name and ownership.
