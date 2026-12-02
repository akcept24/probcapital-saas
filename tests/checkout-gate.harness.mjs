// Regression harness for the wizard checkout email gate + payload contract
// (public/acme-prop-demo-wizard.html, #checkoutBtn click handler).
//
// It extracts the ACTUAL handler code from the wizard file — from
// `var bpName = ...` through the fetch() call's body line — and runs it
// in a sandbox with stubbed document/state/showToast/fetch, so the check
// exercises the shipped logic, not a copy of it.
//
// Bugs it guards against:
// 1. (2026-10-24) The gate's email regex was double-escaped
//    (/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/), so `\\.` demanded a literal
//    backslash before the TLD and NO real email could ever pass —
//    checkout blocked every buyer with "An email is required for checkout".
// 2. (Codex H1/M1) The payload's config was a verbatim copy of state, so
//    a Telegram handle in the Step-2 owner-contact field (which the form
//    explicitly invites) landed in config.ownerEmail, which the platform
//    intake rejects (422) — and with two different emails, the intake's
//    config-first derivation sent the invoice to the Step-2 address
//    while the page copy promises the blueprint contact. The handler must
//    send config.ownerEmail = the gate-approved email (contact).
//
// Usage: node tests/checkout-gate.harness.mjs [path-to-wizard.html]
// Exit code 0 = all cases behave as expected, 1 = regression.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] || join(here, '..', 'public', 'acme-prop-demo-wizard.html');
const html = readFileSync(file, 'utf8');

const startMarker = "var bpName = document.getElementById('bpName')";
const endMarker = '}).then(function(r){';
const start = html.indexOf(startMarker);
// Anchor the end search after the start: the blueprint form's fetch chain
// uses the same `}).then(function(r){` line earlier in the file.
const end = start === -1 ? -1 : html.indexOf(endMarker, start);
if (start === -1 || end === -1 || end <= start) {
  console.error('FAIL: could not locate the checkout handler block in ' + file);
  process.exit(1);
}
// Close the fetch(url, { ... }) call that the slice leaves open; the
// stubbed fetch never resolves, so the .then chains (not extracted)
// never run.
const handler = html.slice(start, end) + '});';

function runGate({ bpName = '', bpContact = '', legalName = 'Acme Prop LLC', ownerEmail = '', checkoutBtnProps = {} }) {
  const toasts = [];
  const calls = [];
  const opens = [];
  const values = {
    bpName: { value: bpName },
    bpContact: { value: bpContact },
    checkoutNote: { textContent: '' },
    checkoutBtn: { ...checkoutBtnProps },
    checkoutDone: { hidden: true, textContent: '', appendChild() {} },
  };
  const documentStub = {
    getElementById: (id) => values[id] || { value: '', textContent: '' },
    createElement: () => ({}),
    createTextNode: (t) => ({ text: t }),
  };
  const state = { legalName, ownerEmail };
  const showToast = (msg) => toasts.push(msg);
  const fetchStub = (url, opts) => {
    calls.push({ url, opts });
    return { then: () => ({ then: () => ({ catch: () => {} }) }) };
  };
  const windowStub = { open: (url) => { opens.push(url); return {}; } };
  // The shipped handler calls validateAll() after the reopen guard;
  // the gate cases model a valid form, so the stub approves.
  new Function('document', 'state', 'showToast', 'fetch', 'window', 'validateAll', handler)(
    documentStub, state, showToast, fetchStub, windowStub, () => true
  );
  const blocked = toasts.includes('An email is required for checkout');
  let body = null;
  if (calls.length) {
    try { body = JSON.parse(calls[0].opts.body); } catch (e) { body = null; }
  }
  return { blocked, calls, body, opens, toasts };
}

