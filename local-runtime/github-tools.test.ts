import test from 'node:test';
import assert from 'node:assert/strict';
import { auditGitHubToken, GITHUB_TOOLS, TOOL_MAP } from './github-tools';

test('GITHUB_TOOLS registers all 10 GitHub management categories plus workspace analyzer', () => {
  const categories = new Set(GITHUB_TOOLS.map((t) => t.category));
  for (const required of [
    'repository',
    'file',
    'branch',
    'commit',
    'issue',
    'pull_request',
    'release',
    'actions',
    'tag',
    'collaborator',
    'workspace',
  ]) {
    assert.equal(categories.has(required as never), true, `Missing category: ${required}`);
  }
  assert.ok(GITHUB_TOOLS.length >= 42, `Expected at least 42 tools, got ${GITHUB_TOOLS.length}`);
});

test('destructive tools are properly flagged in TOOL_MAP', () => {
  for (const name of [
    'delete_repository',
    'delete_branch',
    'delete_file',
    'delete_release',
    'delete_tag',
    'remove_collaborator',
    'merge_pull_request',
    'update_repository_settings',
    'archive_repository',
  ]) {
    const tool = TOOL_MAP.get(name);
    assert.ok(tool, `Tool ${name} should exist`);
    assert.equal(tool.destructive, true, `Tool ${name} must require confirmation`);
  }
});

test('auditGitHubToken extracts scopes and reports missing delete_repo warning without leaking token', async () => {
  const fakePat = 'ghp_testtoken1234567890abcdef123456';
  const mockFetch = (async () =>
    new Response(JSON.stringify({ login: 'devuser', name: 'Dev User', avatar_url: 'https://example.com/a.png' }), {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'x-oauth-scopes': 'repo, workflow',
      },
    })) as unknown as typeof fetch;

  const audit = await auditGitHubToken(fakePat, mockFetch);
  assert.equal(audit.connected, true);
  assert.equal(audit.username, 'devuser');
  assert.deepEqual(audit.scopes, ['repo', 'workflow']);
  assert.equal(audit.capabilities.repositories, true);
  assert.equal(audit.capabilities.deleteRepository, false);
  assert.equal(audit.capabilities.workflows, true);
  assert.ok(audit.warnings.some((w) => w.includes('delete_repo')));
  assert.equal(JSON.stringify(audit).includes(fakePat), false);
});

test('create_repository tool executes real GitHub REST API payload cleanly', async () => {
  let capturedUrl = '';
  let capturedMethod = '';
  let capturedAuth = '';
  let capturedBody: Record<string, unknown> = {};

  const mockFetch = (async (url: string | URL, init?: RequestInit) => {
    capturedUrl = String(url);
    capturedMethod = init?.method ?? 'GET';
    capturedAuth = (init?.headers as Record<string, string>)?.Authorization ?? '';
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        id: 101,
        name: 'my-portfolio',
        full_name: 'devuser/my-portfolio',
        private: false,
        default_branch: 'main',
        html_url: 'https://github.com/devuser/my-portfolio',
      }),
      { status: 201, headers: { 'content-type': 'application/json' } }
    );
  }) as unknown as typeof fetch;

  const tool = TOOL_MAP.get('create_repository')!;
  const res = (await tool.execute(
    { name: 'my-portfolio', description: 'personal portfolio' },
    { token: 'ghp_secret_unit_test_12345678901234', workspaceRoot: process.cwd(), fetchImpl: mockFetch }
  )) as Record<string, unknown>;

  assert.equal(capturedUrl, 'https://api.github.com/user/repos');
  assert.equal(capturedMethod, 'POST');
  assert.equal(capturedAuth, 'Bearer ghp_secret_unit_test_12345678901234');
  assert.equal(capturedBody.name, 'my-portfolio');
  assert.equal(res.html_url, 'https://github.com/devuser/my-portfolio');
});
