const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/app');
const { makeContextFactory } = require('../src/config');
const { createMailer } = require('../src/email');

async function startServer() {
  const getCtx = makeContextFactory({ mock: true, pgliteDir: '', sessionSecret: 's', missingLinkup: [], inviteExpiryDays: 30 });
  const app = createApp({ getCtx, users: [{ name: 'Niklas', password: 'adminpass' }], sessionSecret: 's', serveStatic: false, mailer: createMailer({ mock: true, log: () => {} }) });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const call = async (path, { method, body, cookie, headers } = {}) => {
    const r = await fetch(base + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    return { status: r.status, cookie: (r.headers.get('set-cookie') || '').split(';')[0], body: text ? JSON.parse(text) : null };
  };
  const login = async (name, password) => (await call('/api/login', { body: { name, password } })).cookie;
  return { server, call, login, getCtx, base };
}

const rpc = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, params });
const pathOf = (url) => new URL(url).pathname;

test('every MCP tool runs on an empty customer without errors', async () => {
  const { server, call, login } = await startServer();
  try {
    const niklas = await login('Niklas', 'adminpass');
    const { url } = (await call('/api/mcp/connectors', { cookie: niklas, body: {} })).body;
    const tools = (await call(pathOf(url), { body: rpc('tools/list') })).body.result.tools;
    for (const t of tools) {
      const args = t.inputSchema.required?.includes('profile_url') ? { profile_url: 'https://www.linkedin.com/in/x' } : {};
      const r = (await call(pathOf(url), { body: rpc('tools/call', { name: t.name, arguments: args }) })).body.result;
      assert.ok(!r.isError, `${t.name}: ${r.content[0].text}`);
    }
  } finally { server.close(); }
});