// For pass cases, expectContact is the email BOTH the top-level contact
// and config.ownerEmail must carry (the payload contract, bug #2).
const cases = [
  { name: 'email only in Step-2 company field', input: { ownerEmail: 'owner@acme.com' }, expectBlocked: false, expectContact: 'owner@acme.com' },
  { name: 'email only in final blueprint contact', input: { bpContact: 'boss@acme.com' }, expectBlocked: false, expectContact: 'boss@acme.com' },
  { name: 'no email anywhere', input: {}, expectBlocked: true },
  { name: 'plus-address in final contact', input: { bpContact: 'akcept24+conveyor@gmail.com' }, expectBlocked: false, expectContact: 'akcept24+conveyor@gmail.com' },
  { name: 'plus-address in BOTH fields (the live E2E case)', input: { bpContact: 'akcept24+conveyor@gmail.com', ownerEmail: 'akcept24+conveyor@gmail.com' }, expectBlocked: false, expectContact: 'akcept24+conveyor@gmail.com' },
  { name: 'plus-address in Step-2 only', input: { ownerEmail: 'akcept24+conveyor@gmail.com' }, expectBlocked: false, expectContact: 'akcept24+conveyor@gmail.com' },
  { name: 'telegram handle in contact + email in Step-2', input: { bpContact: '@acmeowner', ownerEmail: 'owner@acme.com' }, expectBlocked: false, expectContact: 'owner@acme.com' },
  { name: 'telegram handle only, no email', input: { bpContact: '@acmeowner' }, expectBlocked: true },
  { name: 'garbage in contact, no email', input: { bpContact: 'not-an-email' }, expectBlocked: true },
  { name: 'H1: blueprint email + Telegram handle in Step-2 (config must not carry the handle)', input: { bpContact: 'boss@acme.com', ownerEmail: '@acmeowner' }, expectBlocked: false, expectContact: 'boss@acme.com' },
  { name: 'H1b: blueprint email + t.me link in Step-2', input: { bpContact: 'boss@acme.com', ownerEmail: 'https://t.me/acmeowner' }, expectBlocked: false, expectContact: 'boss@acme.com' },
  { name: 'M1: two different emails — payload carries the blueprint one in both slots', input: { bpContact: 'alice@a.com', ownerEmail: 'bob@b.com' }, expectBlocked: false, expectContact: 'alice@a.com' },
];

let failures = 0;
for (const c of cases) {
  const r = runGate(c.input);
  const problems = [];
  if (r.blocked !== c.expectBlocked) problems.push('blocked=' + r.blocked + ' (expected ' + c.expectBlocked + ')');
  if (c.expectBlocked) {
    if (r.calls.length !== 0) problems.push('fetch fired ' + r.calls.length + ' time(s) despite the block');
  } else {
    if (r.calls.length !== 1) problems.push('fetch fired ' + r.calls.length + ' time(s) (expected 1)');
    if (!r.body) problems.push('request body did not parse');
    else {
      if (r.body.contact !== c.expectContact) problems.push('body.contact=' + JSON.stringify(r.body.contact) + ' (expected ' + JSON.stringify(c.expectContact) + ')');
      if (!r.body.config || r.body.config.ownerEmail !== c.expectContact) problems.push('config.ownerEmail=' + JSON.stringify(r.body.config && r.body.config.ownerEmail) + ' (expected ' + JSON.stringify(c.expectContact) + ')');
    }
  }
  const ok = problems.length === 0;
  if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + ' — ' + c.name + (ok ? '' : ' | ' + problems.join('; ')));
}

// Reopen pins (2026-12-02): once a checkout succeeded in this session,
// the success path stamps the button (__checkoutCreated/__invoiceUrl)
// and a repeat click must ONLY reopen the stored invoice — a second
// POST would make the platform intake create a duplicate provisioning
// request (and a second invoice) for the same firm.
// The created-orders map only reopens a request whose fingerprint —
// computed over the exact body that would be sent (name, derived
// contact, payload with ownerEmail overwritten by the contact) — was
// recorded when its order was placed. For runGate's stub state
// { legalName: 'Acme Prop LLC', ownerEmail: '' } with bpName '' and
// bpContact 'boss@acme.com' that body is the one fingerprinted here.
const reopenFingerprint = JSON.stringify({
  name: 'Acme Prop LLC', contact: 'boss@acme.com',
  config: { setup: 6000, currency: 'USD', legalName: 'Acme Prop LLC', ownerEmail: 'boss@acme.com' },
});
const reopenCases = [
  { name: 'reopen: repeat click reopens the created invoice, no new request',
    input: { bpContact: 'boss@acme.com', checkoutBtnProps: { __checkoutOrders: { [reopenFingerprint]: 'https://plisio.net/invoice/abc123' } } },
    expectOpens: ['https://plisio.net/invoice/abc123'] },
  { name: 'reopen: created but invoice link unusable — still no duplicate request',
    input: { bpContact: 'boss@acme.com', checkoutBtnProps: { __checkoutOrders: { [reopenFingerprint]: null } } },
    expectOpens: [] },
  { name: 'reopen: same request sent via the Step-2 email instead of the blueprint contact — still no duplicate',
    input: { bpContact: '', ownerEmail: 'boss@acme.com', checkoutBtnProps: { __checkoutOrders: { [reopenFingerprint]: 'https://plisio.net/invoice/abc123' } } },
    expectOpens: ['https://plisio.net/invoice/abc123'] },
];
for (const c of reopenCases) {
  const r = runGate(c.input);
  const problems = [];
  if (r.calls.length !== 0) problems.push('fetch fired ' + r.calls.length + ' time(s) on a repeat click (expected 0)');
  if (JSON.stringify(r.opens) !== JSON.stringify(c.expectOpens)) problems.push('window.open calls=' + JSON.stringify(r.opens) + ' (expected ' + JSON.stringify(c.expectOpens) + ')');
  const ok = problems.length === 0;
  if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + ' — ' + c.name + (ok ? '' : ' | ' + problems.join('; ')));
}

