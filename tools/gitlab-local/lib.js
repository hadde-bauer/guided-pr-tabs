'use strict';
// Shared helpers for the local GitLab scripts: .env loading and a small API client.
const fs = require('fs');
const path = require('path');

const ENV_FILE = path.join(__dirname, '.env');

function loadEnv() {
  if (!fs.existsSync(ENV_FILE)) throw new Error(`${ENV_FILE} is missing: run tools/gitlab-local/gitlab.sh up`);
  const env = {};
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

function setEnvValue(key, value) {
  const text = fs.readFileSync(ENV_FILE, 'utf8');
  const re = new RegExp(`^${key}=.*$`, 'm');
  fs.writeFileSync(ENV_FILE, re.test(text) ? text.replace(re, `${key}=${value}`) : `${text.trimEnd()}\n${key}=${value}\n`);
}

function client(baseUrl, token) {
  return async function api(method, route, body) {
    const res = await fetch(`${baseUrl}/api/v4${route}`, {
      method,
      headers: { 'PRIVATE-TOKEN': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (res.status === 404 && method === 'GET') return null;
    // Errors first: a 502 while GitLab starts is an HTML page, not JSON.
    if (!res.ok) throw new Error(`${method} ${route} -> ${res.status}: ${text.slice(0, 300)}`);
    try {
      return text ? JSON.parse(text) : null;
    } catch (e) {
      throw new Error(`${method} ${route} -> ${res.status}: not JSON: ${text.slice(0, 300)}`);
    }
  };
}

/* The seed's versions fixture (seed.js, used by tools/e2e-gitlab.js): its
   Guides carry their version in a chapter title, the plain comment is this
   text. versionsFixture(notes) finds them in a merge request's notes (oldest
   first) and says what is wrong when they are not the newest posts. */
const VERSION_CHAPTER = (n) => `### Cancellation fees (seed version ${n})`;
const SEED_COMMENT = 'Starting with the fee tiers (seed comment).';
function versionsFixture(notes) {
  const own = notes.filter((n) => !n.system);
  const isGuide = (n) => /^## Guide\s*$/m.test(n.body || '');
  const versionOf = (n) => { const m = /^### Cancellation fees \(seed version (\d)\)$/m.exec(n.body || ''); return m ? +m[1] : 0; };
  const seeded = own.filter((n) => (isGuide(n) && versionOf(n)) || n.body === SEED_COMMENT);
  const order = seeded.map((n) => (n.body === SEED_COMMENT ? 'c' : String(versionOf(n)))).join('');
  const guides = own.filter(isGuide);
  let error = null;
  if (order !== '1c23') error = order ? `the seed's posts are ${order}, not 1c23` : 'no seed posts';
  else if (guides[guides.length - 1] !== seeded[3]) error = 'a newer Guide than the seed\'s version 3';
  const id = (n) => String(n.id);
  return { error, seeded, all: guides.map(id), guides: error ? [] : [seeded[0], seeded[2], seeded[3]].map(id), comment: error ? null : id(seeded[1]) };
}

module.exports = { loadEnv, setEnvValue, client, VERSION_CHAPTER, SEED_COMMENT, versionsFixture };
