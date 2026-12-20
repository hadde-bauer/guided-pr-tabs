'use strict';
// Seeds the local GitLab: a root API token, an admin test user with its own token,
// the guided-pr-tabs project with this repository's branches, and a few merge requests.
// Safe to run again: existing users, projects and merge requests are reused.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { loadEnv, setEnvValue, client, mrNotes, VERSION_CHAPTER, SEED_COMMENT, versionsFixture } = require('./lib');

const CONTAINER = 'guided-pr-tabs-gitlab';
const PROJECT_PATH = 'guided-pr-tabs';
const MERGE_REQUESTS = [
  {
    // Already merged into main on GitHub, so it targets main as it was before that merge.
    source: 'feat/markdown-guides',
    target: 'before/markdown-guides',
    title: 'Read Guides from Markdown with diff anchors; always show Review tabs',
    description: 'Large change: Guides and Assets read from Markdown comments, diff anchors, Review tabs always shown.',
  },
  {
    source: 'test/full-review',
    title: 'Draft: Sample PR for testing',
    description: 'Medium sample merge request used to exercise a full review.',
    // Three versions of a Guide and a comment that is none, for tools/e2e-gitlab.js.
    versions: true,
  },
  {
    source: 'test/inline-comments',
    title: '[TEST] Inline review comments and replies in Guide excerpts',
    description: 'Small merge request (two files) for inline comment tests.',
    // A Guide, Assets and a review thread, for tools/e2e-gitlab.js.
    posts: true,
  },
];

const env = loadEnv();
const BASE = env.GITLAB_URL;
const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();

function rootToken() {
  // Create (or replace) the root token with a known value from .env. Runs Rails, so it takes ~1 min.
  const ruby = `
    u = User.find_by_username('root')
    u.personal_access_tokens.where(name: 'seed').each(&:destroy)
    t = u.personal_access_tokens.build(name: 'seed', scopes: %w[api read_repository write_repository sudo],
                                       expires_at: 300.days.from_now.to_date)
    t.organization_id = u.organization_id if t.respond_to?(:organization_id=) && u.respond_to?(:organization_id) && u.organization_id
    t.organization_id ||= Organizations::Organization.first&.id if t.respond_to?(:organization_id=) && defined?(Organizations::Organization)
    t.set_token(ENV.fetch('SEED_TOKEN'))
    t.save!
    puts 'root token ok'
  `;
  execFileSync('docker', ['exec', '-e', `SEED_TOKEN=${env.GITLAB_ROOT_TOKEN}`, CONTAINER, 'gitlab-rails', 'runner', ruby], { stdio: 'inherit' });
}

