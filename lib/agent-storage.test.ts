import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendMessageToConversation,
  createEmptyConversation,
  redactClientSecrets,
} from './agent-storage';
import { validateLoopbackRuntimeUrl } from './runtime-client';

test('redactClientSecrets strips GitHub PATs from chat messages before storage', () => {
  const token = 'ghp_1234567890abcdefghij1234567890';
  const conv = createEmptyConversation('c1');
  const next = appendMessageToConversation(conv, {
    id: 'm1',
    role: 'user',
    content: `Gunakan token ${token} untuk cek repo saya`,
    createdAt: new Date().toISOString(),
  });

  assert.equal(next.messages[0].content.includes(token), false);
  assert.equal(next.title.includes(token), false);
  assert.equal(redactClientSecrets(token), '[REDACTED_GITHUB_TOKEN]');
});

test('validateLoopbackRuntimeUrl restricts runtime endpoints strictly to 127.0.0.1 or localhost', () => {
  assert.equal(validateLoopbackRuntimeUrl('http://127.0.0.1:3030'), 'http://127.0.0.1:3030');
  assert.equal(validateLoopbackRuntimeUrl('http://localhost:3030/'), 'http://localhost:3030');
  assert.throws(() => validateLoopbackRuntimeUrl('https://evil.example.com'), /HTTP loopback/);
  assert.throws(() => validateLoopbackRuntimeUrl('http://192.168.1.10:3030'), /127\.0\.0\.1 atau localhost/);
});
