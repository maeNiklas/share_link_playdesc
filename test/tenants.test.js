const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/app');
const { makeContextFactory } = require('../src/config');
const { createMailer } = require('../src/email');

async function startServer({ mailer = createMailer({ mock: true, log: () => {} }) } = {}) {
  const getCtx = makeContextFactory({ mock: true, pgliteDir: '', sessionSecret: 's', missingLinkup: [], inviteExpiryDays: 30 });
  const app = createApp({ getCtx, users: [{ name: 'Niklas', password: 'adminpass' }, { name: 'Lisa', password: 'lisapass' }], sessionSecret: 's', serveStatic: false, mailer });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const call = async (path, { method, body, cookie } = {}) => {
    const r = await fetch(base + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, cookie: (r.headers.get('set-cookie') || '').split(';')[0], body: await r.json() };
  };
  const login = async (name, password) => (await call('/api/login', { body: { name, password } })).cookie;
  return { server, call, login, getCtx, mailer, base };
}

test('the daily run covers every active customer', async () => {
  const getCtx = makeContextFactory({ mock: true, pgliteDir: '', sessionSecret: 's', missingLinkup: [], inviteExpiryDays: 30 });
  const app = createApp({ getCtx, users: [{ name: 'Niklas', password: 'adminpass' }], sessionSecret: 's', cronSecret: 'c', serveStatic: false });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  try {
    const { tenants } = await getCtx.root();
    await tenants.create({ name: 'Gamma', by: 'test' });
    const paused = await tenants.create({ name: 'Delta', by: 'test' });
    await tenants.update(paused.id, { status: 'paused' });
    const r = await fetch(`${base}/api/cron/process`, { headers: { authorization: 'Bearer c' } });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.deepEqual(Object.keys(body.customers).sort(), ['Gamma', 'Mindwile']);
    for (const v of Object.values(body.customers)) assert.equal(v.error, undefined);
  } finally { server.close(); }
});

test('making a new list first judges all new activity against the Context', async () => {
  const { server, call, login, getCtx } = await startServer();
  try {
    const niklas = await login('Niklas', 'adminpass');
    const { db } = await getCtx(1);
    await db.run("INSERT INTO watched_contacts (profile_url, name, headline) VALUES ('https://www.linkedin.com/in/kim', 'Kim Berg', 'CEO')");
    for (let i = 0; i < 40; i++) {
      await db.run(`INSERT INTO linkedin_activities (activity_key, type, source, actor_name, actor_profile_url, text, occurred_at)
        VALUES ($1, 'post', 'watch', 'Kim Berg', 'https://www.linkedin.com/in/kim', $2, now())`, [`kim${i}`, `Post number ${i} about scaling sales`]);
    }
    await call('/api/v2/context', { cookie: niklas, body: { name: 'Offer', content: 'We help companies scale sales.' } });
    const r = await call('/api/v3/today/build', { cookie: niklas, body: { source: 'activity' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.scoring.activities.scored, 40);
    assert.equal(r.body.scoring.activities.remaining, 0);
    assert.deepEqual(r.body.items.map((i) => i.name), ['Kim Berg']);
    assert.equal((await call('/api/v3/activity-level', { cookie: niklas })).body.level, 6);
  } finally { server.close(); }
});

test('users can pick an already connected account once; LinkupAPI callback also completes a link', async () => {
  const { server, call, login } = await startServer();
  try {
    const niklas = await login('Niklas', 'adminpass');
    const lisa = await login('Lisa', 'lisapass');
    assert.equal((await call('/api/me', { cookie: niklas })).body.linkedin.needsConnect, true);
    const { unclaimed } = (await call('/api/linkedin/me', { cookie: niklas })).body;
    assert.deepEqual(unclaimed.map((a) => a.id), ['mock-account'], 'only connected accounts nobody owns');
    assert.equal((await call('/api/linkedin/claim', { cookie: niklas, body: { accountId: 'mock-account' } })).status, 200);
    assert.equal((await call('/api/me', { cookie: niklas })).body.linkedin.needsConnect, false);
    assert.equal((await call('/api/linkedin/claim', { cookie: lisa, body: { accountId: 'mock-account' } })).status, 409);

    // Lisa connects; she closes the tab before coming back – LinkupAPI's callback records it.
    const { url, linkId } = (await call('/api/linkedin/connect', { cookie: lisa, body: {} })).body;
    await fetch(url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'email=lisa%40pd.se' });
    assert.equal((await call('/api/linkup/connected?t=1', { body: { link_id: 'unknown' } })).status, 200);
    await call('/api/linkup/connected?t=1', { body: { link_id: linkId } });
    const me = (await call('/api/me', { cookie: lisa })).body;
    assert.deepEqual(me.linkedin.accounts.map((a) => a.name), ['lisa@pd.se']);
    // Only admins unlink
    assert.equal((await call(`/api/linkedin/owners/${me.linkedin.accounts[0].id}`, { cookie: niklas, method: 'DELETE' })).status, 200);
    assert.equal((await call('/api/me', { cookie: lisa })).body.linkedin.needsConnect, true);
  } finally { server.close(); }
});

test('the invitation email is sent through Resend with the API key', async () => {
  const sent = [];
  const fetchImpl = async (url, opts) => { sent.push({ url, opts }); return { ok: true, json: async () => ({ id: 'em_1' }) }; };
  const m = createMailer({ apiKey: 're_test', from: 'playdesc <hello@playdesc.com>', fetchImpl });
  const r = await m.send({ to: 'a@b.se', subject: 'S', html: '<p>x</p>', text: 'x' });
  assert.deepEqual(r, { sent: true, id: 'em_1' });
  assert.equal(sent[0].url, 'https://api.resend.com/emails');
  assert.equal(sent[0].opts.headers.authorization, 'Bearer re_test');
  assert.deepEqual(JSON.parse(sent[0].opts.body).to, ['a@b.se']);
  const bad = createMailer({ apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ message: 'Domain not verified' }) }) });
  assert.match((await bad.send({ to: 'a@b.se', subject: 'S', text: 'x' })).error, /Domain not verified/);
});

test('making a profile-viewer list fetches new viewers from LinkedIn first and says why it is empty', async () => {
  const { server, call, login } = await startServer();
  try {
    const niklas = await login('Niklas', 'adminpass');
    const r = await call('/api/v3/today/build', { cookie: niklas, body: { source: 'viewers' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const v = r.body.scoring.viewers;
    assert.equal(v.fetched, 2); // the mock's two named viewers; "Someone at Acme" is anonymous
    assert.equal(v.syncError, null);
    assert.equal(v.stats.total, 2);
    assert.equal(v.stats.anonymous, 1);
    assert.ok(v.stats.lastSync);
    // A second list within 30 minutes doesn't fetch again.
    const again = (await call('/api/v3/today/build', { cookie: niklas, body: { source: 'viewers' } })).body.scoring.viewers;
    assert.equal(again.fetched, 0);
  } finally { server.close(); }
});
