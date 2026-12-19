const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const express = require('express');

const deriveKey = promisify(scrypt);
const sessionDuration = 12 * 60 * 60 * 1000;
const attemptWindow = 15 * 60 * 1000;
const localHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const publicAssets = new Set(['/login', '/auth.html', '/auth.js', '/styles.css', '/workspace.css', '/app.js']);

function workspaceAuth(dataDir, port, { enabled = true } = {}) {
  const ownerFile = path.join(dataDir, 'workspace-owner.json');
  const cookieName = `resume_workspace_${Number(port)}`;
  const cookieOptions = { httpOnly: true, sameSite: 'strict', path: '/' };
  const sessions = new Map();
  const auth = express.Router();
  let attempts = 0;
  let attemptUntil = 0;
  let verifying = false;

  function sessionToken(req) {
    return (req.headers.cookie || '').split(';').map(value => value.trim())
      .find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  }

  function activeSession(req) {
    const token = sessionToken(req);
    const session = sessions.get(token);
    if (session?.expiresAt > Date.now()) return session;
    if (session) sessions.delete(token);
    return null;
  }

  function startSession(req, res, email) {
    const now = Date.now();
    for (const [token, session] of sessions) {
      if (session.expiresAt <= now) sessions.delete(token);
    }
    sessions.delete(sessionToken(req));
    const token = randomBytes(32).toString('hex');
    sessions.set(token, { email, expiresAt: now + sessionDuration });
    res.cookie(cookieName, token, { ...cookieOptions, secure: req.secure, maxAge: sessionDuration });
  }

  function checkOrigin(req, res, next) {
    res.set('X-Frame-Options', 'DENY');
    const host = req.get('Host') || '';
    if (!localHost.test(host)) return res.status(403).send('Open the workspace using its localhost address.');
    const fetchSite = req.get('Sec-Fetch-Site');
    const origin = req.get('Origin');
    const changesState = !['GET', 'HEAD'].includes(req.method);
    if ((changesState || /^\/api(?:\/|$)/i.test(req.path)) &&
        ((fetchSite && !['same-origin', 'none'].includes(fetchSite)) || (origin && origin !== `${req.protocol}://${host}`))) {
      return res.status(403).json({ error: 'Open the workspace to complete this request.' });
    }
    next();
  }

  function passwordHash(password, salt) {
    return deriveKey(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 150 * 1024 * 1024 });
  }

  function processCredentials(signup) {
    return async (req, res) => {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = req.body?.password;
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
          typeof password !== 'string' || password.length > 128 || password.length < (signup ? 15 : 1)) {
        return res.status(400).json({ error: signup ? 'Enter a valid email and a password of 15–128 characters.' : 'Enter your email and password.' });
      }
      const now = Date.now();
      if (attemptUntil <= now) {
        attempts = 0;
        attemptUntil = now + attemptWindow;
      }
      if (verifying || attempts >= 10) {
        res.set('Retry-After', String(verifying ? 1 : Math.ceil((attemptUntil - now) / 1000)));
        return res.status(429).json({ error: verifying ? 'Another sign-in request is in progress.' : 'Too many attempts. Try again in a few minutes.' });
      }
      if (signup && fs.existsSync(ownerFile)) return res.status(409).json({ error: 'The workspace owner already exists. Sign in to continue.' });
      verifying = true;
      attempts++;
      try {
        if (signup) {
          const salt = randomBytes(16);
          const hash = await passwordHash(password, salt);
          fs.writeFileSync(ownerFile, JSON.stringify({ email, salt: salt.toString('hex'), hash: hash.toString('hex') }), { flag: 'wx', mode: 0o600 });
        } else {
          if (!fs.existsSync(ownerFile)) return res.status(409).json({ error: 'Create the workspace owner account first.' });
          const owner = JSON.parse(fs.readFileSync(ownerFile, 'utf8'));
          const expected = Buffer.from(owner.hash, 'hex');
          const hash = await passwordHash(password, Buffer.from(owner.salt, 'hex'));
          if (expected.length !== hash.length || !timingSafeEqual(hash, expected) || owner.email !== email) {
            return res.status(401).json({ error: 'Email or password is incorrect.' });
          }
        }
        attempts = 0;
        startSession(req, res, email);
        return res.status(signup ? 201 : 200).json({ email });
      } catch (err) {
        if (err.code === 'EEXIST') return res.status(409).json({ error: 'The workspace owner already exists. Sign in to continue.' });
        console.error('[WORKSPACE AUTH]', err.code || err.name);
        return res.status(500).json({ error: 'Could not access the workspace account.' });
      } finally {
        verifying = false;
      }
    };
  }

  auth.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  auth.get('/session', (req, res) => {
    const session = activeSession(req);
    res.json({ enabled, email: session?.email || null, needsSignup: enabled && !fs.existsSync(ownerFile) });
  });
  auth.use((req, res, next) => enabled ? next() : res.sendStatus(404));
  auth.post('/signup', express.json({ limit: '4kb' }), processCredentials(true));
  auth.post('/login', express.json({ limit: '4kb' }), processCredentials(false));
  auth.post('/logout', (req, res) => {
    sessions.delete(sessionToken(req));
    res.clearCookie(cookieName, { ...cookieOptions, secure: req.secure });
    res.sendStatus(204);
  });
  auth.use((req, res) => res.status(404).json({ error: 'Authentication route not found.' }));
  auth.use((err, req, res, next) => res.status(err.status === 413 ? 413 : 400).json({ error: 'Invalid authentication request.' }));

  function requireSession(req, res, next) {
    if (!enabled) {
      if (/^\/(?:login|auth\.html)\/?$/i.test(req.path)) return res.redirect('/');
      if (/^\/api(?:\/|$)/i.test(req.path)) res.set('Cache-Control', 'no-store');
      return next();
    }
    if (['GET', 'HEAD'].includes(req.method) && publicAssets.has(req.path.toLowerCase())) return next();
    res.set('Cache-Control', 'no-store');
    if (activeSession(req)) return next();
    if (/^\/api(?:\/|$)/i.test(req.path)) return res.status(401).json({ error: 'Sign in to access the workspace.' });
    return res.redirect('/login');
  }

  return { auth, checkOrigin, requireSession };
}

module.exports = workspaceAuth;
