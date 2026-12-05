# SePay Handmade payments (prepared, disabled)

Handmade automatic confirmation is a separate Live opt-in. The code fails closed unless all of the following are true:

- `SEPAY_LIVE_MODE=1` and the existing Live webhook credentials/account settings are valid.
- `HANDMADE_PREORDER_DEPOSIT_ENABLED=true` and the existing deposit workflow schema is ready.
- `SEPAY_LIVE_HANDMADE_ENABLED=1`.
- `SEPAY_LIVE_HANDMADE_SCOPE` is either `trial` (the default) or `all`.
- For `trial`, `SEPAY_LIVE_HANDMADE_TRIAL_INTENT_ID` names the single deposit intent approved for trial. For `all`, each payment still has to resolve through one eligible deposit intent and its linked order.
- Migration `014_sepay_handmade_payment.sql` has been reviewed, separately approved, and applied.

Keep `trial` as the fail-safe default. After separate operator approval, `SEPAY_LIVE_HANDMADE_SCOPE=all` enables all otherwise eligible deposit intents and their linked balance payments; it does not change `SEPAY_LIVE_PAYMENT_SCOPE=ready_made`. A deposit transfer must contain the intent's unique `HMDEP...` reference; the subsequent balance transfer must contain the created order's `DH...` order code and link to exactly one confirmed intent. Amount alone never selects an intent or payment stage. The balance amount is derived from the existing payment state and order total, which includes shipping once.

The webhook HMAC, timestamp, inbound transfer, configured bank account, provider transaction uniqueness and transaction locks remain required. Invalid, ambiguous, stale, canceled, wrong-stage, or wrong-amount events are retained as `needs_review`; they do not change Handmade orders or payments. SePay updates payment state only; it does not advance the Handmade production state or mark an order `completed`. Loyalty is awarded only when the existing completion workflow accepts a fully paid order. Legacy Handmade orders created before a deposit intent exists, including orders such as DH000078, remain on the manual/reconciliation path and are not eligible for automatic confirmation.

Before migration execution, freeze database writes and create a fresh, verified SQL backup including the successfully completed Live transactions DH000076 and DH000077. Follow the prepared migration's read-only preflight and postflight. MariaDB DDL may implicitly commit; if the ALTER fails, inspect the actual schema and do not rerun blindly. Do not enable the feature from `.env` until postflight and source schema readiness pass.
