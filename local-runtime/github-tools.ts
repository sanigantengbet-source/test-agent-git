import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import type { GitHubScopeAudit, ToolCategory, ToolMetadata } from './types';
import { isDestructiveTool, redactSecrets, resolveSafeLocalPath } from './security';

export interface GitHubToolContext {
  token: string;
  defaultOwner?: string;
  defaultRepo?: string;
  defaultBranch?: string;
  workspaceRoot: string;
  fetchImpl?: typeof fetch;
  grantedScopes?: string[];
}

export interface GitHubToolDefinition extends ToolMetadata {
  execute: (args: Record<string, unknown>, ctx: GitHubToolContext) => Promise<unknown>;
}

const GITHUB_API_BASE = 'https://api.github.com';

async function ghFetch(
  endpoint: string,
  ctx: GitHubToolContext,
  options: {
    method?: string;
    body?: Record<string, unknown>;
    accept?: string;
  } = {}
): Promise<{ status: number; data: unknown; headers: Headers }> {
  if (!ctx.token) {
    throw new Error('GitHub Personal Access Token belum terhubung di Local Runtime.');
  }

  const fetchFn = ctx.fetchImpl ?? fetch;
  const url = endpoint.startsWith('https://api.github.com')
    ? endpoint
    : `${GITHUB_API_BASE}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25_000);

  try {
    const res = await fetchFn(url, {
      method: options.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${ctx.token}`,
        Accept: options.accept ?? 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    if (res.status === 204) {
      return { status: 204, data: { success: true }, headers: res.headers };
    }

    const rawText = await res.text();
    let parsed: unknown = rawText;
    try {
      parsed = rawText ? JSON.parse(rawText) : {};
    } catch {
      parsed = { raw: rawText };
    }

    if (!res.ok) {
      const apiMsg =
        typeof parsed === 'object' && parsed !== null && 'message' in parsed
          ? String((parsed as { message: unknown }).message)
          : `GitHub API error (${res.status})`;

      let scopeHint = '';
      if (res.status === 403 || res.status === 404) {
        const acceptedScopes = res.headers.get('x-accepted-oauth-scopes');
        if (acceptedScopes) {
          scopeHint = ` Scope yang dibutuhkan: ${acceptedScopes}.`;
        }
      }

      throw new Error(redactSecrets(`GitHub API ${res.status}: ${apiMsg}${scopeHint}`, [ctx.token]));
    }

    return { status: res.status, data: parsed, headers: res.headers };
  } finally {
    clearTimeout(timeout);
  }
}

export async function auditGitHubToken(
  token: string,
  fetchImpl: typeof fetch = fetch
): Promise<GitHubScopeAudit> {
  if (!token || !token.trim()) {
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
    const res = await fetchImpl(`${GITHUB_API_BASE}/user`, {
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });

    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { message?: string };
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
        error: redactSecrets(errData.message || `Autentikasi GitHub gagal (${res.status})`, [token]),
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
        warnings.push('Scope "repo" tidak ditemukan — akses ke repository privat & penulisan file mungkin terbatas.');
      }
      if (!hasDeleteRepo) {
        warnings.push('Scope "delete_repo" belum aktif — operasi hapus repository tidak akan diizinkan.');
      }
      if (!hasWorkflow) {
        warnings.push('Scope "workflow" belum aktif — pembaruan file GitHub Actions & trigger workflow tertentu mungkin terbatas.');
      }
    } else {
      warnings.push('Token ini bukan Classic PAT (header X-OAuth-Scopes kosong). Pastikan izin repository telah diberikan.');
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
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal menghubungi GitHub API';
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
      error: redactSecrets(msg, [token]),
    };
  }
}

function reqOwnerRepo(args: Record<string, unknown>, ctx: GitHubToolContext): { owner: string; repo: string } {
  const owner = String(args.owner ?? ctx.defaultOwner ?? '').trim();
  const repo = String(args.repo ?? ctx.defaultRepo ?? '').trim();
  if (!owner) throw new Error('Parameter "owner" (username/org GitHub) wajib diisi.');
  if (!repo) throw new Error('Parameter "repo" (nama repository) wajib diisi.');
  return { owner, repo };
}

function reqString(args: Record<string, unknown>, key: string): string {
  const val = String(args[key] ?? '').trim();
  if (!val) throw new Error(`Parameter "${key}" wajib diisi.`);
  return val;
}

function encodeGitHubPath(filePath: string): string {
  return filePath
    .replace(/^\/+/, '')
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

async function walkLocalFiles(dir: string, rootDir: string, maxFiles = 200): Promise<string[]> {
  const results: string[] = [];
  const ignoredDirs = new Set(['.git', 'node_modules', '.next', 'dist', 'build', '.vercel', '.playwright-cli']);

  async function walk(current: string) {
    if (results.length >= maxFiles) return;
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (entry.name.startsWith('.env') || ignoredDirs.has(entry.name)) continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (['.pem', '.key', '.p12', '.pfx'].includes(ext)) continue;
        results.push(path.relative(rootDir, fullPath).split(path.sep).join('/'));
      }
    }
  }

  await walk(dir);
  return results;
}

function defineTool(
  spec: Omit<GitHubToolDefinition, 'destructive'> & { category: ToolCategory }
): GitHubToolDefinition {
  return {
    ...spec,
    destructive: isDestructiveTool(spec.name),
  };
}

