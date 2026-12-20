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

module.exports = { loadEnv, setEnvValue, client };
