const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { createApp } = require('../src/app');
const { makeContextFactory } = require('../src/config');
const { createMailer } = require('../src/email');
const { hashPassword } = require('../src/users');
const { accessFor, swedishMidnight } = require('../src/billing');
const { verifyStripeSignature, formEncode } = require('../src/stripe');

async function startServer() {
  const getCtx = makeContextFactory({ mock: true, pgliteDir: '', sessionSecret: 's', missingLinkup: [], inviteExpiryDays: 30 });
  const app = createApp({ getCtx, users: [{ name: 'Niklas', password: 'adminpass' }], sessionSecret: 's', cronSecret: 'cron', serveStatic: false, mailer: createMailer({ mock: true, log: () => {} }) });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const call = async (path, { method, body, cookie, headers, raw } = {}) => {
    const r = await fetch(base + path, { method: method || (body || raw ? 'POST' : 'GET'), headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers }, body: raw || (body ? JSON.stringify(body) : undefined) });
    return { status: r.status, body: await r.json().catch(() => ({})), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  };
  const admin = (await call('/api/login', { body: { name: 'Niklas', password: 'adminpass' } })).cookie;
  return { server, call, admin, getCtx };
}
const day = (offsetDays) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm' }).format(new Date(Date.now() + offsetDays * 86400e3));

test('access: free, free until a date, then card payment required; invoice customers are never locked', () => {
  assert.equal(accessFor({ id: 1 }).locked, false);
  assert.equal(accessFor({ id: 2, plan: 'free' }).state, 'free');
  assert.equal(accessFor({ id: 2, plan: 'free', paid_from: day(10) }).state, 'trial');
  const due = accessFor({ id: 2, plan: 'free', paid_from: day(0) });
  assert.deepEqual([due.state, due.locked], ['payment_required', true]);
  assert.equal(accessFor({ id: 2, plan: 'free', paid_from: day(-3), subscription_status: 'active' }).locked, false);
  assert.equal(accessFor({ id: 2, plan: 'free', paid_from: day(-3), subscription_status: 'past_due' }).locked, false);
  assert.equal(accessFor({ id: 2, plan: 'free', paid_from: day(-3), subscription_status: 'canceled' }).locked, true);
  assert.equal(accessFor({ id: 3, plan: 'paid' }).state, 'invoice');
  assert.equal(accessFor({ id: 3, plan: 'paid', billing_method: 'stripe' }).locked, true);
  // Midnight Swedish time: winter UTC+1, summer UTC+2.
  assert.equal(swedishMidnight('2027-01-15').toISOString(), '2027-01-14T23:00:00.000Z');
  assert.equal(swedishMidnight('2027-07-15').toISOString(), '2027-07-14T22:00:00.000Z');
});

test('Stripe helpers: nested form encoding and webhook signatures', () => {
  assert.equal(decodeURIComponent(formEncode({ line_items: [{ price_data: { unit_amount: 149500 }, quantity: 1 }], expand: ['subscription'] }).join('&')),
    'line_items[0][price_data][unit_amount]=149500&line_items[0][quantity]=1&expand[0]=subscription');
  const body = Buffer.from('{"a":1}');
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', 'whsec_x').update(`${t}.${body}`).digest('hex');
  assert.equal(verifyStripeSignature('whsec_x', `t=${t},v1=${sig}`, body), true);
  assert.equal(verifyStripeSignature('whsec_x', `t=${t},v1=${'0'.repeat(64)}`, body), false);
  assert.equal(verifyStripeSignature('whsec_x', `t=${t - 3600},v1=${sig}`, body), false);
});

test('the subscription follows the number of LinkedIn accounts (extra accounts beyond the included three)', async () => {
  const { server, getCtx } = await startServer();
  try {
    const { tenants, billing, db } = await getCtx.root();
    const t = await tenants.create({ name: 'Grow AB', by: 'test', plan: 'paid', billingMethod: 'stripe' });
    await db.run(`UPDATE platform.tenants SET account_ids = '["a","b","c","d"]'::jsonb WHERE id = $1`, [t.id]);
    tenants.invalidate();
    const co = await billing.checkout(t.id, { origin: 'http://x' });
    await billing.confirm(t.id, new URL(co.url).searchParams.get('session_id'));
    let row = await tenants.get(t.id, { fresh: true });
    assert.equal(row.subscription_extra_qty, 1);
    await db.run(`UPDATE platform.tenants SET account_ids = '["a","b","c","d","e","f"]'::jsonb WHERE id = $1`, [t.id]);
    tenants.invalidate();
    assert.deepEqual(await billing.syncQuantity(t.id), { updated: 3 });
    assert.deepEqual(await billing.syncQuantity(t.id), { unchanged: 3 });
    await db.run(`UPDATE platform.tenants SET account_ids = '["a","b"]'::jsonb WHERE id = $1`, [t.id]);
    tenants.invalidate();
    assert.deepEqual(await billing.syncQuantity(t.id), { updated: 0 });
    row = await tenants.get(t.id, { fresh: true });
    assert.equal(row.subscription_extra_qty, 0);
  } finally {
    server.close();
  }
});
