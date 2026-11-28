var test = require('node:test');
var assert = require('node:assert/strict');
var pricing = require('../lib/pricing');
var tax = require('../lib/tax');
var coupons = require('../lib/coupons');
var invoice = require('../lib/invoice');
var reports = require('../lib/reports');
var orders = require('../lib/orders');
var store = require('../lib/store');
var orderRouter = require('../routes/orders');
var reportRouter = require('../routes/reports');

// Synthetic fixtures only. No server, filesystem fixtures, or real store calls.
function line(id, price, hsn, extra) {
  return Object.assign({ id: id, sku: 'TEST-' + id, name: 'Test item ' + id,
    price: price, qty: 1, hsn: hsn }, extra || {});
}

function billedOrder(items, coupon) {
  var totals = pricing.computeTotals(items, coupon || '');
  return orders.add({ nextOrderId: 1, orders: [] }, Object.assign({}, totals, {
    date: '01/04/2026', customer: 'Test customer', items: items, coupon: coupon || ''
  }));
}

function figures(value) {
  return { subtotal: value.subtotal, discount: value.discount, tax: value.tax,
    total: value.total };
}

// Invoke the existing POST callback directly: no sockets or app.listen().
function post(router, path, body) {
  var layer = router.stack.find(function (entry) {
    return entry.route && entry.route.path === path && entry.route.methods.post;
  });
  assert.ok(layer, 'POST handler exists: ' + path);
  var result = { status: 200 };
  var response = {
    status: function (code) { result.status = code; return response; },
    json: function (value) { result.body = value; return response; }
  };
  layer.route.stack[0].handle({ body: body }, response);
  return result;
}

test('Pricing apportions FLAT50 across mixed GST slabs before taxing each line', function () {
  var totals = pricing.computeTotals([
    line(1, 200, '1006'), line(2, 300, '0405'), line(3, 500, '0902')
  ], 'FLAT50');
  assert.deepEqual(figures(totals), { subtotal: 1000, discount: 50, tax: 129.2, total: 1079.2 });
  assert.equal(totals.taxable, 950);
  assert.deepEqual([totals.cgst, totals.sgst], [64.6, 64.6]);
  assert.deepEqual(totals.lines.map(function (row) {
    return [row.gstPercent, row.discount, row.taxable, row.tax, row.net];
  }), [[5, 10, 190, 9.5, 199.5], [12, 15, 285, 34.2, 319.2], [18, 25, 475, 85.5, 560.5]]);
});

test('Coupon validation normalizes codes and enforces minimum, active flag and cap', function () {
  var valid = coupons.validate(' save10 ', 2000);
  assert.equal(valid.valid, true);
  assert.equal(valid.code, 'SAVE10');
  assert.equal(valid.discount, 150);
  assert.deepEqual(coupons.validate('', 0), { valid: true, code: '', discount: 0 });
  assert.deepEqual(coupons.validate('NO_SUCH_CODE', 1000), {
    valid: false, error: 'Invalid coupon code: NO_SUCH_CODE'
  });
  assert.deepEqual(coupons.validate('SAVE10', 499), {
    valid: false, error: 'Coupon SAVE10 requires a minimum order subtotal of ₹500'
  });
  assert.deepEqual(coupons.validate('DIWALI20', 1000), {
    valid: false, error: 'Coupon DIWALI20 has expired'
  });
});

