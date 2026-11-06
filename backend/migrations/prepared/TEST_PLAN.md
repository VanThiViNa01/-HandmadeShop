# Future isolated tests — not implemented or run as workflow behavior

The pre-order deposit intent service/API is implemented but remains disabled by
default. The tests currently use an in-memory serialized transaction fake; they
are useful for orchestration but do not prove MariaDB's actual lock/index/rollback
behavior. Before enabling any production route, run these scenarios in an
isolated database with the prepared migration applied there and review the live
schema.

1. Given confirmed quote subtotal 400,000 and shipping 30,000, deposit is 200,000;
   total is 430,000 and balance is 230,000. Shipping is excluded from deposit.
2. Sent, adjustment-requested, canceled, or otherwise unconfirmed quote cannot
   create an intent; quote/request/customer ownership must match.
3. Pending intent cannot create an order/payment; only admin confirmation of a
   matching bank receipt may enter the transaction.
4. Any confirmed amount differing from the immutable `deposit_amount` rolls back.
5. Exact confirmation replay returns the same order/payment; it creates no second
   order or payment. Changed replay payload is rejected.
6. Two concurrent admin confirmations for one intent produce exactly one order,
   one deposit payment, one confirmation timestamp and one linked intent.
7. A bank transaction code already assigned to any intent is rejected, including
   when submitted for a second customer/quote.
8. Inject failure after order insert, after payment insert, and before intent
   confirmation; each case leaves no partial order/payment/link/confirmed state.
9. Existing handmade orders and ordinary orders remain readable and their
   current payment workflow is unchanged; no new route is invoked for them.

These are acceptance criteria. Cases 1–8 have mocked coverage in
`tests/handmadeDepositIntentService.test.js`; they still require isolated MariaDB
integration validation. Case 9 is covered only by existing ordinary/multi-stage
payment tests and static feature-off coverage, not by a full regression of every
legacy route.

## Isolated MariaDB execution plan

1. Create a disposable schema with a distinct name such as
   `handmade_shop_deposit_test`; never point migration or application tests at
   `handmade_shop`.
2. Import a schema-only export of the required tables and schema objects, then
   seed synthetic users, requests, confirmed quotes, products, and orders. Do
   not copy customer or payment rows from the live database.
3. Verify the selected database name before migration. Recheck the exact
   preflight prerequisites on the copy, including
   `payments.uq_payments_confirmation_key` as a UNIQUE single-column index on
   `confirmation_key` at sequence 1, and verify the new table is absent.
4. Run the prepared migration only on the disposable schema. Verify its six
   foreign keys, generated active-quotation uniqueness, bank-reference and
   replay uniqueness, audit checks, and application schema-readiness gate.
5. Run deposit creation, exact/changed replay, concurrent confirmation,
   duplicate bank reference, injected transaction failures, balance payment,
   and legacy/ordinary-order compatibility using synthetic fixtures. Use only a
   mocked/demo QR. Keep any test flag in an isolated test process; do not edit
   the active `.env`.
6. Save test output for review. MariaDB DDL auto-commits, so treat the test
   schema as disposable. Use rollback only after confirming its empty-table
   precondition; do not use rollback as a production recovery shortcut.
