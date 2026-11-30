import crypto from 'node:crypto';
import path from 'node:path';
import type { ConfirmationRequest } from './types';

export const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'https://githubuppss.ai.studio',
];

export const DESTRUCTIVE_TOOLS = new Set<string>([
  'delete_repository',
  'delete_branch',
  'delete_file',
  'delete_release',
  'delete_tag',
  'remove_collaborator',
  'merge_pull_request',
  'update_repository_settings',
  'archive_repository',
]);

export function isDestructiveTool(toolName: string): boolean {
  return DESTRUCTIVE_TOOLS.has(toolName);
}

/**
 * DNS rebinding protection: only accept loopback Host headers matching expected port.
 */
export function validateHostHeader(hostHeader: string | undefined, expectedPort: number): boolean {
  if (!hostHeader) return false;
  const normalized = hostHeader.trim().toLowerCase();
  const allowedHosts = new Set([
    `127.0.0.1:${expectedPort}`,
    `localhost:${expectedPort}`,
    `[::1]:${expectedPort}`,
  ]);
  return allowedHosts.has(normalized);
}

/**
 * Strict CORS allowlist (never wildcard `*`).
 * Accepts configured explicit origins, localhost/127.0.0.1 dev ports,
 * *.vercel.app deployments, and *.run.app preview deployments.
 */
export function validateOriginHeader(
  originHeader: string | undefined,
  extraAllowedOrigins: string[] = []
): boolean {
  if (!originHeader) {
    // Non-browser local callers (e.g. MCP internal bridge on 127.0.0.1) may omit Origin,
    // and are still protected by Host check + Bearer token.
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  const normalized = `${parsed.protocol}//${parsed.host}`.toLowerCase();
  const explicitAllowlist = new Set(
    [...DEFAULT_ALLOWED_ORIGINS, ...extraAllowedOrigins].map((o) => o.trim().toLowerCase())
  );

  if (explicitAllowlist.has(normalized)) {
    return true;
  }

  // Allow explicit loopback dev ports
  if (
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  ) {
    return true;
  }

  // Allow HTTPS Vercel deployments for the GitHub Uploader frontend
  if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.vercel.app')) {
    return true;
  }

  // Allow HTTPS AI Studio / Cloud Run preview domains
  if (
    parsed.protocol === 'https:' &&
    (parsed.hostname.endsWith('.run.app') || parsed.hostname.endsWith('.ai.studio'))
  ) {
    return true;
  }

  return false;
}

/**
 * Constant-time verification of Local Runtime Bearer pairing token.
 */
export function verifyRuntimeBearerToken(
  authorizationHeader: string | undefined,
  expectedToken: string
): boolean {
  if (!authorizationHeader || !expectedToken) return false;
  const prefix = 'Bearer ';
  if (!authorizationHeader.startsWith(prefix)) return false;
  const provided = authorizationHeader.slice(prefix.length).trim();
  if (!provided) return false;

  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const TOKEN_PATTERNS: RegExp[] = [
  /ghp_[A-Za-z0-9_]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /gho_[A-Za-z0-9_]{20,}/g,
  /ghu_[A-Za-z0-9_]{20,}/g,
  /ghs_[A-Za-z0-9_]{20,}/g,
  /ghr_[A-Za-z0-9_]{20,}/g,
  /Bearer\s+[A-Za-z0-9._\-]{16,}/gi,
];

/**
 * Redacts GitHub tokens, Bearer headers, and any runtime secrets before logging or returning errors.
 */
export function redactSecrets(input: string, extraSecrets: string[] = []): string {
  let output = input;
  for (const pattern of TOKEN_PATTERNS) {
    output = output.replace(pattern, '[REDACTED_SECRET]');
  }
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 8) {
      output = output.split(secret).join('[REDACTED_SECRET]');
    }
  }
  return output;
}

export function sanitizeArgsForLog(
  args: Record<string, unknown>,
  extraSecrets: string[] = []
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    const lower = key.toLowerCase();
    if (lower.includes('token') || lower.includes('secret') || lower.includes('password') || lower.includes('authorization')) {
      safe[key] = '[REDACTED]';
      continue;
    }
    if (typeof value === 'string') {
      const redacted = redactSecrets(value, extraSecrets);
      safe[key] = redacted.length > 240 ? `${redacted.slice(0, 240)}... (${redacted.length} chars)` : redacted;
    } else if (Array.isArray(value)) {
      safe[key] = `[Array(${value.length})]`;
    } else if (value && typeof value === 'object') {
      safe[key] = sanitizeArgsForLog(value as Record<string, unknown>, extraSecrets);
    } else {
      safe[key] = value;
    }
  }
  return safe;
}