// Session pins (2026-12-02): run the FULL shipped handler — including
// its promise callbacks, which the gate extraction above cuts off —
// against a resolving fetch stub. The first click must create exactly
// one request and stamp the button from the REAL success path; a
// second click must fetch nothing and only reopen. (The seeded-stamp
// cases above pin the guard in isolation; these pin the stamping
// itself, so a success path that stopped stamping would fail here.)
const resetBtnMarker = "document.getElementById('resetBtn').addEventListener";
const fullEnd = start === -1 ? -1 : html.indexOf(resetBtnMarker, start);
let fullHandler = '';
if (fullEnd > start) {
  fullHandler = html.slice(start, fullEnd);
  // Drop the addEventListener closer that terminates the handler in
  // the page; the slice starts inside the callback body.
  fullHandler = fullHandler.slice(0, fullHandler.lastIndexOf('});'));
}
function runCheckoutSession(responseData, opts = {}) {
  const calls = [];
  const opens = [];
  const toasts = [];
  const btn = {};
  const done = { hidden: true, textContent: '', appendChild() {} };
  const values = {
    bpName: { value: 'Boss' },
    bpContact: { value: 'boss@acme.com' },
    checkoutNote: { textContent: '' },
    checkoutBtn: btn,
    checkoutDone: done,
    resetBtn: {},
  };
  const documentStub = {
    getElementById: (id) => values[id] || { value: '', textContent: '' },
    createElement: () => ({}),
    createTextNode: (t) => ({ text: t }),
  };
  const state = { legalName: 'Acme Prop LLC', ownerEmail: '' };
  const showToast = (msg) => toasts.push(msg);
  const fetchStub = (url, o) => {
    calls.push({ url, opts: o });
    return Promise.resolve({
      ok: true,
      json: () => (opts.jsonRejects ? Promise.reject(new Error('invalid json')) : Promise.resolve(responseData)),
    });
  };
  const windowStub = { open: (url) => { opens.push(url); return {}; } };
  const run = () => new Function('document', 'state', 'showToast', 'fetch', 'window', 'validateAll', 'renderPreview', fullHandler)(
    documentStub, state, showToast, fetchStub, windowStub, () => true, () => {}
  );
  return { run, calls, opens, toasts, btn, done, state };
}
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const sessionCases = [
  { name: 'session: success stamps the button; second click reopens, no second request',
    responseData: { invoiceUrl: 'https://plisio.net/invoice/xyz' },
    expectUrl: 'https://plisio.net/invoice/xyz', expectOpensAfterFirst: 1, expectOpensAfterSecond: 2 },
  { name: 'session: OK response with unusable invoice link still stamps (request exists) — no duplicate on re-click',
    responseData: { invoiceUrl: 'https://evil.example.com/x' },
    expectUrl: null, expectOpensAfterFirst: 0, expectOpensAfterSecond: 0 },
  { name: 'session: OK response with UNPARSEABLE body still stamps before json() — no duplicate on re-click',
    responseData: null, jsonRejects: true,
    expectUrl: null, expectOpensAfterFirst: 0, expectOpensAfterSecond: 0 },
];
if (!fullHandler) {
  failures++;
  console.log('FAIL — session pins: could not extract the full checkout handler');
} else {
  const sessionFingerprint = JSON.stringify({
    name: 'Boss', contact: 'boss@acme.com',
    config: { setup: 6000, currency: 'USD', legalName: 'Acme Prop LLC', ownerEmail: 'boss@acme.com' },
  });
  for (const c of sessionCases) {
    const s = runCheckoutSession(c.responseData, { jsonRejects: !!c.jsonRejects });
    s.run();
    await sleepMs(50);
    const problems = [];
    const orders = s.btn.__checkoutOrders || {};
    if (s.calls.length !== 1) problems.push('first click fetch count=' + s.calls.length + ' (expected 1)');
    if (!(sessionFingerprint in orders)) problems.push('success path did not record the order in __checkoutOrders');
    if (orders[sessionFingerprint] !== c.expectUrl) problems.push('recorded invoiceUrl=' + JSON.stringify(orders[sessionFingerprint]) + ' (expected ' + JSON.stringify(c.expectUrl) + ')');
    if (s.opens.length !== c.expectOpensAfterFirst) problems.push('opens after first click=' + s.opens.length + ' (expected ' + c.expectOpensAfterFirst + ')');
    s.run();
    await sleepMs(50);
    if (s.calls.length !== 1) problems.push('second click fetch count=' + s.calls.length + ' (expected still 1)');
    if (s.opens.length !== c.expectOpensAfterSecond) problems.push('opens after second click=' + s.opens.length + ' (expected ' + c.expectOpensAfterSecond + ')');
    const ok = problems.length === 0;
    if (!ok) failures++;
    console.log((ok ? 'PASS' : 'FAIL') + ' — ' + c.name + (ok ? '' : ' | ' + problems.join('; ')));
  }
}

