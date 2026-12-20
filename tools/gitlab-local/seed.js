'use strict';
// Seeds the local GitLab: a root API token, an admin test user with its own token,
// the guided-pr-tabs project with this repository's branches, and a few merge requests.
// Safe to run again: existing users, projects and merge requests are reused.
const { execFileSync } = require('child_process');
const { loadEnv, setEnvValue, client } = require('./lib');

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
  },
  {
    source: 'test/inline-comments',
    title: '[TEST] Inline review comments and replies in Guide excerpts',
    description: 'Small merge request (two files) for inline comment tests.',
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
    await api('PUT', `/users/${user.id}`, { admin: true, password: env.GITLAB_TEST_PASSWORD });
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
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