const BLOCKED_PATH_SEGMENTS = new Set([
  '.git',
  'node_modules',
  '.env',
  '.env.local',
  '.env.production',
  '.env.development',
  '.ssh',
  '.aws',
  '.npmrc',
]);

const BLOCKED_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.kdbx']);

/**
 * Confines local filesystem operations strictly inside workspaceRoot using path.resolve + path.sep check.
 */
export function resolveSafeLocalPath(workspaceRoot: string, requestedPath: string = '.'): string {
  const resolvedRoot = path.resolve(workspaceRoot);
  const candidate = path.resolve(resolvedRoot, requestedPath || '.');

  const isRootItself = candidate === resolvedRoot;
  const isInsideRoot = candidate.startsWith(resolvedRoot + path.sep);

  if (!isRootItself && !isInsideRoot) {
    throw new Error('Akses ditolak: path berada di luar direktori workspace yang diizinkan.');
  }

  const relative = path.relative(resolvedRoot, candidate);
  if (relative) {
    const segments = relative.split(path.sep);
    for (const seg of segments) {
      const lower = seg.toLowerCase();
      if (BLOCKED_PATH_SEGMENTS.has(lower) || lower.startsWith('.env.')) {
        throw new Error(`Akses ditolak: file atau direktori sensitif (${seg}) diblokir untuk keamanan.`);
      }
    }
    const ext = path.extname(candidate).toLowerCase();
    if (BLOCKED_EXTENSIONS.has(ext)) {
      throw new Error(`Akses ditolak: ekstensi file sensitif (${ext}) diblokir untuk keamanan.`);
    }
  }

  return candidate;
}

