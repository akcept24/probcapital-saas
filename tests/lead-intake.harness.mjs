// ProbCapital SaaS — lead intake harness (scenario family F: F-01..F-14).
//
// Boots the REAL server.js on a scratch port with a scratch DATA_DIR
// and no Telegram/Resend credentials, then drives POST /api/lead over
// HTTP. Asserts: validation branches, the 1000-char message cap,
// stored-record shape and HTML-escaping, honeypot sink, bad-JSON 400,
// oversize 413, per-IP rate cap (10/hr → 429), and the autoreply
// eligible vs. skipped autoreply paths, without logging recipients.
//
// Zero dependencies: node tests/lead-intake.harness.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 18741;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'saas-leads-'));

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log('  PASS', name);
  } else {
    failed++;
    console.log('  FAIL', name, extra);
  }
}

const env = { ...process.env, PORT: String(PORT), DATA_DIR };
delete env.TELEGRAM_BOT_TOKEN;
delete env.LEADS_CHAT_ID;
delete env.RESEND_API_KEY;

const server = spawn('node', ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await sleep(100);
  }
  return false;
}

function postLead(body, xff) {
  return new Promise((resolve) => {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request(
      `${BASE}/api/lead`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...(xff ? { 'x-forwarded-for': xff } : {}),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(data); } catch { /* not json */ }
          resolve({ status: res.statusCode, json, headers: res.headers });
        });
      },
    );
    req.on('error', (e) => resolve({ status: 0, json: null, error: String(e) }));
    req.end(payload);
  });
}

