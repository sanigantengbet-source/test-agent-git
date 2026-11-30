import type {
  AgentStreamEvent,
  AntigravityStatus,
  GitHubScopeAudit,
  RuntimeStatusPayload,
  ToolMetadata,
} from './agent-types';
import { redactClientSecrets } from './agent-storage';

/**
 * Security boundary: strictly validates that the Local Runtime endpoint targets loopback only
 * (127.0.0.1 or localhost) so pairing tokens & GitHub PATs are NEVER transmitted to remote servers.
 */
export function validateLoopbackRuntimeUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('URL Local Runtime tidak valid. Gunakan http://127.0.0.1:3030');
  }

  if (parsed.protocol !== 'http:') {
    throw new Error('Local Runtime hanya menggunakan HTTP loopback lokal (http://127.0.0.1:<port>).');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
    throw new Error(
      'Keamanan: Local Runtime hanya boleh mengarah ke 127.0.0.1 atau localhost agar token tidak pernah keluar dari perangkat Anda.'
    );
  }

  return `${parsed.protocol}//${parsed.host}`;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10_000
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const externalSignal = init.signal;

  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function checkRuntimeHealth(
  runtimeUrl: string
): Promise<{ online: boolean; version?: string; requiresAuth?: boolean; error?: string }> {
  try {
    const base = validateLoopbackRuntimeUrl(runtimeUrl);
    const res = await fetchWithTimeout(`${base}/health`, { cache: 'no-store' }, 3500);
    if (!res.ok) {
      return { online: false, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as { online?: boolean; version?: string; requiresAuth?: boolean };
    return {
      online: Boolean(data.online),
      version: data.version,
      requiresAuth: data.requiresAuth,
    };
  } catch {
    return { online: false };
  }
}

function authHeaders(pairingToken: string): HeadersInit {
  return {
    Authorization: `Bearer ${pairingToken.trim()}`,
    'Content-Type': 'application/json',
  };
}

export async function fetchRuntimeStatus(
  runtimeUrl: string,
  pairingToken: string
): Promise<{ status?: RuntimeStatusPayload; authError?: boolean; error?: string }> {
  const base = validateLoopbackRuntimeUrl(runtimeUrl);
  const res = await fetchWithTimeout(
    `${base}/api/status`,
    { headers: authHeaders(pairingToken), cache: 'no-store' },
    10_000
  );
  if (res.status === 401 || res.status === 403) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    return { authError: true, error: data.error || 'Pairing token tidak valid.' };
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    return { error: data.error || `Gagal mengambil status runtime (${res.status}).` };
  }
  const status = (await res.json()) as RuntimeStatusPayload;
  return { status };
}

export async function checkAntigravityStatus(
  runtimeUrl: string,
  pairingToken: string
): Promise<AntigravityStatus> {
  const base = validateLoopbackRuntimeUrl(runtimeUrl);
  const res = await fetchWithTimeout(
    `${base}/api/antigravity/check`,
    { method: 'POST', headers: authHeaders(pairingToken) },
    12_000
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Gagal memeriksa status Antigravity CLI.');
  }
  return (await res.json()) as AntigravityStatus;
}

export async function connectAntigravity(
  runtimeUrl: string,
  pairingToken: string
): Promise<AntigravityStatus> {
  const base = validateLoopbackRuntimeUrl(runtimeUrl);
  const res = await fetchWithTimeout(
    `${base}/api/antigravity/connect`,
    { method: 'POST', headers: authHeaders(pairingToken) },
    15_000
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Gagal memulai proses login Antigravity.');
  }
  return (await res.json()) as AntigravityStatus;
}

export async function disconnectAntigravity(
  runtimeUrl: string,
  pairingToken: string
): Promise<AntigravityStatus> {
  const base = validateLoopbackRuntimeUrl(runtimeUrl);
  const res = await fetchWithTimeout(
    `${base}/api/antigravity/disconnect`,
    { method: 'POST', headers: authHeaders(pairingToken) },
    8_000
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Gagal memutuskan koneksi Antigravity.');
  }
  return (await res.json()) as AntigravityStatus;
}

export async function syncGitHubSessionToRuntime(
  runtimeUrl: string,
  pairingToken: string,
  payload: { token: string; username: string; repo: string; branch: string }
): Promise<GitHubScopeAudit> {
  const base = validateLoopbackRuntimeUrl(runtimeUrl);
  const res = await fetchWithTimeout(
    `${base}/api/github/session`,
    {
      method: 'POST',
      headers: authHeaders(pairingToken),
      body: JSON.stringify(payload),
    },
    12_000
  );
  const data = (await res.json().catch(() => ({}))) as GitHubScopeAudit & { error?: string };
  if (!res.ok) {
    return {
      connected: false,
      username: null,
      avatarUrl: null,
      name: null,
      scopes: [],
      tokenType: 'fine-grained-or-unknown',
      capabilities: {
        repositories: false,
        deleteRepository: false,
        workflows: false,
        collaborators: false,
      },
      warnings: [],
      error: data.error || 'Autentikasi GitHub di Local Runtime gagal.',
    };
  }
  return data;
}

export async function clearGitHubSessionInRuntime(
  runtimeUrl: string,
  pairingToken: string
): Promise<void> {
  const base = validateLoopbackRuntimeUrl(runtimeUrl);
  await fetchWithTimeout(
    `${base}/api/github/session`,
    { method: 'DELETE', headers: authHeaders(pairingToken) },
    6_000
  );
}

export async function fetchRuntimeTools(
  runtimeUrl: string,
  pairingToken: string
): Promise<ToolMetadata[]> {
  const base = validateLoopbackRuntimeUrl(runtimeUrl);
  const res = await fetchWithTimeout(
    `${base}/api/tools`,
    { headers: authHeaders(pairingToken), cache: 'no-store' },
    8_000
  );
  if (!res.ok) return [];
  const data = (await res.json()) as { tools?: ToolMetadata[] };
  return Array.isArray(data.tools) ? data.tools : [];
}

export async function resolveAgentConfirmation(
  runtimeUrl: string,
  pairingToken: string,
  confirmationId: string,
  approved: boolean
): Promise<void> {
  const base = validateLoopbackRuntimeUrl(runtimeUrl);
  const res = await fetchWithTimeout(
    `${base}/api/agent/confirm`,
    {
      method: 'POST',
      headers: authHeaders(pairingToken),
      body: JSON.stringify({ confirmationId, approved }),
    },
    8_000
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Gagal mengirim keputusan konfirmasi.');
  }
}

export async function stopAgentRun(runtimeUrl: string, pairingToken: string): Promise<void> {
  const base = validateLoopbackRuntimeUrl(runtimeUrl);
  await fetchWithTimeout(
    `${base}/api/agent/stop`,
    { method: 'POST', headers: authHeaders(pairingToken) },
    6_000
  );
}

export async function streamAgentChat(options: {
  runtimeUrl: string;
  pairingToken: string;
  message: string;
  history: Array<{ role: string; content: string }>;
  context: { owner?: string; repo?: string; branch?: string };
  signal: AbortSignal;
  onEvent: (event: AgentStreamEvent) => void;
}): Promise<void> {
  const base = validateLoopbackRuntimeUrl(options.runtimeUrl);
  const res = await fetch(`${base}/api/agent/chat`, {
    method: 'POST',
    headers: authHeaders(options.pairingToken),
    body: JSON.stringify({
      message: redactClientSecrets(options.message),
      history: options.history.map((h) => ({
        role: h.role,
        content: redactClientSecrets(h.content),
      })),
      context: options.context,
    }),
    signal: options.signal,
  });

  if (!res.ok) {
    const errData = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errData.error || `Gagal menjalankan AI Agent (HTTP ${res.status}).`);
  }

  if (!res.body) {
    throw new Error('Stream respons dari Local Runtime tidak tersedia.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const chunk = buffer.slice(0, boundary).trim();
      buffer = buffer.slice(boundary + 2);
      if (chunk.startsWith('data:')) {
        const jsonStr = chunk.slice(5).trim();
        if (jsonStr) {
          try {
            const event = JSON.parse(jsonStr) as AgentStreamEvent;
            options.onEvent(event);
          } catch {
            // ignore partial/malformed line
          }
        }
      }
      boundary = buffer.indexOf('\n\n');
    }
  }
}