export function buildConfirmationDetails(
  toolName: string,
  args: Record<string, unknown>,
  defaultRepo: string
): Omit<ConfirmationRequest, 'id' | 'runId' | 'createdAt' | 'expiresAt' | 'status'> {
  const owner = typeof args.owner === 'string' && args.owner ? args.owner : '';
  const repo = typeof args.repo === 'string' && args.repo ? args.repo : defaultRepo;
  const targetRepo = owner && repo ? `${owner}/${repo}` : repo || 'Repository target';

  switch (toolName) {
    case 'delete_repository':
      return {
        toolName,
        actionName: 'Hapus Repository Permanen',
        targetRepo,
        summary: `Menghapus repository ${targetRepo} secara permanen dari GitHub.`,
        changes: [
          `Repository: ${targetRepo}`,
          'Seluruh kode, branch, issue, pull request, dan release akan dihapus.',
        ],
        impact: 'KRITIS — Tindakan ini permanen dan tidak dapat dibatalkan.',
        severity: 'critical',
      };
    case 'delete_branch':
      return {
        toolName,
        actionName: 'Hapus Branch',
        targetRepo,
        summary: `Menghapus branch "${String(args.branch ?? '')}" di ${targetRepo}.`,
        changes: [`Target branch: ${String(args.branch ?? '')}`],
        impact: 'Branch akan dihapus dari remote repository. Commit yang belum di-merge bisa hilang.',
        severity: 'high',
      };
    case 'delete_file':
      return {
        toolName,
        actionName: 'Hapus File di Repository',
        targetRepo,
        summary: `Menghapus file "${String(args.path ?? '')}" pada branch "${String(args.branch ?? 'default')}".`,
        changes: [
          `File: ${String(args.path ?? '')}`,
          `Branch: ${String(args.branch ?? 'default')}`,
          `Commit message: ${String(args.message ?? `Delete ${String(args.path ?? '')}`)}`,
        ],
        impact: 'File akan dihapus dari commit terbaru pada branch target.',
        severity: 'high',
      };
    case 'delete_release':
      return {
        toolName,
        actionName: 'Hapus Release',
        targetRepo,
        summary: `Menghapus release ID ${String(args.release_id ?? '')} di ${targetRepo}.`,
        changes: [`Release ID: ${String(args.release_id ?? '')}`],
        impact: 'Release dan catatan rilis akan dihapus dari GitHub.',
        severity: 'high',
      };
    case 'delete_tag':
      return {
        toolName,
        actionName: 'Hapus Git Tag',
        targetRepo,
        summary: `Menghapus tag "${String(args.tag ?? '')}" di ${targetRepo}.`,
        changes: [`Tag: ${String(args.tag ?? '')}`],
        impact: 'Referensi tag akan dihapus permanen dari repository.',
        severity: 'high',
      };
    case 'remove_collaborator':
      return {
        toolName,
        actionName: 'Hapus Collaborator',
        targetRepo,
        summary: `Mencabut akses collaborator "${String(args.username ?? '')}" dari ${targetRepo}.`,
        changes: [`Username: ${String(args.username ?? '')}`],
        impact: 'Pengguna tidak lagi memiliki akses ke repository ini.',
        severity: 'high',
      };
    case 'merge_pull_request':
      return {
        toolName,
        actionName: 'Merge Pull Request',
        targetRepo,
        summary: `Menggabungkan Pull Request #${String(args.pull_number ?? '')} pada ${targetRepo}.`,
        changes: [
          `PR Number: #${String(args.pull_number ?? '')}`,
          `Merge Method: ${String(args.merge_method ?? 'merge')}`,
        ],
        impact: 'Perubahan dari PR akan langsung masuk ke target branch.',
        severity: 'high',
      };
    case 'archive_repository':
      return {
        toolName,
        actionName: 'Arsipkan Repository',
        targetRepo,
        summary: `Mengubah status repository ${targetRepo} menjadi archived (read-only).`,
        changes: ['archived: true'],
        impact: 'Repository akan menjadi read-only bagi semua pengguna hingga di-unarchive.',
        severity: 'high',
      };
    case 'update_repository_settings':
      return {
        toolName,
        actionName: 'Ubah Konfigurasi Repository',
        targetRepo,
        summary: `Memperbarui pengaturan penting pada repository ${targetRepo}.`,
        changes: Object.entries(args)
          .filter(([k]) => k !== 'owner' && k !== 'repo')
          .map(([k, v]) => `${k}: ${String(v)}`),
        impact: 'Mengubah visibilitas, default branch, atau konfigurasi inti repository.',
        severity: 'high',
      };
    default:
      return {
        toolName,
        actionName: `Konfirmasi Aksi: ${toolName}`,
        targetRepo,
        summary: `Menjalankan tindakan sensitif ${toolName} pada ${targetRepo}.`,
        changes: [JSON.stringify(sanitizeArgsForLog(args))],
        impact: 'Tindakan ini memodifikasi atau menghapus resource GitHub.',
        severity: 'high',
      };
  }
}

interface PendingEntry {
  request: ConfirmationRequest;
  resolve: (approved: boolean) => void;
  timer: NodeJS.Timeout;
}

export class ConfirmationManager {
  private pending = new Map<string, PendingEntry>();

  constructor(private readonly ttlMs: number = 5 * 60 * 1000) {}

  requestConfirmation(
    runId: string,
    toolName: string,
    args: Record<string, unknown>,
    defaultRepo: string,
    onCreated?: (req: ConfirmationRequest) => void
  ): Promise<boolean> {
    const id = `confirm_${crypto.randomBytes(8).toString('hex')}`;
    const now = Date.now();
    const details = buildConfirmationDetails(toolName, args, defaultRepo);
    const request: ConfirmationRequest = {
      id,
      runId,
      ...details,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.ttlMs).toISOString(),
      status: 'pending',
    };

    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(id);
        if (entry) {
          entry.request.status = 'expired';
          this.pending.delete(id);
          entry.resolve(false);
        }
      }, this.ttlMs);

      this.pending.set(id, { request, resolve, timer });
      onCreated?.(request);
    });
  }

  resolveConfirmation(confirmationId: string, approved: boolean): ConfirmationRequest | null {
    const entry = this.pending.get(confirmationId);
    if (!entry) return null;
    clearTimeout(entry.timer);
    entry.request.status = approved ? 'approved' : 'rejected';
    this.pending.delete(confirmationId);
    entry.resolve(approved);
    return entry.request;
  }

  cancelForRun(runId: string): void {
    for (const [id, entry] of this.pending.entries()) {
      if (entry.request.runId === runId) {
        clearTimeout(entry.timer);
        entry.request.status = 'rejected';
        this.pending.delete(id);
        entry.resolve(false);
      }
    }
  }

  listPending(): ConfirmationRequest[] {
    return Array.from(this.pending.values()).map((e) => e.request);
  }
}