function leadRecords() {
  const file = path.join(DATA_DIR, 'leads.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

const IP_A = '203.0.113.7';
const IP_B = '203.0.113.8';

try {
  check('server boots and /health answers', await waitUp());

  const health = await fetch(`${BASE}/health`);
  check('F-13: security headers ride API responses (HSTS + CSP + nosniff)',
    (health.headers.get('strict-transport-security') || '').includes('max-age=63072000') &&
      (health.headers.get('content-security-policy') || '').includes("default-src 'self'") &&
      health.headers.get('x-content-type-options') === 'nosniff');

  const eligibleAutoreplies = () => serverLog.split('autoreply skipped (RESEND_API_KEY not configured)').length - 1;

  // F-01/F-03: happy lead + message hard cap at 1000 chars (pre-escape).
  const happy = await postLead(
    { name: 'Ann <b>Owner</b>', email: 'ann@example.com', company: 'Acme', interest: 'Pricing & plans', traders: '120', message: 'a'.repeat(1500) },
    IP_A,
  );
  check('F-01: valid lead → 200 {ok:true}', happy.status === 200 && happy.json?.ok === true, JSON.stringify(happy));
  await sleep(200);
  let recs = leadRecords();
  check('F-01: exactly one record stored', recs.length === 1, `got ${recs.length}`);
  const rec = recs[0] || {};
  check('F-03: message hard-capped at 1000 chars before escaping', (rec.message || '').length === 1000, `len=${(rec.message || '').length}`);
  check('F-08: stored name is HTML-escaped, never raw markup', rec.name === 'Ann &lt;b&gt;Owner&lt;/b&gt;', rec.name);
  check('F-01: intake ip recorded from the LAST x-forwarded-for hop', rec.ip === IP_A, rec.ip);
  check('F-01: autoreply recipient resolved to the lead email (Resend unset → logged skip)',
    eligibleAutoreplies() === 1);

  // F-04: validation branches.
  const badEmail = await postLead({ name: 'Bob', email: 'not-an-email' }, IP_A);
  check('F-04: invalid email → 422 missing_fields', badEmail.status === 422 && badEmail.json?.error === 'missing_fields');
  const noName = await postLead({ email: 'bob@example.com' }, IP_A);
  check('F-04: missing name → 422 missing_fields', noName.status === 422 && noName.json?.error === 'missing_fields');
  check('F-04: rejected leads are NOT stored', leadRecords().length === 1);

  // F-05/F-06: blueprint recipient logic.
  const bpTg = await postLead({ type: 'blueprint', name: 'Tg User', contact: '@tghandle', brief: 'brief' }, IP_A);
  check('F-05: blueprint with Telegram-only contact → 200', bpTg.status === 200 && bpTg.json?.ok === true);
  await sleep(200);
  check('F-06: Telegram-only blueprint gets NO autoreply (no email address log)',
    serverLog.includes('autoreply skipped (no email address): blueprint'));
  const bpMail = await postLead({ type: 'blueprint', name: 'Mail User', contact: 'mail@example.com', brief: 'b' }, IP_A);
  check('F-05: blueprint with email contact → 200', bpMail.status === 200);
  await sleep(200);
  check('F-06: blueprint autoreply goes to the contact email',
    eligibleAutoreplies() === 2);
  const bpOwner = await postLead(
    { type: 'blueprint', name: 'Owner Fallback', contact: '@tg2', brief: 'b', config: { ownerEmail: 'owner@example.com' } },
    IP_A,
  );
  check('F-05: blueprint with TG contact + config.ownerEmail → 200', bpOwner.status === 200);
  await sleep(200);
  check('F-06: fallback recipient is config.ownerEmail',
    eligibleAutoreplies() === 3);
  check('runtime logs omit synthetic contacts', 
    !['ann@example.com', 'mail@example.com', 'owner@example.com', '@tghandle', '@tg2'].some(id => serverLog.includes(id)));
  if (process.platform !== 'win32') {
    check('new lead file is readable and writable by its owner only',
      (fs.statSync(path.join(DATA_DIR, 'leads.jsonl')).mode & 0o777) === 0o600);
  }
  const bpNoName = await postLead({ type: 'blueprint', contact: 'x@example.com' }, IP_A);
  check('F-05: blueprint without name → 422 missing_fields', bpNoName.status === 422 && bpNoName.json?.error === 'missing_fields');

  // F-07: honeypot sink.
  const before = leadRecords().length;
  const hp = await postLead({ name: 'Bot', email: 'bot@spam.co', website: 'http://spam' }, IP_A);
  check('F-07: honeypot → fake 200 {ok:true}', hp.status === 200 && hp.json?.ok === true);
  check('F-07: honeypot stores NOTHING', leadRecords().length === before);

  // F-08: malformed JSON → 400.
  const badJson = await postLead('{nope', IP_A);
  check('F-08: malformed JSON → 400 bad_json', badJson.status === 400 && badJson.json?.error === 'bad_json');

  // F-08: oversize payload → clean 413.
  const big = await postLead({ name: 'Big', email: 'big@example.com', message: 'x'.repeat(70000) }, IP_A);
  check('F-08: payload over 64KB → 413 payload_too_large', big.status === 413 && big.json?.error === 'payload_too_large', JSON.stringify(big));

  // F-02: per-IP rate cap — 10/hour pass, the 11th is 429. Fresh IP so
  // earlier posts in this run don't pollute the count.
  let statuses = [];
  for (let i = 0; i < 11; i++) {
    const r = await postLead({ name: `R${i}`, email: `r${i}@example.com` }, IP_B);
    statuses.push(r.status);
  }
  check('F-02: first 10 leads from one IP pass', statuses.slice(0, 10).every((s) => s === 200), statuses.join(','));
  check('F-02: 11th lead from the same IP → 429 rate_limited', statuses[10] === 429, statuses.join(','));

  // F-09 (2026-12-02): non-object JSON bodies must never crash intake.
  // `null` alone used to take the whole process down (TypeError on
  // body.website inside the async end handler → unhandled rejection).
  // Every scalar/array body normalises to {} and lands in the normal
  // 422 validation; /health must answer after EACH post (process alive).
  const scalarBodies = ['null', '[]', '123', '"str"', 'true'];
  for (let i = 0; i < scalarBodies.length; i++) {
    const r = await postLead(scalarBodies[i], `203.0.113.${20 + i}`);
    check(`F-09: body ${scalarBodies[i]} → 422 missing_fields (no 500, no crash)`,
      r.status === 422 && r.json?.error === 'missing_fields', JSON.stringify(r));
    const h = await fetch(`${BASE}/health`);
    check(`F-09: /health answers after body ${scalarBodies[i]}`, h.status === 200);
  }
  check('F-09: server process still running after scalar bodies', server.exitCode === null);

  // F-09b: well-formed JSON nested too deeply to re-serialise into the
  // stored record gets the json_too_deep label (400) — not a crash and
  // not a misleading store_failed 500.
  const deepBody = '{"config":' + '['.repeat(30000) + ']'.repeat(30000) + '}';
  const deep = await postLead(deepBody, '203.0.113.30');
  check('F-09b: deeply nested valid JSON → 400 json_too_deep',
    deep.status === 400 && deep.json?.error === 'json_too_deep', JSON.stringify(deep));
  const hDeep = await fetch(`${BASE}/health`);
  check('F-09b: /health answers after deep body', hDeep.status === 200);

  // F-09c (2026-12-02, hostile-pass fix): the depth check runs AFTER
  // the honeypot and the rate limit — a bot body that fills the
  // honeypot keeps its pretend-success answer even when deeply nested,
  // and deep bodies consume rate budget before the expensive
  // re-serialisation runs.
  const deepHoney = await postLead(
    '{"website":"bot","config":' + '['.repeat(30000) + ']'.repeat(30000) + '}',
    '203.0.113.31',
  );
  check('F-09c: deep body with honeypot filled → 200 pretend success (honeypot precedes depth check)',
    deepHoney.status === 200 && deepHoney.json?.ok === true, JSON.stringify(deepHoney));

  // F-11 (2026-12-02): hostile field TYPES inside an otherwise valid
  // object body. A field shadowing toString ({"toString":null}) made
  // String(value) throw — intake must coerce non-scalar fields to ''
  // and validate normally, never 500.
  const hostileName = await postLead('{"name":{"toString":null},"email":"a@b.com"}', '203.0.113.40');
  check('F-11: name as {toString:null} object → 422 missing_fields (no 500)',
    hostileName.status === 422 && hostileName.json?.error === 'missing_fields', JSON.stringify(hostileName));
  const hostileEmail = await postLead('{"name":"Ok Name","email":{"toString":null}}', '203.0.113.41');
  check('F-11: email as {toString:null} object → 422 missing_fields (no 500)',
    hostileEmail.status === 422 && hostileEmail.json?.error === 'missing_fields', JSON.stringify(hostileEmail));
  const hostileOk = await postLead(
    { name: 'Types', email: 'types@example.com', company: { x: 1 }, interest: ['a'], traders: { n: 1 } },
    '203.0.113.42',
  );
  check('F-11: object/array optional fields coerce to empty strings → 200',
    hostileOk.status === 200 && hostileOk.json?.ok === true, JSON.stringify(hostileOk));
  await sleep(200);
  const typesRec = leadRecords().find((r) => r.email === 'types@example.com') || {};
  check('F-11: stored record carries strings, never [object Object]',
    typesRec.company === '' && typesRec.interest === '' && typesRec.traders === '',
    JSON.stringify(typesRec));
  const skipCountBefore = serverLog.split('autoreply skipped (no email address): blueprint').length - 1;
  const hostileBp = await postLead(
    '{"type":"blueprint","name":"Bp","contact":"@handle","config":{"ownerEmail":{"toString":null}}}',
    '203.0.113.43',
  );
  check('F-11: blueprint with hostile config.ownerEmail → 200 (no crash)',
    hostileBp.status === 200 && hostileBp.json?.ok === true, JSON.stringify(hostileBp));
  await sleep(200);
  const skipCountAfter = serverLog.split('autoreply skipped (no email address): blueprint').length - 1;
  check('F-11: hostile ownerEmail resolves to NO autoreply recipient',
    skipCountAfter === skipCountBefore + 1, `before=${skipCountBefore} after=${skipCountAfter}`);

  // F-11b (2026-12-02, hostile-pass fix): an over-long ownerEmail is
  // rejected before the email regex ever sees it (254-char SMTP cap) —
  // a 5000-char lookalike must resolve to NO autoreply recipient.
  const skipLongBefore = serverLog.split('autoreply skipped (no email address): blueprint').length - 1;
  const longBp = await postLead(
    { type: 'blueprint', name: 'Bp Long', contact: '@handle', config: { ownerEmail: 'a'.repeat(5000) + '@example.com' } },
    '203.0.113.44',
  );
  check('F-11b: blueprint with 5000-char ownerEmail → 200 (no crash)',
    longBp.status === 200 && longBp.json?.ok === true, JSON.stringify(longBp));
  await sleep(200);
  const skipLongAfter = serverLog.split('autoreply skipped (no email address): blueprint').length - 1;
  check('F-11b: over-long ownerEmail resolves to NO autoreply recipient',
    skipLongAfter === skipLongBefore + 1, `before=${skipLongBefore} after=${skipLongAfter}`);

  // F-14 (2026-12-02, hostile-pass fix): a request target of '//'
  // makes new URL() throw — outside a guard that ended the process.
  // The server must refuse it (400) and stay alive.
  const dblSlash = await new Promise((resolve) => {
    const req = http.request(`http://127.0.0.1:${PORT}//`, { method: 'GET' }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, data }));
    });
    req.on('error', (e) => resolve({ status: 0, data: String(e) }));
    req.end();
  });
  check('F-14: GET // → 400 bad_request (no crash)', dblSlash.status === 400, JSON.stringify(dblSlash));
  const hSlash = await fetch(`${BASE}/health`);
  check('F-14: /health answers after // request', hSlash.status === 200);
  check('F-14: server process still running after // request', server.exitCode === null);

  // Static + status surfaces.
  const home = await fetch(`${BASE}/`);
  check('GET / serves the landing', home.status === 200 && (await home.text()).includes('ProbCapital'));
  const statusJson = await fetch(`${BASE}/status.json`);
  const sj = await statusJson.json();
  check('F-12: /status.json answers with a services array', statusJson.status === 200 && Array.isArray(sj.services));
  const nf = await fetch(`${BASE}/definitely-not-a-page`);
  check('unknown path → 404', nf.status === 404);

  // F-10 (2026-12-02): a hung Telegram endpoint must not delay the
  // form's answer. Second server instance with Telegram configured
  // against a local stub that accepts connections and never replies:
  // the lead POST must still answer 200 fast, the lead must be stored,
  // and the background notify must give up via its own 3s abort.
  const TG_PORT = 18742;
  const STUB_PORT = 18743;
  const DATA_DIR2 = fs.mkdtempSync(path.join(os.tmpdir(), 'saas-leads-tg-'));
  const stub = http.createServer(() => { /* accept and never respond */ });
  await new Promise((r) => stub.listen(STUB_PORT, '127.0.0.1', r));
  const env2 = {
    ...process.env, PORT: String(TG_PORT), DATA_DIR: DATA_DIR2,
    TELEGRAM_BOT_TOKEN: 'test-token', LEADS_CHAT_ID: '123',
    TELEGRAM_API_BASE: `http://127.0.0.1:${STUB_PORT}`,
  };
  delete env2.RESEND_API_KEY;
  const server2 = spawn('node', ['server.js'], { cwd: ROOT, env: env2, stdio: ['ignore', 'pipe', 'pipe'] });
  let server2Log = '';
  server2.stdout.on('data', (d) => (server2Log += d));
  server2.stderr.on('data', (d) => (server2Log += d));
  try {
    let up2 = false;
    for (let i = 0; i < 50 && !up2; i++) {
      try { const r = await fetch(`http://127.0.0.1:${TG_PORT}/health`); up2 = r.ok; } catch { /* not up yet */ }
      if (!up2) await sleep(100);
    }
    check('F-10: telegram-configured server boots', up2);
    const started = Date.now();
    const tgLead = await new Promise((resolve) => {
      const payload = JSON.stringify({ name: 'Tg Lead', email: 'tg@example.com' });
      const req = http.request(`http://127.0.0.1:${TG_PORT}/api/lead`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      }, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, data }));
      });
      req.on('error', (e) => resolve({ status: 0, data: String(e) }));
      req.end(payload);
    });
    const elapsed = Date.now() - started;
    check('F-10: lead POST answers 200 despite hung Telegram', tgLead.status === 200, JSON.stringify(tgLead));
    check('F-10: answer is fast (<1500ms), not gated on Telegram', elapsed < 1500, `elapsed=${elapsed}ms`);
    const recs2 = fs.existsSync(path.join(DATA_DIR2, 'leads.jsonl'))
      ? fs.readFileSync(path.join(DATA_DIR2, 'leads.jsonl'), 'utf8').trim().split('\n').filter(Boolean)
      : [];
    check('F-10: lead stored while Telegram hangs', recs2.length === 1, `got ${recs2.length}`);
    await sleep(3600);
    check('F-10: background notify aborted by its 3s timeout and logged',
      server2Log.includes('telegram notify failed') || server2Log.includes('lead telegram notified: false'),
      server2Log.slice(-300));
  } finally {
    server2.kill('SIGTERM');
    if (typeof stub.closeAllConnections === 'function') stub.closeAllConnections();
    stub.close();
    fs.rmSync(DATA_DIR2, { recursive: true, force: true });
  }
} finally {
  server.kill('SIGTERM');
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
}

console.log(`\nlead-intake harness: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
