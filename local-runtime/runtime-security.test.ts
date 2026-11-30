import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  ConfirmationManager,
  isDestructiveTool,
  redactSecrets,
  resolveSafeLocalPath,
  sanitizeArgsForLog,
  validateHostHeader,
  validateOriginHeader,
  verifyRuntimeBearerToken,
} from './security';

test('validateHostHeader blocks DNS rebinding and allows loopback only', () => {
  assert.equal(validateHostHeader('127.0.0.1:3030', 3030), true);
  assert.equal(validateHostHeader('localhost:3030', 3030), true);
  assert.equal(validateHostHeader('evil.attacker.com:3030', 3030), false);
  assert.equal(validateHostHeader('127.0.0.1:8080', 3030), false);
  assert.equal(validateHostHeader(undefined, 3030), false);
});

test('validateOriginHeader enforces strict CORS allowlist', () => {
  assert.equal(validateOriginHeader('http://localhost:3000'), true);
  assert.equal(validateOriginHeader('https://githubuppss.ai.studio'), true);
  assert.equal(validateOriginHeader('https://githubupps.vercel.app'), true);
  assert.equal(validateOriginHeader('https://evil-phishing.example.com'), false);
  assert.equal(validateOriginHeader('http://githubupps.vercel.app'), false);
  assert.equal(validateOriginHeader('javascript:alert(1)'), false);
});

test('verifyRuntimeBearerToken uses constant-time token verification', () => {
  const token = 'a1b2c3d4e5f6g7h8i9j0';
  assert.equal(verifyRuntimeBearerToken(`Bearer ${token}`, token), true);
  assert.equal(verifyRuntimeBearerToken('Bearer wrong-token', token), false);
  assert.equal(verifyRuntimeBearerToken(token, token), false);
  assert.equal(verifyRuntimeBearerToken(undefined, token), false);
});

test('redactSecrets and sanitizeArgsForLog strip GitHub PATs completely', () => {
  const fakePat = 'ghp_1234567890abcdefghijklmnopqrstuv';
  const msg = `Error with Authorization: Bearer ${fakePat} on repo`;
  const redacted = redactSecrets(msg, [fakePat]);
  assert.equal(redacted.includes(fakePat), false);
  assert.equal(redacted.includes('[REDACTED_SECRET]'), true);

  const args = sanitizeArgsForLog({ token: fakePat, note: `using ${fakePat}`, repo: 'demo' }, [fakePat]);
  assert.equal(args.token, '[REDACTED]');
  assert.equal(String(args.note).includes(fakePat), false);
  assert.equal(args.repo, 'demo');
});

test('resolveSafeLocalPath blocks directory traversal and sensitive files', () => {
  const root = path.resolve('/tmp/sample-workspace');
  assert.equal(resolveSafeLocalPath(root, 'src/index.ts'), path.join(root, 'src/index.ts'));
  assert.throws(() => resolveSafeLocalPath(root, '../../etc/passwd'), /Akses ditolak/);
  assert.throws(() => resolveSafeLocalPath(root, '.env'), /sensitif/);
  assert.throws(() => resolveSafeLocalPath(root, '.git/config'), /sensitif/);
  assert.throws(() => resolveSafeLocalPath(root, 'certs/private.pem'), /sensitif/);
});

test('ConfirmationManager enforces explicit approve/reject for destructive actions', async () => {
  assert.equal(isDestructiveTool('delete_repository'), true);
  assert.equal(isDestructiveTool('merge_pull_request'), true);
  assert.equal(isDestructiveTool('list_repositories'), false);

  const mgr = new ConfirmationManager(10_000);
  let capturedId = '';
  const pendingPromise = mgr.requestConfirmation(
    'run_1',
    'delete_repository',
    { owner: 'alice', repo: 'test-repo' },
    'test-repo',
    (req) => {
      capturedId = req.id;
      assert.equal(req.severity, 'critical');
      assert.equal(req.targetRepo, 'alice/test-repo');
    }
  );

  assert.equal(mgr.listPending().length, 1);
  const resolved = mgr.resolveConfirmation(capturedId, false);
  assert.equal(resolved?.status, 'rejected');
  assert.equal(await pendingPromise, false);
  assert.equal(mgr.listPending().length, 0);
});
