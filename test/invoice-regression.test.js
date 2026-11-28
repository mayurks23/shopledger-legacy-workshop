var test = require('node:test');
var assert = require('node:assert/strict');
var invoice = require('../lib/invoice');

test('REGRESSION: invoice total and GST breakdown match the billed mixed-rate discounted order', function () {
  // Synthetic bill: FLAT50 allocates 10/15/25 across these three lines.
  // Taxable amounts 190/285/475 incur GST 9.50/34.20/85.50.
  var order = {
    id: 1, date: '01/04/2026', customer: 'Test customer', coupon: 'FLAT50',
    subtotal: 1000, discount: 50, tax: 129.2, total: 1079.2,
    items: [
      { id: 1, name: 'Test rice', hsn: '1006', price: 200, qty: 1 },
      { id: 2, name: 'Test butter', hsn: '0405', price: 300, qty: 1 },
      { id: 3, name: 'Test tea', hsn: '0902', price: 250, qty: 2 }
    ]
  };
  var before = structuredClone(order);
  var printed = invoice.computeInvoiceFigures(order);
  assert.deepEqual({ subtotal: printed.subtotal, discount: printed.discount,
    tax: printed.tax, cgst: printed.cgst, sgst: printed.sgst, total: printed.total },
  { subtotal: 1000, discount: 50, tax: 129.2, cgst: 64.6, sgst: 64.6, total: 1079.2 });
  assert.deepEqual(printed.rows.map(function (row) {
    return [row.gstPercent, row.line, row.lineTax];
  }), [[5, 200, 9.5], [12, 300, 34.2], [18, 500, 85.5]]);
  var html = invoice.render(order);
  assert.match(html, /<td>CGST \+ SGST \(Total GST\)<\/td><td class="r">₹129\.20<\/td>/);
  assert.match(html, /<td>Invoice Total<\/td><td class="r">₹1079\.20<\/td>/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
  assert.deepEqual(order, before);
});