async function main() {
  let api = client(BASE, env.GITLAB_ROOT_TOKEN);
  const probe = await fetch(`${BASE}/api/v4/user`, { headers: { 'PRIVATE-TOKEN': env.GITLAB_ROOT_TOKEN } });
  if (probe.status !== 200) {
    console.log('Creating the root API token (gitlab-rails runner, about a minute)...');
    rootToken();
  }
  const version = await api('GET', '/version');
  console.log(`GitLab ${version.version}`);

  // Throwaway instance: no sign-ups, main as the default branch name.
  await api('PUT', '/application/settings', { signup_enabled: false, default_branch_name: 'main' });

  // Test user: admin, password from .env, plus an api token for git and glab.
  let user = (await api('GET', `/users?username=${env.GITLAB_TEST_USER}`))[0];
  if (!user) {
    user = await api('POST', '/users', {
      username: env.GITLAB_TEST_USER,
      name: 'Test Reviewer',
      email: `${env.GITLAB_TEST_USER}@example.com`,
      password: env.GITLAB_TEST_PASSWORD,
      skip_confirmation: true,
      admin: true,
    });
    console.log(`Created user ${user.username}`);
  } else {
    // Not the password: GitLab marks one an admin sets as expired, and an
    // expired password blocks the user's tokens too.
    await api('PUT', `/users/${user.id}`, { admin: true });
  }
  const testTokenOk = env.GITLAB_TEST_TOKEN &&
    (await fetch(`${BASE}/api/v4/user`, { headers: { 'PRIVATE-TOKEN': env.GITLAB_TEST_TOKEN } })).status === 200;
  if (!testTokenOk) {
    const t = await api('POST', `/users/${user.id}/personal_access_tokens`, {
      name: 'local-dev',
      scopes: ['api', 'read_user', 'read_repository', 'write_repository'],
      expires_at: new Date(Date.now() + 300 * 864e5).toISOString().slice(0, 10),
    });
    setEnvValue('GITLAB_TEST_TOKEN', t.token);
    env.GITLAB_TEST_TOKEN = t.token;
    console.log('Created the test user token (saved to .env)');
  }

  // Project, public so pages also load signed out. Test user is a maintainer.
  let project = await api('GET', `/projects/${encodeURIComponent(`root/${PROJECT_PATH}`)}`);
  if (!project) {
    project = await api('POST', '/projects', { name: PROJECT_PATH, path: PROJECT_PATH, visibility: 'public', initialize_with_readme: false });
    console.log(`Created project ${project.path_with_namespace}`);
  }
  const members = await api('GET', `/projects/${project.id}/members?user_ids[]=${user.id}`);
  if (!members.some((m) => m.id === user.id)) {
    await api('POST', `/projects/${project.id}/members`, { user_id: user.id, access_level: 40 });
  }

  // Push main, feat/markdown-guides and test/* (from origin when available, else local branches).
  const refs = (prefix) => execFileSync('git', ['for-each-ref', '--format=%(refname)', prefix], { cwd: repoRoot, encoding: 'utf8' })
    .split('\n').filter(Boolean);
  const pick = (branch) => [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]
    .find((r) => refs(r).includes(r));
  // main comes first (the project's default branch) and is the MRs' target.
  if (!pick('main')) throw new Error('No main branch here (origin/main or main): fetch it first (git fetch origin main).');
  const branches = new Set(['main', 'feat/markdown-guides']);
  for (const r of [...refs('refs/remotes/origin/test/'), ...refs('refs/heads/test/')]) {
    branches.add(r.replace(/^refs\/(remotes\/origin|heads)\//, ''));
  }
  const refspecs = [...branches].map((b) => pick(b) && `${pick(b)}:refs/heads/${b}`).filter(Boolean);
  // main before feat/markdown-guides was merged (first parent of that merge), as the large MR's target.
  const before = execFileSync('git', ['log', '-1', '--format=%P', '--merges', '--grep=from hadde-bauer/feat/markdown-guides', pick('main')],
    { cwd: repoRoot, encoding: 'utf8' }).trim().split(' ')[0];
  if (before) { refspecs.push(`${before}:refs/heads/before/markdown-guides`); branches.add('before/markdown-guides'); }
  const auth = Buffer.from(`root:${env.GITLAB_ROOT_TOKEN}`).toString('base64');
  const pushUrl = `${BASE}/root/${PROJECT_PATH}.git`;
  const git = (args) => execFileSync('git', ['-c', `http.${BASE}/.extraHeader=Authorization: Basic ${auth}`,
    '-c', 'credential.helper=', ...args], { cwd: repoRoot, stdio: 'inherit' });
  console.log(`Pushing ${refspecs.length} branches to ${pushUrl}`);
  git(['push', '--force', pushUrl, refspecs[0]]); // main first, so it becomes the default branch
  git(['push', '--force', pushUrl, ...refspecs.slice(1)]);
  await api('PUT', `/projects/${project.id}`, { default_branch: 'main' });

  // Merge requests, authored by the test user.
  api = client(BASE, env.GITLAB_TEST_TOKEN);
  for (const mr of MERGE_REQUESTS) {
    const target = mr.target || 'main';
    if (!branches.has(mr.source) || !branches.has(target)) continue;
    const open = await api('GET', `/projects/${project.id}/merge_requests?state=opened&source_branch=${encodeURIComponent(mr.source)}`);
    const found = open[0] || await api('POST', `/projects/${project.id}/merge_requests`, {
      source_branch: mr.source, target_branch: target, title: mr.title, description: mr.description,
    });
    console.log(`MR !${found.iid}: ${found.web_url}`);
    // One MR's fixture failing does not keep the others from theirs.
    try {
      if (mr.posts) await seedPosts(api, project, found);
      if (mr.versions) await seedVersions(api, project, found);
    } catch (e) {
      console.error(`  !${found.iid}: ${e.message}`);
      process.exitCode = 1;
    }
  }
}

const GUIDE_DRAFT = `## Guide

### Prices

#### Standard cancellation fee

The flat cancellation fee rises from 5.50 to 6.25; check that finance agreed to the new amount.

Changes:

- [sample/app/pricing.ts · line 13](x)

#### Sample fares

The sample trips start at a higher base fare, so demo totals match the new pricing.

Changes:

- [sample/app/history.ts · line 24](x)
`;

/* A new MR's diff is computed in the background: wait for it. */
async function readyDiff(api, route, label) {
  const headers = { 'PRIVATE-TOKEN': env.GITLAB_TEST_TOKEN };
  for (let i = 0; ; i++) {
    const info = await api('GET', route);
    const res = info.diff_refs && info.diff_refs.head_sha ? await fetch(`${BASE}/api/v4${route}/raw_diffs`, { headers }) : null;
    const diff = res && res.ok ? await res.text() : '';
    if (/^diff --git /.test(diff)) return { info, diff };
    if (i >= 60) throw new Error(`${label}: its diff is not ready after two minutes`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

/* A Guide draft finished by the skill's guide.js, as an agent would post it. */
function finishGuide(draft, info, diff) {
  const { diffFiles, extractGuide } = require(path.join(repoRoot, '.agents', 'skills', 'pr-review-guide', 'scripts', 'guide.js'));
  return extractGuide(draft, info.diff_refs.head_sha, diffFiles(diff), 'seed', null, info.web_url + '/diffs').guide;
}

/* Versions of a Guide, oldest first, each one block more than the last. */
const VERSION_BLOCKS = [
  ['Fee tiers', 'Cancellation fees now depend on how long after the request a rider cancels.', 'sample/app/pricing.ts · lines 15–29'],
  ['Refunds', 'Refunds are computed from the fee tier that applied when the trip was cancelled.', 'sample/app/refunds.ts · lines 1–46'],
  ['Receipt', 'The receipt lists the fee and the refund on separate lines.', 'sample/app/receipt.ts · lines 1–42'],
];
const versionDraft = (n) => `## Guide\n\n${VERSION_CHAPTER(n)}\n\n` + VERSION_BLOCKS.slice(0, n)
  .map(([title, text, link]) => `#### ${title}\n\n${text}\n\nChanges:\n\n- [${link}](x)\n`).join('\n');

/* Three Guides (one, two and three blocks) with a comment that is no
   Guide after the first. Kept while they are complete, in order, the
   newest Guide and for the MR's head; otherwise (a failed run, a Guide
   posted by hand after them, a new head) the seed's own posts are deleted
   and posted again, so they come last. */
async function seedVersions(api, project, mr) {
  const route = `/projects/${project.id}/merge_requests/${mr.iid}`;
  const { info, diff } = await readyDiff(api, route, `!${mr.iid}`);
  const fixture = versionsFixture(await mrNotes(BASE, env.GITLAB_TEST_TOKEN, project.path_with_namespace, mr.iid), info.diff_refs.head_sha);
  if (!fixture.error) return;
  for (const n of fixture.seeded) await api('DELETE', `${route}/notes/${n.id}`);
  // Distinct creation times between the posts, so their order is certain.
  const post = async (body) => {
    await api('POST', `${route}/notes`, { body });
    await new Promise((r) => setTimeout(r, 1100));
  };
  for (const n of [1, 2, 3]) {
    await post(finishGuide(versionDraft(n), info, diff));
    if (n === 1) await post(SEED_COMMENT);
  }
  console.log(`  posted three Guide versions on !${mr.iid}`);
}

/* The e2e fixture posts on a merge request, each once: a Guide (finished
   by the skill's guide.js, as an agent would post it), Assets (an uploaded
   image and a log) and a review thread with a reply. */
async function seedPosts(api, project, mr) {
  const notes = await api('GET', `/projects/${project.id}/merge_requests/${mr.iid}/notes?per_page=100`);
  const has = (re) => notes.some((n) => !n.system && re.test(n.body || ''));
  const route = `/projects/${project.id}/merge_requests/${mr.iid}`;
  const headers = { 'PRIVATE-TOKEN': env.GITLAB_TEST_TOKEN };
  const { info, diff } = await readyDiff(api, route, `!${mr.iid}`);
  if (!has(/^## Guide\s*$/m)) {
    await api('POST', `${route}/notes`, { body: finishGuide(GUIDE_DRAFT, info, diff) });
    console.log(`  posted a Guide on !${mr.iid}`);
  }
  if (!has(/^## Assets\s*$/m)) {
    const upload = async (name, blob) => {
      const form = new FormData();
      form.append('file', blob, name);
      const res = await fetch(`${BASE}/api/v4/projects/${project.id}/uploads`, { method: 'POST', headers, body: form });
      if (!res.ok) throw new Error(`upload ${name} -> ${res.status}`);
      return (await res.json()).url;
    };
    const image = await upload('checkout-after.png', new Blob([fs.readFileSync(path.join(repoRoot, 'sample', 'assets', 'checkout-after.png'))], { type: 'image/png' }));
    const log = await upload('refund-trace.log', new Blob(['refund trace: 625 cents, ok\n'], { type: 'text/plain' }));
    await api('POST', `${route}/notes`, { body: `## Assets\n\n### Checkout\n\n![Checkout after](${image})\n\nThe checkout with the new fee.\n\n### Reports\n\n[Refund trace](${log})\n\nLog of one refund with the new fee.\n` });
    console.log(`  posted Assets on !${mr.iid}`);
  }
  if (!notes.some((n) => n.type === 'DiffNote')) {
    const refs = info.diff_refs;
    const thread = await api('POST', `${route}/discussions`, { body: 'Is 6.25 agreed with finance?', position: {
      position_type: 'text', base_sha: refs.base_sha, start_sha: refs.start_sha, head_sha: refs.head_sha,
      old_path: 'sample/app/pricing.ts', new_path: 'sample/app/pricing.ts', new_line: 13 } });
    await api('POST', `${route}/discussions/${thread.id}/notes`, { body: 'Yes, see the pricing sheet.' });
    console.log(`  posted a review thread on !${mr.iid}`);
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
