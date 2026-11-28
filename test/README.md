# Characterization tests

Run from the repository root with `node --test`. Files use the `*.test.js`
naming convention and Node's built-in `node:test` and `node:assert/strict`.
No installation is needed; `npm test` remains the existing placeholder.

`invoice-characterization.test.js` pins pricing, coupon, GST, invoice
HTML, reconciliation and order/preview handler behaviour. Tests named
`CURRENT BEHAVIOUR` deliberately preserve discrepancies, not desired fixes.
Expected money values are explicit examples rather than a second calculation
implementation. These tests describe the software, not tax-law correctness.

`invoice-regression.test.js` checks an explicit mixed-rate, discounted bill
against invoice totals, CGST/SGST, individual line taxes and rendered HTML.
It failed on the original invoice calculation before the fix.

After invoice calculation was shared with pricing, characterization expectations
were updated for HSN rates, percentage/flat coupons, caps, expired/below-minimum
coupons, code normalization, decimal/zero GST rates and per-line rounding.
The route test still records dropped product GST overrides, but now expects
the invoice to match the HSN rate that was actually billed. The reconciliation
test now supplies deliberately inconsistent stored totals instead of relying
on invoice bugs. A separate tax-only discrepancy test preserves the existing
warning/report distinction. Stored-amount recomputation and exact HSN lookup
remain labelled `CURRENT BEHAVIOUR` and are outside this calculation fix.

All fixtures are synthetic and in memory. Route callbacks run directly with
mocked `store.read` and `store.write`; no server is started and `data/db.json`
is never read or written. Node restores the storage mocks after their test.