/**
 * Direct browser-to-GitHub PAT scope audit (works even when Local Runtime is offline).
 * Communicates strictly with https://api.github.com — never touches Vercel.
 */
export async function auditGitHubTokenInBrowser(token: string): Promise<GitHubScopeAudit> {
  if (!token.trim()) {
    return {
      connected: false,
      username: null,
      avatarUrl: null,
      name: null,
      scopes: [],
      tokenType: 'fine-grained-or-unknown',
      capabilities: {
        repositories: false,
        deleteRepository: false,
        workflows: false,
        collaborators: false,
      },
      warnings: ['Personal Access Token belum diisi.'],
    };
  }

  try {
    const res = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        Accept: 'application/vnd.github+json',
      },
      cache: 'no-store',
    });

    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      return {
        connected: false,
        username: null,
        avatarUrl: null,
        name: null,
        scopes: [],
        tokenType: 'fine-grained-or-unknown',
        capabilities: {
          repositories: false,
          deleteRepository: false,
          workflows: false,
          collaborators: false,
        },
        warnings: [],
        error: data.message || `Token tidak valid (${res.status})`,
      };
    }

    const user = (await res.json()) as { login?: string; avatar_url?: string; name?: string };
    const scopeHeader = res.headers.get('x-oauth-scopes') || '';
    const scopes = scopeHeader
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const isClassic = scopes.length > 0 || token.startsWith('ghp_');
    const hasRepo = scopes.includes('repo') || scopes.includes('public_repo');
    const hasDeleteRepo = scopes.includes('delete_repo');
    const hasWorkflow = scopes.includes('workflow');

    const warnings: string[] = [];
    if (isClassic) {
      if (!scopes.includes('repo')) {
        warnings.push('Scope "repo" belum aktif — operasi repository privat & commit akan terbatas.');
      }
      if (!hasDeleteRepo) {
        warnings.push('Scope "delete_repo" belum aktif — operasi penghapusan repository memerlukan scope ini.');
      }
      if (!hasWorkflow) {
        warnings.push('Scope "workflow" belum aktif — memicu/mengedit workflow GitHub Actions mungkin terbatas.');
      }
    } else {
      warnings.push('Gunakan GitHub Personal Access Token (Classic) untuk visibilitas scope lengkap.');
    }

    return {
      connected: true,
      username: user.login ?? null,
      avatarUrl: user.avatar_url ?? null,
      name: user.name ?? null,
      scopes,
      tokenType: isClassic ? 'classic' : 'fine-grained-or-unknown',
      capabilities: {
        repositories: isClassic ? hasRepo : true,
        deleteRepository: isClassic ? hasDeleteRepo : false,
        workflows: isClassic ? hasWorkflow || hasRepo : true,
        collaborators: isClassic ? scopes.includes('repo') : true,
      },
      warnings,
    };
  } catch {
    return {
      connected: false,
      username: null,
      avatarUrl: null,
      name: null,
      scopes: [],
      tokenType: 'fine-grained-or-unknown',
      capabilities: {
        repositories: false,
        deleteRepository: false,
        workflows: false,
        collaborators: false,
      },
      warnings: [],
      error: 'Gagal menghubungi API GitHub. Periksa koneksi internet Anda.',
    };
  }
}
