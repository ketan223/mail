const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const workspaceAuth = require('../services/workspaceAuth');

test('owner signup, login, logout, and API protection', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-auth-test-'));
  const app = express();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const port = server.address().port;
  const access = workspaceAuth(directory, port);
  app.use(access.checkOrigin);
  app.use('/api/auth', access.auth);
  app.use(access.requireSession);
  app.get('/api/private', (req, res) => res.json({ private: true }));

  const base = `http://127.0.0.1:${port}`;
  const request = (route, options = {}) => fetch(base + route, { redirect: 'manual', ...options });
  const credentials = { email: 'Owner@example.test', password: 'an isolated test passphrase' };
  const authenticate = (mode, body) => request('/api/auth/' + mode, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body)
  });

  assert.equal((await request('/')).headers.get('location'), '/login');
  assert.equal((await request('/api/private')).status, 401);
  assert.equal((await (await request('/api/auth/session')).json()).needsSignup, true);
  assert.equal((await authenticate('signup', { ...credentials, password: 'short' })).status, 400);
  assert.equal((await request('/api/auth/signup', { method: 'POST', headers: { Origin: 'https://external.example.test' } })).status, 403);
  const registered = await authenticate('signup', credentials);
  assert.equal(registered.status, 201);
  const rawCookie = registered.headers.get('set-cookie');
  assert.match(rawCookie, /HttpOnly/i);
  assert.match(rawCookie, /SameSite=Strict/i);
  const cookie = rawCookie.split(';')[0];
  assert.equal((await request('/api/private', { headers: { cookie } })).status, 200);
  assert.equal((await request('/api/private', { headers: { cookie, 'Sec-Fetch-Site': 'same-site' } })).status, 403);
  assert.equal((await authenticate('signup', credentials)).status, 409);
  const owner = JSON.parse(fs.readFileSync(path.join(directory, 'workspace-owner.json'), 'utf8'));
  assert.equal(owner.email, 'owner@example.test');
  assert.match(owner.hash, /^[a-f0-9]{128}$/);
  assert.equal(Object.hasOwn(owner, 'password'), false);

  assert.equal((await request('/api/auth/logout', { method: 'POST', headers: { cookie, Origin: base } })).status, 204);
  assert.equal((await request('/api/private', { headers: { cookie } })).status, 401);
  assert.equal((await authenticate('login', { ...credentials, password: 'wrong' })).status, 401);
  const loggedIn = await authenticate('login', credentials);
  assert.equal(loggedIn.status, 200);
  assert.notEqual(loggedIn.headers.get('set-cookie').split(';')[0], cookie);
});