test('An undiscounted 18% HSN order matches its invoice and reconciliation', function () {
  var order = billedOrder([line(1, 100, '0902')]);
  assert.deepEqual(figures(order), { subtotal: 100, discount: 0, tax: 18, total: 118 });
  assert.deepEqual(figures(invoice.computeInvoiceFigures(order)), figures(order));
  var recon = reports.getGstReconciliation({ orders: [order] });
  assert.equal(recon.totalChecked, 1);
  assert.equal(recon.mismatchCount, 0);
  assert.equal(recon.rows[0].matched, true);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('Invoice uses the billed HSN slabs for saved lines', function () {
  var order = billedOrder([
    line(1, 100, '1006'), line(2, 100, '0405'), line(3, 100, '0902')
  ]);
  assert.deepEqual(figures(order), { subtotal: 300, discount: 0, tax: 35, total: 335 });
  var printed = invoice.computeInvoiceFigures(order);
  assert.deepEqual(figures(printed), { subtotal: 300, discount: 0, tax: 35, total: 335 });
  assert.deepEqual([printed.cgst, printed.sgst], [17.5, 17.5]);
  assert.deepEqual(printed.rows.map(function (row) { return row.gstPercent; }), [5, 12, 18]);
  var html = invoice.render(order);
  assert.match(html, /<td>CGST \+ SGST \(Total GST\)<\/td><td class="r">₹35\.00<\/td>/);
  assert.match(html, /<td>Invoice Total<\/td><td class="r">₹335\.00<\/td>/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('Percent coupon invoice matches both the billed total and GST', function () {
  var order = billedOrder([line(1, 1000, '0902')], 'SAVE10');
  assert.deepEqual(figures(order), { subtotal: 1000, discount: 100, tax: 162, total: 1062 });
  var printed = invoice.computeInvoiceFigures(order);
  assert.deepEqual(figures(printed), { subtotal: 1000, discount: 100, tax: 162, total: 1062 });
  assert.deepEqual([printed.cgst, printed.sgst], [81, 81]);
  var recon = reports.getGstReconciliation({ orders: [order] });
  assert.equal(recon.mismatchCount, 0);
  assert.equal(recon.totalDelta, 0);
  assert.equal(recon.rows[0].delta, 0);
  assert.equal(recon.rows[0].matched, true);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('Invoice applies SAVE10 cap before taxing the discounted amount', function () {
  var order = billedOrder([line(1, 2000, '0902')], 'SAVE10');
  assert.deepEqual(figures(order), { subtotal: 2000, discount: 150, tax: 333, total: 2183 });
  assert.deepEqual(figures(invoice.computeInvoiceFigures(order)), {
    subtotal: 2000, discount: 150, tax: 333, total: 2183
  });
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('Flat coupon reduces invoice taxable amount just as it does billing', function () {
  var order = billedOrder([line(1, 500, '0902')], 'FLAT50');
  assert.deepEqual(figures(order), { subtotal: 500, discount: 50, tax: 81, total: 531 });
  assert.deepEqual(figures(invoice.computeInvoiceFigures(order)), {
    subtotal: 500, discount: 50, tax: 81, total: 531
  });
});

[
  { label: 'expired DIWALI20', price: 1000, coupon: 'DIWALI20', discount: 0, total: 1180 },
  { label: 'SAVE10 below minimum', price: 100, coupon: 'SAVE10', discount: 0, total: 118 },
  { label: 'FLAT50 below minimum and larger than subtotal', price: 20, coupon: 'FLAT50', discount: 0, total: 23.6 }
].forEach(function (example) {
  test('Invoice ignores ' + example.label + ' consistently with pricing', function () {
    // Deliberately synthetic persisted order: creation would reject this coupon.
    var order = billedOrder([line(1, example.price, '0902')], example.coupon);
    assert.equal(coupons.validate(example.coupon, example.price).valid, false);
    assert.equal(order.discount, 0);
    var printed = invoice.computeInvoiceFigures(order);
    assert.equal(printed.discount, example.discount);
    assert.equal(printed.total, example.total);
  });
});

test('Invoice normalizes an existing order coupon code consistently with pricing', function () {
  var order = billedOrder([line(1, 1000, '0902')], ' save10 ');
  assert.equal(order.discount, 100);
  assert.deepEqual(figures(invoice.computeInvoiceFigures(order)), {
    subtotal: 1000, discount: 100, tax: 162, total: 1062
  });
});

test('CURRENT BEHAVIOUR: invoice recomputes amounts instead of preserving stored billing figures', function () {
  var order = { id: 1, items: [line(1, 100, '0902')], coupon: '',
    subtotal: 80, discount: 5, tax: 10, total: 85 };
  var before = structuredClone(order);
  assert.deepEqual(figures(invoice.computeInvoiceFigures(order)), {
    subtotal: 100, discount: 0, tax: 18, total: 118
  });
  invoice.render(order);
  assert.deepEqual(order, before, 'Rendering does not overwrite the recorded bill');
});

[
  { rate: 5, billedTax: 5, invoiceTax: 5, percent: 5 },
  { rate: 0.05, billedTax: 5, invoiceTax: 5, percent: 5 },
  { rate: 0, billedTax: 0, invoiceTax: 0, percent: 0 }
].forEach(function (example) {
  test('Invoice and pricing interpret gstRate ' + example.rate + ' consistently', function () {
    var order = billedOrder([line(1, 100, '0902', { gstRate: example.rate })]);
    assert.equal(order.tax, example.billedTax);
    var printed = invoice.computeInvoiceFigures(order);
    assert.equal(printed.tax, example.invoiceTax);
    assert.equal(printed.rows[0].gstPercent, example.percent);
  });
});

test('CURRENT BEHAVIOUR: HSN lookup requires an exact code, not the documented prefix', function () {
  assert.equal(tax.getRateForItem({ hsn: '1006' }), 0.05);
  assert.equal(tax.getRateForItem({ hsn: '100630' }), 0.18);
  assert.equal(tax.getRateForItem({ hsn: 'UNKNOWN' }), 0.18);
});

test('Invoice rounds tax per line and splits the rounded total just as billing does', function () {
  var order = billedOrder([line(1, 0.03, '0902'), line(2, 0.03, '0902')]);
  assert.deepEqual(figures(order), { subtotal: 0.06, discount: 0, tax: 0.02, total: 0.08 });
  var printed = invoice.computeInvoiceFigures(order);
  assert.deepEqual(figures(printed), { subtotal: 0.06, discount: 0, tax: 0.02, total: 0.08 });
  assert.deepEqual(printed.rows.map(function (row) { return row.lineTax; }), [0.01, 0.01]);
  assert.deepEqual([printed.cgst, printed.sgst], [0.01, 0.01]);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('Reconciliation excludes cancelled orders, includes pending, and sums absolute total differences', function () {
  var positive = billedOrder([line(1, 100, '1006')]);
  var negative = billedOrder([line(2, 2000, '0902')], 'SAVE10');
  // Intentionally inconsistent saved totals preserve reconciliation coverage
  // independently of the now-correct invoice calculation.
  positive.total = 92;
  negative.total = 2242;
  negative.id = 2;
  negative.status = 'pending';
  var cancelled = billedOrder([line(3, 100, '0405')]);
  cancelled.id = 3;
  cancelled.status = 'cancelled';
  var recon = reports.getGstReconciliation({ orders: [positive, negative, cancelled] });
  assert.equal(recon.totalChecked, 2);
  assert.equal(recon.mismatchCount, 2);
  assert.equal(recon.totalDelta, 72);
  assert.deepEqual(recon.rows.map(function (row) {
    return [row.orderId, row.delta, row.matched];
  }), [[1, 13, false], [2, -59, false]]);
});

test('CURRENT BEHAVIOUR: handlers drop product gstRate; invoice now matches the billed HSN rate', function (t) {
  var db = { products: [line(1, 100, '1006', { gstRate: 12, stock: 10, reserved: 0 })],
    orders: [], customers: [], auditLog: [], nextOrderId: 1 };
  // Both persistence methods are replaced before any handler executes.
  t.mock.method(store, 'read', function () { return db; });
  var write = t.mock.method(store, 'write', function (value) { assert.equal(value, db); });
  var payload = { items: [{ id: 1, qty: 1, price: 999 }], coupon: '', paymentMode: 'cash' };
  var preview = post(reportRouter, '/pricing/preview', payload);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.totals.tax, 5);
  assert.equal(preview.body.totals.total, 105);
  var placed = post(orderRouter, '/orders', payload);
  assert.equal(placed.status, 201);
  assert.deepEqual(figures(placed.body), { subtotal: 100, discount: 0, tax: 5, total: 105 });
  assert.deepEqual(placed.body.items, [line(1, 100, '1006')]);
  assert.equal(Object.hasOwn(placed.body, 'cgst'), false);
  assert.equal(Object.hasOwn(placed.body, 'sgst'), false);
  assert.equal(Object.hasOwn(placed.body, 'lines'), false);
  assert.equal(db.orders[0], placed.body);
  assert.equal(write.mock.callCount(), 1);
  assert.deepEqual(figures(invoice.computeInvoiceFigures(placed.body)), {
    subtotal: 100, discount: 0, tax: 5, total: 105
  });
});

test('CURRENT BEHAVIOUR: stored tax-only discrepancy is flagged by reconciliation but not invoice warning', function () {
  var order = billedOrder([line(1, 100, '0902')]);
  order.tax = 17;
  var recon = reports.getGstReconciliation({ orders: [order] });
  assert.equal(recon.mismatchCount, 1);
  assert.equal(recon.totalDelta, 0);
  assert.equal(recon.rows[0].matched, false);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});