export const GITHUB_TOOLS: GitHubToolDefinition[] = [
  // ======================== 1. REPOSITORY MANAGEMENT ========================
  defineTool({
    name: 'list_repositories',
    category: 'repository',
    description: 'Menampilkan daftar repository milik pengguna yang terautentikasi (bisa difilter dengan query bahasa/nama).',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Filter nama atau deskripsi repository (opsional).' },
        language: { type: 'string', description: 'Filter bahasa pemrograman (opsional).' },
        per_page: { type: 'number', description: 'Jumlah maksimum hasil (default 50, maks 100).' },
      },
    },
    execute: async (args, ctx) => {
      const perPage = Math.min(Number(args.per_page) || 50, 100);
      const { data } = await ghFetch(`/user/repos?per_page=${perPage}&sort=updated`, ctx);
      const repos = Array.isArray(data) ? data : [];
      const q = String(args.query ?? '').toLowerCase().trim();
      const lang = String(args.language ?? '').toLowerCase().trim();
      const filtered = repos.filter((r: Record<string, unknown>) => {
        const matchQ =
          !q ||
          String(r.name ?? '').toLowerCase().includes(q) ||
          String(r.description ?? '').toLowerCase().includes(q);
        const matchLang = !lang || String(r.language ?? '').toLowerCase() === lang;
        return matchQ && matchLang;
      });
      return {
        total: filtered.length,
        repositories: filtered.map((r: Record<string, unknown>) => ({
          name: r.name,
          full_name: r.full_name,
          private: r.private,
          description: r.description,
          language: r.language,
          default_branch: r.default_branch,
          stargazers_count: r.stargazers_count,
          forks_count: r.forks_count,
          archived: r.archived,
          html_url: r.html_url,
          updated_at: r.updated_at,
        })),
      };
    },
  }),

  defineTool({
    name: 'create_repository',
    category: 'repository',
    description: 'Membuat repository GitHub baru pada akun pengguna.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Nama repository baru.' },
        description: { type: 'string', description: 'Deskripsi singkat repository.' },
        private: { type: 'boolean', description: 'True untuk repository privat, false untuk publik.' },
        auto_init: { type: 'boolean', description: 'Inisialisasi dengan README.md (default true).' },
      },
      required: ['name'],
    },
    execute: async (args, ctx) => {
      const name = reqString(args, 'name');
      const { data } = await ghFetch('/user/repos', ctx, {
        method: 'POST',
        body: {
          name,
          description: String(args.description ?? ''),
          private: Boolean(args.private ?? false),
          auto_init: args.auto_init !== false,
        },
      });
      const r = data as Record<string, unknown>;
      return {
        id: r.id,
        name: r.name,
        full_name: r.full_name,
        private: r.private,
        default_branch: r.default_branch,
        html_url: r.html_url,
      };
    },
  }),

  defineTool({
    name: 'get_repository',
    category: 'repository',
    description: 'Membaca detail lengkap informasi suatu repository.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Username atau organisasi pemilik repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, ctx);
      const r = data as Record<string, unknown>;
      return {
        full_name: r.full_name,
        description: r.description,
        private: r.private,
        archived: r.archived,
        default_branch: r.default_branch,
        language: r.language,
        topics: r.topics,
        stargazers_count: r.stargazers_count,
        forks_count: r.forks_count,
        open_issues_count: r.open_issues_count,
        html_url: r.html_url,
      };
    },
  }),

  defineTool({
    name: 'update_repository_settings',
    category: 'repository',
    description: 'Memperbarui konfigurasi repository (deskripsi, visibilitas privat/publik, default branch, homepage). Memerlukan konfirmasi.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        description: { type: 'string', description: 'Deskripsi baru.' },
        private: { type: 'boolean', description: 'Status privat/publik.' },
        default_branch: { type: 'string', description: 'Default branch baru.' },
        homepage: { type: 'string', description: 'URL homepage baru.' },
        has_issues: { type: 'boolean', description: 'Aktifkan/nonaktifkan Issues.' },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const body: Record<string, unknown> = {};
      for (const k of ['description', 'private', 'default_branch', 'homepage', 'has_issues']) {
        if (args[k] !== undefined) body[k] = args[k];
      }
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, ctx, {
        method: 'PATCH',
        body,
      });
      const r = data as Record<string, unknown>;
      return { full_name: r.full_name, private: r.private, description: r.description, default_branch: r.default_branch, html_url: r.html_url };
    },
  }),

  defineTool({
    name: 'delete_repository',
    category: 'repository',
    description: 'Menghapus repository secara permanen (membutuhkan scope delete_repo dan konfirmasi eksplisit).',
    requiredScopes: ['delete_repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository yang akan dihapus.' },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, ctx, {
        method: 'DELETE',
      });
      return { deleted: true, repository: `${owner}/${repo}` };
    },
  }),

  defineTool({
    name: 'fork_repository',
    category: 'repository',
    description: 'Melakukan fork repository ke akun pengguna.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository sumber.' },
        repo: { type: 'string', description: 'Nama repository sumber.' },
        name: { type: 'string', description: 'Nama kustom hasil fork (opsional).' },
      },
      required: ['owner', 'repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/forks`, ctx, {
        method: 'POST',
        body: args.name ? { name: String(args.name) } : {},
      });
      const r = data as Record<string, unknown>;
      return { full_name: r.full_name, html_url: r.html_url };
    },
  }),

  defineTool({
    name: 'archive_repository',
    category: 'repository',
    description: 'Mengarsipkan repository menjadi read-only. Memerlukan konfirmasi eksplisit.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, ctx, {
        method: 'PATCH',
        body: { archived: true },
      });
      const r = data as Record<string, unknown>;
      return { full_name: r.full_name, archived: r.archived, html_url: r.html_url };
    },
  }),

  // ======================== 2. FILE MANAGEMENT ========================
  defineTool({
    name: 'list_files',
    category: 'file',
    description: 'Menampilkan daftar file dan folder pada path tertentu dalam repository.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        path: { type: 'string', description: 'Path folder (kosong untuk root).' },
        branch: { type: 'string', description: 'Nama branch (opsional).' },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const cleanPath = String(args.path ?? '').replace(/^\/+/, '');
      const branch = String(args.branch ?? ctx.defaultBranch ?? '').trim();
      const suffix = cleanPath ? `/${encodeGitHubPath(cleanPath)}` : '';
      const query = branch ? `?ref=${encodeURIComponent(branch)}` : '';
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents${suffix}${query}`, ctx);
      const items = Array.isArray(data) ? data : [data];
      return {
        path: cleanPath || '/',
        items: items.map((i: Record<string, unknown>) => ({
          name: i.name,
          path: i.path,
          type: i.type,
          size: i.size,
          sha: i.sha,
        })),
      };
    },
  }),

  defineTool({
    name: 'read_file',
    category: 'file',
    description: 'Membaca isi teks suatu file di dalam repository GitHub.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        path: { type: 'string', description: 'Path file di repository.' },
        branch: { type: 'string', description: 'Branch (opsional).' },
      },
      required: ['repo', 'path'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const filePath = reqString(args, 'path');
      const branch = String(args.branch ?? ctx.defaultBranch ?? '').trim();
      const query = branch ? `?ref=${encodeURIComponent(branch)}` : '';
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(filePath)}${query}`, ctx);
      const file = data as Record<string, unknown>;
      const content =
        typeof file.content === 'string'
          ? Buffer.from(file.content.replace(/\n/g, ''), 'base64').toString('utf8')
          : '';
      return {
        path: file.path,
        sha: file.sha,
        size: file.size,
        content: content.length > 20_000 ? `${content.slice(0, 20_000)}\n...[truncated]` : content,
      };
    },
  }),

  defineTool({
    name: 'create_file',
    category: 'file',
    description: 'Membuat file baru di repository GitHub.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        path: { type: 'string', description: 'Path file tujuan.' },
        content: { type: 'string', description: 'Isi teks file.' },
        message: { type: 'string', description: 'Pesan commit.' },
        branch: { type: 'string', description: 'Target branch.' },
      },
      required: ['repo', 'path', 'content'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const filePath = reqString(args, 'path');
      const content = String(args.content ?? '');
      const message = String(args.message ?? `Create ${filePath}`);
      const branch = String(args.branch ?? ctx.defaultBranch ?? '').trim();
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(filePath)}`, ctx, {
        method: 'PUT',
        body: {
          message,
          content: Buffer.from(content, 'utf8').toString('base64'),
          ...(branch ? { branch } : {}),
        },
      });
      const res = data as { content?: { path?: string; html_url?: string }; commit?: { sha?: string } };
      return { path: res.content?.path, html_url: res.content?.html_url, commit_sha: res.commit?.sha };
    },
  }),

  defineTool({
    name: 'update_file',
    category: 'file',
    description: 'Memperbarui isi file yang sudah ada di repository GitHub (otomatis membaca SHA terbaru).',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        path: { type: 'string', description: 'Path file yang akan diperbarui.' },
        content: { type: 'string', description: 'Isi file terbaru.' },
        message: { type: 'string', description: 'Pesan commit.' },
        branch: { type: 'string', description: 'Target branch.' },
      },
      required: ['repo', 'path', 'content'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const filePath = reqString(args, 'path');
      const content = String(args.content ?? '');
      const message = String(args.message ?? `Update ${filePath}`);
      const branch = String(args.branch ?? ctx.defaultBranch ?? '').trim();
      const query = branch ? `?ref=${encodeURIComponent(branch)}` : '';
      let sha: string | undefined;
      try {
        const existing = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(filePath)}${query}`, ctx);
        sha = (existing.data as { sha?: string }).sha;
      } catch {
        // File does not exist yet — create it
      }
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(filePath)}`, ctx, {
        method: 'PUT',
        body: {
          message,
          content: Buffer.from(content, 'utf8').toString('base64'),
          ...(branch ? { branch } : {}),
          ...(sha ? { sha } : {}),
        },
      });
      const res = data as { content?: { path?: string; html_url?: string }; commit?: { sha?: string } };
      return { path: res.content?.path, html_url: res.content?.html_url, commit_sha: res.commit?.sha };
    },
  }),

  defineTool({
    name: 'delete_file',
    category: 'file',
    description: 'Menghapus file dari repository GitHub. Memerlukan konfirmasi eksplisit.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        path: { type: 'string', description: 'Path file yang akan dihapus.' },
        message: { type: 'string', description: 'Pesan commit.' },
        branch: { type: 'string', description: 'Target branch.' },
      },
      required: ['repo', 'path'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const filePath = reqString(args, 'path');
      const branch = String(args.branch ?? ctx.defaultBranch ?? '').trim();
      const query = branch ? `?ref=${encodeURIComponent(branch)}` : '';
      const existing = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(filePath)}${query}`, ctx);
      const sha = (existing.data as { sha?: string }).sha;
      if (!sha) throw new Error(`File "${filePath}" tidak ditemukan atau bukan file tunggal.`);

      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(filePath)}`, ctx, {
        method: 'DELETE',
        body: {
          message: String(args.message ?? `Delete ${filePath}`),
          sha,
          ...(branch ? { branch } : {}),
        },
      });
      const res = data as { commit?: { sha?: string } };
      return { deleted: true, path: filePath, commit_sha: res.commit?.sha };
    },
  }),

  defineTool({
    name: 'rename_file',
    category: 'file',
    description: 'Mengganti nama atau memindahkan file dalam repository GitHub.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        old_path: { type: 'string', description: 'Path file lama.' },
        new_path: { type: 'string', description: 'Path file baru.' },
        branch: { type: 'string', description: 'Target branch.' },
        message: { type: 'string', description: 'Pesan commit.' },
      },
      required: ['repo', 'old_path', 'new_path'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const oldPath = reqString(args, 'old_path');
      const newPath = reqString(args, 'new_path');
      const branch = String(args.branch ?? ctx.defaultBranch ?? '').trim();
      const query = branch ? `?ref=${encodeURIComponent(branch)}` : '';

      const existing = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(oldPath)}${query}`, ctx);
      const oldFile = existing.data as { sha?: string; content?: string };
      if (!oldFile.sha || typeof oldFile.content !== 'string') {
        throw new Error(`File sumber "${oldPath}" tidak ditemukan.`);
      }

      const cleanBase64 = oldFile.content.replace(/\n/g, '');
      await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(newPath)}`, ctx, {
        method: 'PUT',
        body: {
          message: String(args.message ?? `Rename ${oldPath} to ${newPath}`),
          content: cleanBase64,
          ...(branch ? { branch } : {}),
        },
      });

      await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(oldPath)}`, ctx, {
        method: 'DELETE',
        body: {
          message: String(args.message ?? `Remove ${oldPath} after rename to ${newPath}`),
          sha: oldFile.sha,
          ...(branch ? { branch } : {}),
        },
      });

      return { renamed: true, from: oldPath, to: newPath };
    },
  }),

  defineTool({
    name: 'upload_folder',
    category: 'file',
    description: 'Mengunggah folder dari workspace lokal (aman & terisolasi) langsung ke repository GitHub.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository target.' },
        local_folder: { type: 'string', description: 'Path folder relatif terhadap workspace lokal (misal "." atau "src").' },
        target_folder: { type: 'string', description: 'Folder tujuan di repository (opsional).' },
        branch: { type: 'string', description: 'Target branch (default: default branch repo).' },
        commit_message: { type: 'string', description: 'Template pesan commit.' },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const localFolder = resolveSafeLocalPath(ctx.workspaceRoot, String(args.local_folder ?? '.'));
      const targetFolder = String(args.target_folder ?? '').replace(/^\/+|\/+$/g, '');
      const branch = String(args.branch ?? ctx.defaultBranch ?? 'main').trim();
      const relFiles = await walkLocalFiles(localFolder, localFolder, 120);

      const uploaded: string[] = [];
      const failed: Array<{ file: string; error: string }> = [];

      for (const rel of relFiles) {
        try {
          const abs = resolveSafeLocalPath(localFolder, rel);
          const buf = await fs.readFile(abs);
          const remotePath = targetFolder ? `${targetFolder}/${rel}` : rel;
          const query = branch ? `?ref=${encodeURIComponent(branch)}` : '';
          let sha: string | undefined;
          try {
            const ex = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(remotePath)}${query}`, ctx);
            sha = (ex.data as { sha?: string }).sha;
          } catch {
            // new file
          }
          await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(remotePath)}`, ctx, {
            method: 'PUT',
            body: {
              message: String(args.commit_message ?? `Upload ${rel}`),
              content: buf.toString('base64'),
              branch,
              ...(sha ? { sha } : {}),
            },
          });
          uploaded.push(remotePath);
        } catch (err) {
          failed.push({ file: rel, error: err instanceof Error ? err.message : 'Upload gagal' });
        }
      }

      return {
        repository: `${owner}/${repo}`,
        branch,
        uploadedCount: uploaded.length,
        failedCount: failed.length,
        uploadedFiles: uploaded.slice(0, 50),
        failed,
      };
    },
  }),

  defineTool({
    name: 'upload_zip',
    category: 'file',
    description: 'Mengekstrak arsip ZIP dari workspace lokal dan mengunggah seluruh isinya ke repository GitHub.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository target.' },
        local_zip_path: { type: 'string', description: 'Path file .zip relatif terhadap workspace lokal.' },
        target_folder: { type: 'string', description: 'Folder tujuan di repository (opsional).' },
        branch: { type: 'string', description: 'Target branch.' },
      },
      required: ['repo', 'local_zip_path'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const zipPath = resolveSafeLocalPath(ctx.workspaceRoot, reqString(args, 'local_zip_path'));
      const targetFolder = String(args.target_folder ?? '').replace(/^\/+|\/+$/g, '');
      const branch = String(args.branch ?? ctx.defaultBranch ?? 'main').trim();

      const raw = await fs.readFile(zipPath);
      const zip = await JSZip.loadAsync(raw);
      const uploaded: string[] = [];

      for (const [name, entry] of Object.entries(zip.files)) {
        if (entry.dir || name.startsWith('__MACOSX/') || name.endsWith('.DS_Store') || name.includes('..')) {
          continue;
        }
        const buf = await entry.async('nodebuffer');
        const remotePath = targetFolder ? `${targetFolder}/${name.replace(/^\/+/, '')}` : name.replace(/^\/+/, '');
        const query = branch ? `?ref=${encodeURIComponent(branch)}` : '';
        let sha: string | undefined;
        try {
          const ex = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(remotePath)}${query}`, ctx);
          sha = (ex.data as { sha?: string }).sha;
        } catch {
          // new file
        }
        await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeGitHubPath(remotePath)}`, ctx, {
          method: 'PUT',
          body: {
            message: `Upload ${name} from ZIP`,
            content: buf.toString('base64'),
            branch,
            ...(sha ? { sha } : {}),
          },
        });
        uploaded.push(remotePath);
      }

      return { repository: `${owner}/${repo}`, branch, uploadedCount: uploaded.length, uploadedFiles: uploaded.slice(0, 50) };
    },
  }),

  defineTool({
    name: 'compare_file_changes',
    category: 'file',
    description: 'Membandingkan perubahan file antara dua ref (branch, tag, atau commit SHA).',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        base: { type: 'string', description: 'Base branch/commit.' },
        head: { type: 'string', description: 'Head branch/commit.' },
      },
      required: ['repo', 'base', 'head'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const base = reqString(args, 'base');
      const head = reqString(args, 'head');
      const { data } = await ghFetch(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
        ctx
      );
      const d = data as { status?: string; ahead_by?: number; behind_by?: number; files?: Array<Record<string, unknown>> };
      return {
        status: d.status,
        ahead_by: d.ahead_by,
        behind_by: d.behind_by,
        files: (d.files ?? []).map((f) => ({
          filename: f.filename,
          status: f.status,
          additions: f.additions,
          deletions: f.deletions,
          changes: f.changes,
        })),
      };
    },
  }),

  // ======================== 3. BRANCH MANAGEMENT ========================
  defineTool({
    name: 'list_branches',
    category: 'branch',
    description: 'Menampilkan daftar branch pada repository.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100`, ctx);
      const items = Array.isArray(data) ? data : [];
      return {
        total: items.length,
        branches: items.map((b: Record<string, unknown>) => ({
          name: b.name,
          protected: b.protected,
          sha: (b.commit as { sha?: string } | undefined)?.sha,
        })),
      };
    },
  }),

  defineTool({
    name: 'create_branch',
    category: 'branch',
    description: 'Membuat branch baru dari branch sumber (default: main).',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        branch: { type: 'string', description: 'Nama branch baru.' },
        from_branch: { type: 'string', description: 'Nama branch sumber (opsional).' },
      },
      required: ['repo', 'branch'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const newBranch = reqString(args, 'branch');
      const fromBranch = String(args.from_branch ?? ctx.defaultBranch ?? 'main').trim();
      const refRes = await ghFetch(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(fromBranch)}`,
        ctx
      );
      const sha = (refRes.data as { object?: { sha?: string } }).object?.sha;
      if (!sha) throw new Error(`Branch sumber "${fromBranch}" tidak ditemukan.`);

      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`, ctx, {
        method: 'POST',
        body: { ref: `refs/heads/${newBranch}`, sha },
      });
      return { created: true, branch: newBranch, from_branch: fromBranch, ref: (data as { ref?: string }).ref, sha };
    },
  }),

  defineTool({
    name: 'delete_branch',
    category: 'branch',
    description: 'Menghapus branch di repository GitHub. Memerlukan konfirmasi eksplisit.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        branch: { type: 'string', description: 'Nama branch yang akan dihapus.' },
      },
      required: ['repo', 'branch'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const branch = reqString(args, 'branch');
      await ghFetch(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeURIComponent(branch)}`,
        ctx,
        { method: 'DELETE' }
      );
      return { deleted: true, branch };
    },
  }),

  defineTool({
    name: 'get_branch',
    category: 'branch',
    description: 'Membaca informasi detail suatu branch termasuk proteksi dan commit terakhir.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        branch: { type: 'string', description: 'Nama branch.' },
      },
      required: ['repo', 'branch'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const branch = reqString(args, 'branch');
      const { data } = await ghFetch(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches/${encodeURIComponent(branch)}`,
        ctx
      );
      const b = data as { name?: string; protected?: boolean; commit?: { sha?: string; commit?: { message?: string; author?: { name?: string; date?: string } } } };
      return {
        name: b.name,
        protected: b.protected,
        last_commit_sha: b.commit?.sha,
        last_commit_message: b.commit?.commit?.message,
        last_commit_author: b.commit?.commit?.author?.name,
        last_commit_date: b.commit?.commit?.author?.date,
      };
    },
  }),

  // ======================== 4. COMMIT MANAGEMENT ========================
  defineTool({
    name: 'create_commit',
    category: 'commit',
    description: 'Membuat commit multi-file secara atomik menggunakan Git Data API (trees & commits).',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        branch: { type: 'string', description: 'Target branch.' },
        message: { type: 'string', description: 'Pesan commit.' },
        files: { type: 'array', description: 'Array berisi objek { path, content }.' },
      },
      required: ['repo', 'message', 'files'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const branch = String(args.branch ?? ctx.defaultBranch ?? 'main').trim();
      const message = reqString(args, 'message');
      const files = Array.isArray(args.files) ? (args.files as Array<{ path: string; content: string }>) : [];
      if (files.length === 0) throw new Error('Minimal 1 file diperlukan untuk membuat commit.');

      const refData = (await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(branch)}`, ctx)).data as { object?: { sha?: string } };
      const parentSha = refData.object?.sha;
      if (!parentSha) throw new Error(`Branch "${branch}" tidak ditemukan.`);

      const commitData = (await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${parentSha}`, ctx)).data as { tree?: { sha?: string } };
      const baseTreeSha = commitData.tree?.sha;

      const treeEntries = files.map((f) => ({
        path: f.path.replace(/^\/+/, ''),
        mode: '100644',
        type: 'blob',
        content: f.content,
      }));

      const newTree = (await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees`, ctx, {
        method: 'POST',
        body: { base_tree: baseTreeSha, tree: treeEntries },
      })).data as { sha?: string };

      const newCommit = (await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits`, ctx, {
        method: 'POST',
        body: { message, tree: newTree.sha, parents: [parentSha] },
      })).data as { sha?: string; html_url?: string };

      await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeURIComponent(branch)}`, ctx, {
        method: 'PATCH',
        body: { sha: newCommit.sha },
      });

      return { sha: newCommit.sha, message, branch, filesCount: files.length };
    },
  }),

  defineTool({
    name: 'list_commits',
    category: 'commit',
    description: 'Membaca riwayat commit pada repository atau branch tertentu.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        branch: { type: 'string', description: 'Nama branch (opsional).' },
        per_page: { type: 'number', description: 'Jumlah commit (default 15).' },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const branch = String(args.branch ?? '').trim();
      const perPage = Math.min(Number(args.per_page) || 15, 50);
      const qs = new URLSearchParams({ per_page: String(perPage) });
      if (branch) qs.set('sha', branch);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?${qs}`, ctx);
      const list = Array.isArray(data) ? data : [];
      return {
        total: list.length,
        commits: list.map((c: Record<string, unknown>) => {
          const inner = c.commit as { message?: string; author?: { name?: string; date?: string } } | undefined;
          return {
            sha: String(c.sha ?? '').slice(0, 7),
            full_sha: c.sha,
            message: inner?.message,
            author: inner?.author?.name,
            date: inner?.author?.date,
            html_url: c.html_url,
          };
        }),
      };
    },
  }),

  defineTool({
    name: 'compare_commits',
    category: 'commit',
    description: 'Membandingkan dua commit atau branch pada repository.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        base: { type: 'string', description: 'Base SHA atau branch.' },
        head: { type: 'string', description: 'Head SHA atau branch.' },
      },
      required: ['repo', 'base', 'head'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const base = reqString(args, 'base');
      const head = reqString(args, 'head');
      const { data } = await ghFetch(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
        ctx
      );
      const d = data as { status?: string; ahead_by?: number; behind_by?: number; total_commits?: number; html_url?: string };
      return {
        status: d.status,
        ahead_by: d.ahead_by,
        behind_by: d.behind_by,
        total_commits: d.total_commits,
        html_url: d.html_url,
      };
    },
  }),

  defineTool({
    name: 'get_commit',
    category: 'commit',
    description: 'Membaca detail lengkap satu commit termasuk statistik perubahan file.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        sha: { type: 'string', description: 'SHA commit.' },
      },
      required: ['repo', 'sha'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const sha = reqString(args, 'sha');
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(sha)}`, ctx);
      const c = data as { sha?: string; commit?: { message?: string; author?: { name?: string; date?: string } }; stats?: unknown; files?: Array<{ filename?: string; status?: string; changes?: number }> };
      return {
        sha: c.sha,
        message: c.commit?.message,
        author: c.commit?.author?.name,
        date: c.commit?.author?.date,
        stats: c.stats,
        files: (c.files ?? []).map((f) => ({ filename: f.filename, status: f.status, changes: f.changes })),
      };
    },
  }),

  // ======================== 5. ISSUES MANAGEMENT ========================
  defineTool({
    name: 'list_issues',
    category: 'issue',
    description: 'Menampilkan daftar issues pada repository.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        state: { type: 'string', description: 'Filter state: open, closed, atau all.', enum: ['open', 'closed', 'all'] },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const state = String(args.state ?? 'open');
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=${encodeURIComponent(state)}&per_page=30`, ctx);
      const items = (Array.isArray(data) ? data : []).filter((i: Record<string, unknown>) => !i.pull_request);
      return {
        total: items.length,
        issues: items.map((i: Record<string, unknown>) => ({
          number: i.number,
          title: i.title,
          state: i.state,
          labels: Array.isArray(i.labels) ? i.labels.map((l: { name?: string }) => l.name) : [],
          html_url: i.html_url,
        })),
      };
    },
  }),

  defineTool({
    name: 'create_issue',
    category: 'issue',
    description: 'Membuat issue baru di repository GitHub.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        title: { type: 'string', description: 'Judul issue.' },
        body: { type: 'string', description: 'Isi/deskripsi issue.' },
        labels: { type: 'array', description: 'Daftar nama label (opsional).' },
      },
      required: ['repo', 'title'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const title = reqString(args, 'title');
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`, ctx, {
        method: 'POST',
        body: {
          title,
          body: String(args.body ?? ''),
          ...(Array.isArray(args.labels) ? { labels: args.labels } : {}),
        },
      });
      const i = data as Record<string, unknown>;
      return { number: i.number, title: i.title, state: i.state, html_url: i.html_url };
    },
  }),

  defineTool({
    name: 'edit_issue',
    category: 'issue',
    description: 'Mengubah judul, isi, atau status issue.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        issue_number: { type: 'number', description: 'Nomor issue.' },
        title: { type: 'string', description: 'Judul baru (opsional).' },
        body: { type: 'string', description: 'Isi baru (opsional).' },
        state: { type: 'string', description: 'open atau closed.', enum: ['open', 'closed'] },
      },
      required: ['repo', 'issue_number'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const num = Number(args.issue_number);
      if (!num) throw new Error('Parameter "issue_number" wajib berupa angka.');
      const body: Record<string, unknown> = {};
      for (const k of ['title', 'body', 'state']) {
        if (args[k] !== undefined) body[k] = args[k];
      }
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${num}`, ctx, {
        method: 'PATCH',
        body,
      });
      const i = data as Record<string, unknown>;
      return { number: i.number, title: i.title, state: i.state, html_url: i.html_url };
    },
  }),

  defineTool({
    name: 'close_issue',
    category: 'issue',
    description: 'Menutup issue yang masih terbuka.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        issue_number: { type: 'number', description: 'Nomor issue yang akan ditutup.' },
      },
      required: ['repo', 'issue_number'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const num = Number(args.issue_number);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${num}`, ctx, {
        method: 'PATCH',
        body: { state: 'closed' },
      });
      const i = data as Record<string, unknown>;
      return { number: i.number, state: i.state, html_url: i.html_url };
    },
  }),

  defineTool({
    name: 'manage_issue_labels',
    category: 'issue',
    description: 'Menetapkan atau mengganti daftar label pada issue.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        issue_number: { type: 'number', description: 'Nomor issue.' },
        labels: { type: 'array', description: 'Array string nama label.' },
      },
      required: ['repo', 'issue_number', 'labels'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const num = Number(args.issue_number);
      const labels = Array.isArray(args.labels) ? args.labels.map(String) : [];
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${num}/labels`, ctx, {
        method: 'PUT',
        body: { labels },
      });
      return { issue_number: num, labels: Array.isArray(data) ? data.map((l: { name?: string }) => l.name) : labels };
    },
  }),

  // ======================== 6. PULL REQUEST MANAGEMENT ========================
  defineTool({
    name: 'list_pull_requests',
    category: 'pull_request',
    description: 'Menampilkan daftar Pull Request pada repository.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        state: { type: 'string', description: 'open, closed, atau all.', enum: ['open', 'closed', 'all'] },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const state = String(args.state ?? 'open');
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=${encodeURIComponent(state)}&per_page=30`, ctx);
      const items = Array.isArray(data) ? data : [];
      return {
        total: items.length,
        pull_requests: items.map((p: Record<string, unknown>) => ({
          number: p.number,
          title: p.title,
          state: p.state,
          head: (p.head as { ref?: string } | undefined)?.ref,
          base: (p.base as { ref?: string } | undefined)?.ref,
          html_url: p.html_url,
        })),
      };
    },
  }),

  defineTool({
    name: 'create_pull_request',
    category: 'pull_request',
    description: 'Membuat Pull Request baru antara head branch dan base branch.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        title: { type: 'string', description: 'Judul Pull Request.' },
        head: { type: 'string', description: 'Branch sumber perubahan.' },
        base: { type: 'string', description: 'Branch tujuan (default: main).' },
        body: { type: 'string', description: 'Deskripsi Pull Request.' },
      },
      required: ['repo', 'title', 'head'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, ctx, {
        method: 'POST',
        body: {
          title: reqString(args, 'title'),
          head: reqString(args, 'head'),
          base: String(args.base ?? ctx.defaultBranch ?? 'main'),
          body: String(args.body ?? ''),
        },
      });
      const p = data as Record<string, unknown>;
      return { number: p.number, title: p.title, state: p.state, html_url: p.html_url };
    },
  }),

  defineTool({
    name: 'get_pull_request',
    category: 'pull_request',
    description: 'Membaca detail Pull Request termasuk status mergeable dan statistik diff.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        pull_number: { type: 'number', description: 'Nomor PR.' },
      },
      required: ['repo', 'pull_number'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const num = Number(args.pull_number);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${num}`, ctx);
      const p = data as Record<string, unknown>;
      return {
        number: p.number,
        title: p.title,
        state: p.state,
        merged: p.merged,
        mergeable: p.mergeable,
        additions: p.additions,
        deletions: p.deletions,
        changed_files: p.changed_files,
        html_url: p.html_url,
      };
    },
  }),

  defineTool({
    name: 'review_pull_request',
    category: 'pull_request',
    description: 'Mengirimkan review (COMMENT, APPROVE, REQUEST_CHANGES) pada Pull Request.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        pull_number: { type: 'number', description: 'Nomor PR.' },
        event: { type: 'string', description: 'Jenis review.', enum: ['COMMENT', 'APPROVE', 'REQUEST_CHANGES'] },
        body: { type: 'string', description: 'Catatan review.' },
      },
      required: ['repo', 'pull_number', 'event'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const num = Number(args.pull_number);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${num}/reviews`, ctx, {
        method: 'POST',
        body: { event: reqString(args, 'event'), body: String(args.body ?? '') },
      });
      const r = data as Record<string, unknown>;
      return { id: r.id, state: r.state, html_url: r.html_url };
    },
  }),

  defineTool({
    name: 'merge_pull_request',
    category: 'pull_request',
    description: 'Menggabungkan (merge) Pull Request ke base branch. Memerlukan konfirmasi eksplisit.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        pull_number: { type: 'number', description: 'Nomor PR.' },
        merge_method: { type: 'string', description: 'merge, squash, atau rebase.', enum: ['merge', 'squash', 'rebase'] },
        commit_title: { type: 'string', description: 'Judul commit merge (opsional).' },
      },
      required: ['repo', 'pull_number'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const num = Number(args.pull_number);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${num}/merge`, ctx, {
        method: 'PUT',
        body: {
          merge_method: String(args.merge_method ?? 'merge'),
          ...(args.commit_title ? { commit_title: String(args.commit_title) } : {}),
        },
      });
      return data;
    },
  }),

  // ======================== 7. RELEASE MANAGEMENT ========================
  defineTool({
    name: 'list_releases',
    category: 'release',
    description: 'Menampilkan daftar releases pada repository.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=20`, ctx);
      const list = Array.isArray(data) ? data : [];
      return {
        total: list.length,
        releases: list.map((r: Record<string, unknown>) => ({
          id: r.id,
          tag_name: r.tag_name,
          name: r.name,
          draft: r.draft,
          prerelease: r.prerelease,
          published_at: r.published_at,
          html_url: r.html_url,
        })),
      };
    },
  }),

  defineTool({
    name: 'create_release',
    category: 'release',
    description: 'Membuat GitHub Release baru berdasarkan tag.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        tag_name: { type: 'string', description: 'Nama tag (misal v1.0.0).' },
        name: { type: 'string', description: 'Judul release.' },
        body: { type: 'string', description: 'Catatan rilis (Markdown).' },
        draft: { type: 'boolean', description: 'Simpan sebagai draft.' },
        prerelease: { type: 'boolean', description: 'Tandai sebagai pre-release.' },
      },
      required: ['repo', 'tag_name'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const tag_name = reqString(args, 'tag_name');
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases`, ctx, {
        method: 'POST',
        body: {
          tag_name,
          name: String(args.name ?? tag_name),
          body: String(args.body ?? ''),
          draft: Boolean(args.draft ?? false),
          prerelease: Boolean(args.prerelease ?? false),
        },
      });
      const r = data as Record<string, unknown>;
      return { id: r.id, tag_name: r.tag_name, name: r.name, html_url: r.html_url };
    },
  }),

  defineTool({
    name: 'edit_release',
    category: 'release',
    description: 'Mengedit judul, catatan rilis, atau status draft release.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        release_id: { type: 'number', description: 'ID release.' },
        name: { type: 'string', description: 'Judul baru.' },
        body: { type: 'string', description: 'Catatan rilis baru.' },
        draft: { type: 'boolean', description: 'Status draft.' },
      },
      required: ['repo', 'release_id'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const id = Number(args.release_id);
      const body: Record<string, unknown> = {};
      for (const k of ['name', 'body', 'draft', 'prerelease']) {
        if (args[k] !== undefined) body[k] = args[k];
      }
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/${id}`, ctx, {
        method: 'PATCH',
        body,
      });
      const r = data as Record<string, unknown>;
      return { id: r.id, tag_name: r.tag_name, name: r.name, html_url: r.html_url };
    },
  }),

  defineTool({
    name: 'delete_release',
    category: 'release',
    description: 'Menghapus release dari repository. Memerlukan konfirmasi eksplisit.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        release_id: { type: 'number', description: 'ID release.' },
      },
      required: ['repo', 'release_id'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const id = Number(args.release_id);
      await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/${id}`, ctx, {
        method: 'DELETE',
      });
      return { deleted: true, release_id: id };
    },
  }),

  // ======================== 8. GITHUB ACTIONS ========================
  defineTool({
    name: 'list_workflows',
    category: 'actions',
    description: 'Menampilkan daftar workflow GitHub Actions pada repository.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows`, ctx);
      const w = data as { total_count?: number; workflows?: Array<Record<string, unknown>> };
      return {
        total: w.total_count ?? 0,
        workflows: (w.workflows ?? []).map((item) => ({
          id: item.id,
          name: item.name,
          path: item.path,
          state: item.state,
          html_url: item.html_url,
        })),
      };
    },
  }),

  defineTool({
    name: 'list_workflow_runs',
    category: 'actions',
    description: 'Membaca daftar eksekusi (runs) GitHub Actions terbaru pada repository.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        per_page: { type: 'number', description: 'Jumlah run terbaru (default 15).' },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const perPage = Math.min(Number(args.per_page) || 15, 50);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?per_page=${perPage}`, ctx);
      const r = data as { total_count?: number; workflow_runs?: Array<Record<string, unknown>> };
      return {
        total: r.total_count ?? 0,
        runs: (r.workflow_runs ?? []).map((run) => ({
          id: run.id,
          name: run.name,
          status: run.status,
          conclusion: run.conclusion,
          head_branch: run.head_branch,
          created_at: run.created_at,
          html_url: run.html_url,
        })),
      };
    },
  }),

  defineTool({
    name: 'trigger_workflow',
    category: 'actions',
    description: 'Memicu workflow GitHub Actions yang mendukung event workflow_dispatch.',
    requiredScopes: ['workflow'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        workflow_id: { type: 'string', description: 'ID numerik atau nama file workflow (misal ci.yml).' },
        ref: { type: 'string', description: 'Branch atau tag target (default: main).' },
        inputs: { type: 'object', description: 'Key-value inputs untuk workflow_dispatch (opsional).' },
      },
      required: ['repo', 'workflow_id'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const workflowId = reqString(args, 'workflow_id');
      const ref = String(args.ref ?? ctx.defaultBranch ?? 'main');
      await ghFetch(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflowId)}/dispatches`,
        ctx,
        {
          method: 'POST',
          body: {
            ref,
            ...(args.inputs && typeof args.inputs === 'object' ? { inputs: args.inputs } : {}),
          },
        }
      );
      return { triggered: true, workflow_id: workflowId, ref };
    },
  }),

  defineTool({
    name: 'cancel_workflow_run',
    category: 'actions',
    description: 'Membatalkan workflow run GitHub Actions yang sedang berjalan.',
    requiredScopes: ['workflow'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        run_id: { type: 'number', description: 'ID workflow run.' },
      },
      required: ['repo', 'run_id'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const runId = Number(args.run_id);
      await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${runId}/cancel`, ctx, {
        method: 'POST',
      });
      return { cancelled: true, run_id: runId };
    },
  }),

  // ======================== 9. TAGS MANAGEMENT ========================
  defineTool({
    name: 'list_tags',
    category: 'tag',
    description: 'Menampilkan daftar Git tags pada repository.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tags?per_page=50`, ctx);
      const items = Array.isArray(data) ? data : [];
      return {
        total: items.length,
        tags: items.map((t: Record<string, unknown>) => ({
          name: t.name,
          sha: (t.commit as { sha?: string } | undefined)?.sha,
        })),
      };
    },
  }),

  defineTool({
    name: 'create_tag',
    category: 'tag',
    description: 'Membuat Git tag baru pada commit SHA atau branch tertentu.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        tag: { type: 'string', description: 'Nama tag (misal v1.0.0).' },
        sha: { type: 'string', description: 'Commit SHA target (opsional jika menggunakan branch).' },
        branch: { type: 'string', description: 'Branch sumber jika sha tidak diberikan (default: main).' },
      },
      required: ['repo', 'tag'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const tag = reqString(args, 'tag');
      let sha = String(args.sha ?? '').trim();
      if (!sha) {
        const branch = String(args.branch ?? ctx.defaultBranch ?? 'main');
        const ref = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(branch)}`, ctx);
        sha = (ref.data as { object?: { sha?: string } }).object?.sha ?? '';
      }
      if (!sha) throw new Error('Gagal mendapatkan SHA target untuk membuat tag.');

      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`, ctx, {
        method: 'POST',
        body: { ref: `refs/tags/${tag}`, sha },
      });
      return { created: true, tag, sha, ref: (data as { ref?: string }).ref };
    },
  }),

  defineTool({
    name: 'delete_tag',
    category: 'tag',
    description: 'Menghapus Git tag dari repository. Memerlukan konfirmasi eksplisit.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        tag: { type: 'string', description: 'Nama tag yang akan dihapus.' },
      },
      required: ['repo', 'tag'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const tag = reqString(args, 'tag');
      await ghFetch(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/tags/${encodeURIComponent(tag)}`,
        ctx,
        { method: 'DELETE' }
      );
      return { deleted: true, tag };
    },
  }),

  // ======================== 10. COLLABORATOR MANAGEMENT ========================
  defineTool({
    name: 'list_collaborators',
    category: 'collaborator',
    description: 'Menampilkan daftar collaborator pada repository.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
      },
      required: ['repo'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const { data } = await ghFetch(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/collaborators`, ctx);
      const items = Array.isArray(data) ? data : [];
      return {
        total: items.length,
        collaborators: items.map((u: Record<string, unknown>) => ({
          login: u.login,
          role_name: u.role_name,
          permissions: u.permissions,
        })),
      };
    },
  }),

  defineTool({
    name: 'invite_collaborator',
    category: 'collaborator',
    description: 'Mengundang pengguna GitHub menjadi collaborator pada repository.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        username: { type: 'string', description: 'Username GitHub yang akan diundang.' },
        permission: { type: 'string', description: 'pull, triage, push, maintain, atau admin.', enum: ['pull', 'triage', 'push', 'maintain', 'admin'] },
      },
      required: ['repo', 'username'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const username = reqString(args, 'username');
      const permission = String(args.permission ?? 'push');
      const { data } = await ghFetch(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/collaborators/${encodeURIComponent(username)}`,
        ctx,
        { method: 'PUT', body: { permission } }
      );
      return { invited: true, username, permission, invitation: data };
    },
  }),

  defineTool({
    name: 'remove_collaborator',
    category: 'collaborator',
    description: 'Menghapus collaborator dari repository. Memerlukan konfirmasi eksplisit.',
    requiredScopes: ['repo'],
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: 'Owner repository.' },
        repo: { type: 'string', description: 'Nama repository.' },
        username: { type: 'string', description: 'Username collaborator yang akan dihapus.' },
      },
      required: ['repo', 'username'],
    },
    execute: async (args, ctx) => {
      const { owner, repo } = reqOwnerRepo(args, ctx);
      const username = reqString(args, 'username');
      await ghFetch(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/collaborators/${encodeURIComponent(username)}`,
        ctx,
        { method: 'DELETE' }
      );
      return { removed: true, username };
    },
  }),

  // ======================== 11. LOCAL WORKSPACE & PROJECT ANALYZER ========================
  defineTool({
    name: 'inspect_local_workspace',
    category: 'workspace',
    description: 'Memeriksa struktur file di dalam direktori workspace lokal yang dikonfigurasi.',
    requiredScopes: [],
    parameters: {
      type: 'object',
      properties: {
        subpath: { type: 'string', description: 'Subfolder relatif dalam workspace (opsional).' },
      },
    },
    execute: async (args, ctx) => {
      const target = resolveSafeLocalPath(ctx.workspaceRoot, String(args.subpath ?? '.'));
      const files = await walkLocalFiles(target, ctx.workspaceRoot, 150);
      return {
        workspaceRoot: path.basename(ctx.workspaceRoot),
        fileCount: files.length,
        files,
      };
    },
  }),

  defineTool({
    name: 'analyze_local_project',
    category: 'workspace',
    description: 'Menganalisis stack teknologi, framework, script, dan struktur project di workspace lokal untuk membuat README atau menyiapkan upload.',
    requiredScopes: [],
    parameters: {
      type: 'object',
      properties: {
        subpath: { type: 'string', description: 'Subfolder project relatif terhadap workspace lokal (opsional).' },
      },
    },
    execute: async (args, ctx) => {
      const target = resolveSafeLocalPath(ctx.workspaceRoot, String(args.subpath ?? '.'));
      const files = await walkLocalFiles(target, target, 200);
      const stack: string[] = [];
      let packageSummary: Record<string, unknown> | null = null;

      if (files.includes('package.json')) {
        try {
          const pkgRaw = await fs.readFile(path.join(target, 'package.json'), 'utf8');
          const pkg = JSON.parse(pkgRaw) as {
            name?: string;
            description?: string;
            scripts?: Record<string, string>;
            dependencies?: Record<string, string>;
            devDependencies?: Record<string, string>;
          };
          const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
          if (allDeps.next) stack.push('Next.js');
          if (allDeps.react) stack.push('React');
          if (allDeps.typescript) stack.push('TypeScript');
          if (allDeps.tailwindcss) stack.push('Tailwind CSS');
          if (allDeps.vite) stack.push('Vite');
          if (allDeps.express) stack.push('Express');
          packageSummary = {
            name: pkg.name,
            description: pkg.description,
            scripts: Object.keys(pkg.scripts ?? {}),
            dependencyCount: Object.keys(pkg.dependencies ?? {}).length,
          };
        } catch {
          // ignore malformed package.json
        }
      }

      if (files.some((f) => f.endsWith('.py'))) stack.push('Python');
      if (files.includes('go.mod')) stack.push('Go');
      if (files.includes('Cargo.toml')) stack.push('Rust');
      if (files.includes('Dockerfile')) stack.push('Docker');

      return {
        projectName: path.basename(target),
        totalFiles: files.length,
        detectedStack: Array.from(new Set(stack)),
        hasReadme: files.some((f) => f.toLowerCase() === 'readme.md'),
        packageSummary,
        topLevelEntries: Array.from(new Set(files.map((f) => f.split('/')[0]))).slice(0, 40),
      };
    },
  }),

  defineTool({
    name: 'read_local_file',
    category: 'workspace',
    description: 'Membaca isi file teks dari workspace lokal (dibatasi ketat dalam workspace dan memblokir file sensitif seperti .env).',
    requiredScopes: [],
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path file relatif terhadap workspace lokal.' },
      },
      required: ['path'],
    },
    execute: async (args, ctx) => {
      const target = resolveSafeLocalPath(ctx.workspaceRoot, reqString(args, 'path'));
      const content = await fs.readFile(target, 'utf8');
      return {
        path: String(args.path),
        content: content.length > 20_000 ? `${content.slice(0, 20_000)}\n...[truncated]` : content,
      };
    },
  }),
];

export const TOOL_MAP = new Map<string, GitHubToolDefinition>(
  GITHUB_TOOLS.map((tool) => [tool.name, tool])
);

export function listToolMetadata(): ToolMetadata[] {
  return GITHUB_TOOLS.map(({ execute: _exec, ...meta }) => meta);
}