// Changed-configuration pin (2026-12-02, hostile-pass fix): the
// created-orders map must NOT trap the buyer in the old invoice after
// they change the configuration — a click with a new fingerprint
// places the corrected order as a new request and records it too.
// Only a configuration already in the map is duplicate-blocked.
if (fullHandler) {
  const s = runCheckoutSession({ invoiceUrl: 'https://plisio.net/invoice/xyz' });
  s.run();
  await sleepMs(50);
  const problems = [];
  if (s.calls.length !== 1) problems.push('first click fetch count=' + s.calls.length + ' (expected 1)');
  if (Object.keys(s.btn.__checkoutOrders || {}).length !== 1) problems.push('orders recorded after first click=' + Object.keys(s.btn.__checkoutOrders || {}).length + ' (expected 1)');
  s.state.plan = 'Scale';
  s.run();
  await sleepMs(50);
  if (s.calls.length !== 2) problems.push('changed-config click fetch count=' + s.calls.length + ' (expected 2 — corrected order allowed)');
  if (Object.keys(s.btn.__checkoutOrders || {}).length !== 2) problems.push('orders recorded after second click=' + Object.keys(s.btn.__checkoutOrders || {}).length + ' (expected 2)');
  const ok = problems.length === 0;
  if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + ' — session: changed configuration after success places a new order instead of reopening the old invoice' + (ok ? '' : ' | ' + problems.join('; ')));
}

// A→B→A pin (2026-12-02, hostile-pass round 2): returning to an
// earlier configuration must reopen ITS invoice from the map, not
// post it again — a single overwritten stamp would duplicate A.
if (fullHandler) {
  const s = runCheckoutSession({ invoiceUrl: 'https://plisio.net/invoice/xyz' });
  s.run();
  await sleepMs(50);
  s.state.plan = 'Scale';
  s.run();
  await sleepMs(50);
  delete s.state.plan;
  s.run();
  await sleepMs(50);
  const problems = [];
  if (s.calls.length !== 2) problems.push('fetch count after A→B→A=' + s.calls.length + ' (expected 2 — A reopened, not re-posted)');
  if (s.opens.length !== 3) problems.push('opens after A→B→A=' + s.opens.length + ' (expected 3 — A success, B success, A reopen)');
  if (s.opens[2] !== 'https://plisio.net/invoice/xyz') problems.push('third open=' + JSON.stringify(s.opens[2]) + ' (expected the A invoice)');
  const ok = problems.length === 0;
  if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + ' — session: A→B→A reopens the A invoice from the map, no duplicate request' + (ok ? '' : ' | ' + problems.join('; ')));
}

if (failures) {
  console.error('\n' + failures + ' case(s) failed — checkout gate/payload regression.');
  process.exit(1);
}
console.log('\nAll ' + (cases.length + reopenCases.length + sessionCases.length + 2) + ' checkout gate/payload cases pass.');
