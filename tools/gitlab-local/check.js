'use strict';
// Checks the local GitLab: sign-in page, password sign-in as the test user,
// and the merge request pages (Overview and Changes) while signed in.
const { loadEnv, client } = require('./lib');

const env = loadEnv();
const BASE = env.GITLAB_URL;
const jar = new Map();

async function http(method, path, form) {
  const res = await fetch(BASE + path, {
    method,
    redirect: 'manual',
    headers: {
      Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    jar.set(pair.slice(0, i), pair.slice(i + 1));
  }
  return { status: res.status, location: res.headers.get('location'), body: await res.text() };
}

let failed = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failed++;
}

async function main() {
  const page = await http('GET', '/users/sign_in');
  const csrf = page.body.match(/name="authenticity_token" value="([^"]+)"/)?.[1];
  check('sign-in page loads', page.status === 200 && !!csrf, `HTTP ${page.status}`);

  const login = await http('POST', '/users/sign_in', {
    authenticity_token: csrf, 'user[login]': env.GITLAB_TEST_USER, 'user[password]': env.GITLAB_TEST_PASSWORD, 'user[remember_me]': '0',
  });
  check('test user signs in', login.status === 302 && !/sign_in|password/.test(login.location || ''), `-> ${login.location}`);

  const home = await http('GET', '/');
  const signedIn = home.status === 200 || (home.status === 302 && !/sign_in/.test(home.location || ''));
  check('session is signed in', signedIn, `HTTP ${home.status}`);

  const api = client(BASE, env.GITLAB_TEST_TOKEN);
  const mrs = await api('GET', `/projects/${encodeURIComponent('root/guided-pr-tabs')}/merge_requests?state=opened`);
  check('merge requests exist', mrs && mrs.length > 0, `${mrs ? mrs.length : 0} open`);
  for (const mr of mrs || []) {
    const path = new URL(mr.web_url).pathname;
    const overview = await http('GET', path);
    check(`!${mr.iid} overview loads`, overview.status === 200 && overview.body.includes(mr.title.replace(/&/g, '&amp;').slice(0, 20)), `HTTP ${overview.status}`);
    const diffs = await http('GET', `${path}/diffs`);
    check(`!${mr.iid} changes tab loads`, diffs.status === 200, `HTTP ${diffs.status}`);
    const diffData = await api('GET', `/projects/${mr.project_id}/merge_requests/${mr.iid}/diffs?per_page=100`);
    check(`!${mr.iid} has changes`, diffData && diffData.length > 0, `${diffData ? diffData.length : 0} files`);
  }
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
