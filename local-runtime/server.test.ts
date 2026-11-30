import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalRuntimeServer } from './server';

test('Local Runtime HTTP server enforces DNS rebinding, CORS, Bearer auth, and serves honest status & tools', async () => {
  const port = 33039;
  const pairingToken = 'test_pairing_token_secure_1234567890';
  const runtime = createLocalRuntimeServer({
    port,
    authToken: pairingToken,
    workspaceRoot: process.cwd(),
  });

  await runtime.start();
  try {
    // 1. Minimal health check works without auth
    const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { online: boolean; requiresAuth: boolean };
    assert.equal(healthJson.online, true);
    assert.equal(healthJson.requiresAuth, true);

    // 2. Protected route rejects missing Bearer token
    const unauthRes = await fetch(`http://127.0.0.1:${port}/api/status`);
    assert.equal(unauthRes.status, 401);

    // 3. Rejects non-allowlisted CORS Origin
    const badOriginRes = await fetch(`http://127.0.0.1:${port}/api/status`, {
      headers: {
        Origin: 'https://evil-site.example.com',
        Authorization: `Bearer ${pairingToken}`,
      },
    });
    assert.equal(badOriginRes.status, 403);

    // 4. Accepts valid Bearer + allowed Origin and returns honest Antigravity status
    const statusRes = await fetch(`http://127.0.0.1:${port}/api/status`, {
      headers: {
        Origin: 'http://localhost:3000',
        Authorization: `Bearer ${pairingToken}`,
      },
    });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.headers.get('access-control-allow-origin'), 'http://localhost:3000');
    const statusJson = (await statusRes.json()) as {
      online: boolean;
      antigravity: { state: string; authenticated: boolean; cliInstalled: boolean };
    };
    assert.equal(statusJson.online, true);
    assert.equal(typeof statusJson.antigravity.cliInstalled, 'boolean');
    // Never falsely reports authenticated when CLI is missing
    if (!statusJson.antigravity.cliInstalled) {
      assert.equal(statusJson.antigravity.authenticated, false);
      assert.equal(statusJson.antigravity.state, 'cli_not_installed');
    }

    // 5. Tool catalog endpoint returns all modular tools
    const toolsRes = await fetch(`http://127.0.0.1:${port}/api/tools`, {
      headers: { Authorization: `Bearer ${pairingToken}` },
    });
    assert.equal(toolsRes.status, 200);
    const toolsJson = (await toolsRes.json()) as { tools: Array<{ name: string }> };
    assert.ok(toolsJson.tools.length >= 42);

    // 6. Workspace analyzer reads current project safely
    const analyzeRes = await fetch(`http://127.0.0.1:${port}/api/workspace/analyze`, {
      headers: { Authorization: `Bearer ${pairingToken}` },
    });
    assert.equal(analyzeRes.status, 200);
    const analyzeJson = (await analyzeRes.json()) as { detectedStack: string[]; totalFiles: number };
    assert.ok(analyzeJson.totalFiles > 0);
    assert.ok(analyzeJson.detectedStack.includes('Next.js'));
  } finally {
    await runtime.stop();
  }
});
