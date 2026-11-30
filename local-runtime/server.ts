import crypto from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { AntigravityManager } from './antigravity-bridge';
import { auditGitHubToken, listToolMetadata, TOOL_MAP, type GitHubToolContext } from './github-tools';
import {
  ConfirmationManager,
  isDestructiveTool,
  redactSecrets,
  sanitizeArgsForLog,
  validateHostHeader,
  validateOriginHeader,
  verifyRuntimeBearerToken,
} from './security';
import type {
  AgentStreamEvent,
  GitHubScopeAudit,
  RuntimeStatusPayload,
  ToolExecutionLog,
  WorkflowStepEvent,
} from './types';

export interface LocalRuntimeOptions {
  port?: number;
  host?: string;
  authToken?: string;
  workspaceRoot?: string;
  allowedOrigins?: string[];
}

const RUNTIME_VERSION = '1.0.0';
const MAX_BODY_BYTES = 1_048_576; // 1 MB

function readJsonBody<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Payload melebihi batas ukuran maksimum (1MB).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({} as T);
        return;
      }
      try {
        resolve(JSON.parse(raw) as T);
      } catch {
        reject(new Error('Body request harus berupa JSON yang valid.'));
      }
    });

    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(payload));
}

function sendSse(res: ServerResponse, event: AgentStreamEvent) {
  if (!res.writableEnded) {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }
}

export function createLocalRuntimeServer(options: LocalRuntimeOptions = {}) {
  const port = options.port ?? Number(process.env.LOCAL_RUNTIME_PORT || 3030);
  const host = '127.0.0.1'; // Strictly loopback only — never bind to 0.0.0.0
  const authToken =
    options.authToken ??
    process.env.LOCAL_RUNTIME_TOKEN?.trim() ??
    crypto.randomBytes(24).toString('hex');
  const workspaceRoot = path.resolve(
    options.workspaceRoot ?? process.env.LOCAL_WORKSPACE_ROOT ?? process.cwd()
  );
  const extraOrigins = [
    ...(options.allowedOrigins ?? []),
    ...(process.env.LOCAL_RUNTIME_ALLOWED_ORIGINS
      ? process.env.LOCAL_RUNTIME_ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
      : []),
  ];

  const startedAt = Date.now();
  const antigravity = new AntigravityManager(workspaceRoot);
  const confirmations = new ConfirmationManager(5 * 60 * 1000);

  // GitHub PAT lives strictly in local process memory — never persisted to disk, never sent to AI or cloud
  let githubSession: {
    token: string;
    defaultOwner: string;
    defaultRepo: string;
    defaultBranch: string;
    audit: GitHubScopeAudit;
  } | null = null;

  let activeRun: {
    runId: string;
    mcpNonce: string;
    res: ServerResponse;
    aborted: boolean;
  } | null = null;

  const emptyGithubAudit = (): GitHubScopeAudit => ({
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
    warnings: ['Hubungkan GitHub Personal Access Token Classic di Pengaturan.'],
  });

  const emitWorkflowStep = (
    res: ServerResponse,
    stage: WorkflowStepEvent['stage'],
    label: string,
    status: WorkflowStepEvent['status'],
    detail?: string
  ) => {
    sendSse(res, {
      type: 'workflow_step',
      step: {
        id: `step_${crypto.randomBytes(4).toString('hex')}`,
        stage,
        label,
        status,
        detail,
        timestamp: new Date().toISOString(),
      },
    });
  };

  async function executeToolSafely(params: {
    runId: string;
    toolName: string;
    args: Record<string, unknown>;
    streamRes?: ServerResponse;
  }): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    const tool = TOOL_MAP.get(params.toolName);
    if (!tool) {
      return { ok: false, error: `Tool "${params.toolName}" tidak ditemukan.` };
    }

    const logId = `tool_${crypto.randomBytes(5).toString('hex')}`;
    const started = Date.now();
    const secrets = githubSession?.token ? [githubSession.token] : [];
    const safeArgs = sanitizeArgsForLog(params.args, secrets);

    const log: ToolExecutionLog = {
      id: logId,
      toolName: tool.name,
      category: tool.category,
      status: 'running',
      argsSummary: safeArgs,
      startedAt: new Date(started).toISOString(),
    };

    if (params.streamRes) {
      emitWorkflowStep(
        params.streamRes,
        'validate_parameters',
        `Validasi parameter tool ${tool.name}`,
        'completed'
      );
    }

    // Permission check against audited PAT scopes
    if (tool.requiredScopes.length > 0) {
      if (!githubSession?.token || !githubSession.audit.connected) {
        const msg = 'GitHub Personal Access Token belum terhubung ke Local Runtime.';
        if (params.streamRes) {
          emitWorkflowStep(params.streamRes, 'check_permissions', 'Pemeriksaan izin GitHub', 'failed', msg);
        }
        return { ok: false, error: msg };
      }

      if (
        githubSession.audit.tokenType === 'classic' &&
        tool.requiredScopes.includes('delete_repo') &&
        !githubSession.audit.scopes.includes('delete_repo')
      ) {
        const msg = 'Scope token tidak mencukupi: operasi ini membutuhkan scope "delete_repo" pada GitHub Classic PAT Anda.';
        if (params.streamRes) {
          emitWorkflowStep(params.streamRes, 'check_permissions', 'Scope tidak mencukupi', 'failed', msg);
        }
        return { ok: false, error: msg };
      }

      if (params.streamRes) {
        emitWorkflowStep(
          params.streamRes,
          'check_permissions',
          `Izin token diverifikasi (${tool.requiredScopes.join(', ')})`,
          'completed'
        );
      }
    }

    // Mandatory server-side confirmation gate for destructive / sensitive actions
    if (isDestructiveTool(tool.name)) {
      log.status = 'awaiting_confirmation';
      if (params.streamRes) {
        sendSse(params.streamRes, { type: 'tool_start', log: { ...log } });
        sendSse(params.streamRes, {
          type: 'status',
          state: 'awaiting_confirmation',
          message: `Menunggu konfirmasi pengguna untuk ${tool.name}`,
        });
        emitWorkflowStep(
          params.streamRes,
          'request_confirmation',
          `Menunggu konfirmasi eksplisit untuk ${tool.name}`,
          'waiting'
        );
      }

      const approved = await confirmations.requestConfirmation(
        params.runId,
        tool.name,
        params.args,
        githubSession?.defaultRepo ?? '',
        (confirmation) => {
          if (params.streamRes) {
            sendSse(params.streamRes, { type: 'confirmation_required', confirmation });
          }
        }
      );

      if (!approved) {
        log.status = 'cancelled';
        log.completedAt = new Date().toISOString();
        log.durationMs = Date.now() - started;
        log.error = 'Dibatalkan oleh pengguna pada dialog konfirmasi keamanan.';
        if (params.streamRes) {
          emitWorkflowStep(
            params.streamRes,
            'request_confirmation',
            `Tindakan ${tool.name} dibatalkan pengguna`,
            'failed'
          );
          sendSse(params.streamRes, { type: 'tool_result', log: { ...log } });
        }
        return { ok: false, error: 'Tindakan dibatalkan oleh pengguna. Jangan mengulangi tindakan ini tanpa izin baru.' };
      }

      if (params.streamRes) {
        emitWorkflowStep(
          params.streamRes,
          'request_confirmation',
          `Pengguna menyetujui eksekusi ${tool.name}`,
          'completed'
        );
      }
    }

    log.status = 'running';
    if (params.streamRes) {
      sendSse(params.streamRes, { type: 'status', state: 'executing', message: `Menjalankan ${tool.name}...` });
      sendSse(params.streamRes, { type: 'tool_start', log: { ...log } });
      emitWorkflowStep(params.streamRes, 'execute_tool', `Menjalankan ${tool.name}`, 'running');
    }

    const ctx: GitHubToolContext = {
      token: githubSession?.token ?? '',
      defaultOwner: githubSession?.defaultOwner || githubSession?.audit.username || '',
      defaultRepo: githubSession?.defaultRepo || '',
      defaultBranch: githubSession?.defaultBranch || 'main',
      workspaceRoot,
      grantedScopes: githubSession?.audit.scopes ?? [],
    };

    try {
      const result = await tool.execute(params.args, ctx);
      const safeResultText = redactSecrets(JSON.stringify(result), secrets);
      const safeResult = JSON.parse(safeResultText) as unknown;

      log.status = 'completed';
      log.completedAt = new Date().toISOString();
      log.durationMs = Date.now() - started;
      log.resultSummary = safeResultText.length > 260 ? `${safeResultText.slice(0, 260)}...` : safeResultText;

      if (params.streamRes) {
        emitWorkflowStep(params.streamRes, 'validate_result', `Hasil ${tool.name} tervalidasi dari API`, 'completed');
        sendSse(params.streamRes, { type: 'tool_result', log: { ...log } });
      }
      return { ok: true, result: safeResult };
    } catch (err) {
      const errMsg = redactSecrets(err instanceof Error ? err.message : 'Eksekusi tool gagal', secrets);
      log.status = 'failed';
      log.completedAt = new Date().toISOString();
      log.durationMs = Date.now() - started;
      log.error = errMsg;

      if (params.streamRes) {
        emitWorkflowStep(params.streamRes, 'execute_tool', `Gagal menjalankan ${tool.name}`, 'failed', errMsg);
        sendSse(params.streamRes, { type: 'tool_result', log: { ...log } });
      }
      return { ok: false, error: errMsg };
    }
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://${host}:${port}`);
    const origin = req.headers.origin;

    // 1. DNS Rebinding protection via strict Host validation
    if (!validateHostHeader(req.headers.host, port)) {
      sendJson(res, 403, { error: 'Forbidden: Host header tidak valid (proteksi DNS rebinding).' });
      return;
    }

    // 2. Strict CORS allowlist (never `*`)
    if (!validateOriginHeader(origin, extraOrigins)) {
      sendJson(res, 403, { error: 'Forbidden: Origin tidak berada dalam allowlist Local Runtime.' });
      return;
    }

    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Max-Age', '600');
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Public minimal health endpoint (no sensitive info leaked)
    if (req.method === 'GET' && reqUrl.pathname === '/health') {
      sendJson(res, 200, {
        online: true,
        version: RUNTIME_VERSION,
        host,
        port,
        requiresAuth: true,
      });
      return;
    }

    // Internal loopback-only MCP bridge callback (authenticated with ephemeral per-run nonce)
    if (req.method === 'POST' && reqUrl.pathname === '/internal/mcp-execute') {
      const providedNonce = String(req.headers['x-mcp-nonce'] ?? '');
      if (
        !activeRun ||
        !providedNonce ||
        providedNonce.length !== activeRun.mcpNonce.length ||
        !crypto.timingSafeEqual(Buffer.from(providedNonce), Buffer.from(activeRun.mcpNonce))
      ) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized internal MCP call.' });
        return;
      }

      try {
        const body = await readJsonBody<{ runId?: string; toolName?: string; args?: Record<string, unknown> }>(req);
        const execResult = await executeToolSafely({
          runId: activeRun.runId,
          toolName: String(body.toolName ?? ''),
          args: (body.args ?? {}) as Record<string, unknown>,
          streamRes: activeRun.res,
        });
        sendJson(res, execResult.ok ? 200 : 400, execResult);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'Invalid MCP request' });
      }
      return;
    }

    // 3. Local Runtime Bearer Authentication for all protected endpoints
    if (!verifyRuntimeBearerToken(req.headers.authorization, authToken)) {
      sendJson(res, 401, {
        error: 'Unauthorized: Pairing token Local Runtime diperlukan pada header Authorization.',
      });
      return;
    }

    try {
      // GET /api/status
      if (req.method === 'GET' && reqUrl.pathname === '/api/status') {
        const agyStatus = await antigravity.inspectStatus(false);
        const payload: RuntimeStatusPayload = {
          online: true,
          version: RUNTIME_VERSION,
          host,
          port,
          workspaceRoot,
          uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
          antigravity: agyStatus,
          github: githubSession?.audit ?? emptyGithubAudit(),
          activeRunId: activeRun?.runId ?? null,
          pendingConfirmations: confirmations.listPending(),
        };
        sendJson(res, 200, payload);
        return;
      }

      // POST /api/antigravity/check
      if (req.method === 'POST' && reqUrl.pathname === '/api/antigravity/check') {
        const status = await antigravity.inspectStatus(true);
        sendJson(res, 200, status);
        return;
      }

      // POST /api/antigravity/connect
      if (req.method === 'POST' && reqUrl.pathname === '/api/antigravity/connect') {
        const status = await antigravity.connect();
        sendJson(res, 200, status);
        return;
      }

      // POST /api/antigravity/disconnect
      if (req.method === 'POST' && reqUrl.pathname === '/api/antigravity/disconnect') {
        const status = antigravity.disconnect();
        sendJson(res, 200, status);
        return;
      }

      // POST /api/github/session — binds PAT strictly into local process memory
      if (req.method === 'POST' && reqUrl.pathname === '/api/github/session') {
        const body = await readJsonBody<{
          token?: string;
          username?: string;
          repo?: string;
          branch?: string;
        }>(req);

        const token = String(body.token ?? '').trim();
        if (!token) {
          sendJson(res, 400, { error: 'GitHub Personal Access Token wajib diisi.' });
          return;
        }

        const audit = await auditGitHubToken(token);
        if (!audit.connected) {
          sendJson(res, 401, audit);
          return;
        }

        githubSession = {
          token,
          defaultOwner: String(body.username ?? audit.username ?? '').trim(),
          defaultRepo: String(body.repo ?? '').trim(),
          defaultBranch: String(body.branch ?? 'main').trim(),
          audit,
        };

        sendJson(res, 200, audit);
        return;
      }

      // DELETE /api/github/session
      if (req.method === 'DELETE' && reqUrl.pathname === '/api/github/session') {
        githubSession = null;
        sendJson(res, 200, emptyGithubAudit());
        return;
      }

      // GET /api/tools
      if (req.method === 'GET' && reqUrl.pathname === '/api/tools') {
        sendJson(res, 200, { tools: listToolMetadata() });
        return;
      }

      // POST /api/tools/execute — direct validated tool execution (also enforces Confirmation Gate)
      if (req.method === 'POST' && reqUrl.pathname === '/api/tools/execute') {
        const body = await readJsonBody<{ toolName?: string; args?: Record<string, unknown> }>(req);
        const toolName = String(body.toolName ?? '').trim();
        if (!toolName) {
          sendJson(res, 400, { ok: false, error: 'toolName wajib diisi.' });
          return;
        }
        const runId = `direct_${crypto.randomBytes(5).toString('hex')}`;
        const result = await executeToolSafely({
          runId,
          toolName,
          args: (body.args ?? {}) as Record<string, unknown>,
        });
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      // GET /api/workspace/analyze
      if (req.method === 'GET' && reqUrl.pathname === '/api/workspace/analyze') {
        const tool = TOOL_MAP.get('analyze_local_project');
        if (!tool) {
          sendJson(res, 500, { error: 'Analyzer tidak tersedia.' });
          return;
        }
        const result = await tool.execute({}, { token: '', workspaceRoot });
        sendJson(res, 200, result);
        return;
      }

      // POST /api/agent/confirm
      if (req.method === 'POST' && reqUrl.pathname === '/api/agent/confirm') {
        const body = await readJsonBody<{ confirmationId?: string; approved?: boolean }>(req);
        const confirmationId = String(body.confirmationId ?? '').trim();
        const approved = Boolean(body.approved);
        const resolved = confirmations.resolveConfirmation(confirmationId, approved);
        if (!resolved) {
          sendJson(res, 404, { error: 'Permintaan konfirmasi tidak ditemukan atau sudah kedaluwarsa.' });
          return;
        }
        if (activeRun && activeRun.runId === resolved.runId) {
          sendSse(activeRun.res, {
            type: 'confirmation_resolved',
            confirmationId,
            approved,
          });
        }
        sendJson(res, 200, { ok: true, confirmation: resolved });
        return;
      }

      // POST /api/agent/stop
      if (req.method === 'POST' && reqUrl.pathname === '/api/agent/stop') {
        if (activeRun) {
          const runId = activeRun.runId;
          activeRun.aborted = true;
          confirmations.cancelForRun(runId);
          antigravity.cancelRun(runId);
          sendSse(activeRun.res, { type: 'status', state: 'stopped', message: 'Eksekusi dihentikan oleh pengguna.' });
          sendSse(activeRun.res, {
            type: 'run_completed',
            runId,
            stopReason: 'cancelled',
            timestamp: new Date().toISOString(),
          });
          activeRun.res.end();
          activeRun = null;
        }
        sendJson(res, 200, { stopped: true });
        return;
      }

      // POST /api/agent/chat — SSE Autonomous Agent Workflow powered by Antigravity CLI (agy acp) + MCP GitHub Tools
      if (req.method === 'POST' && reqUrl.pathname === '/api/agent/chat') {
        if (activeRun) {
          sendJson(res, 409, { error: 'Agent sedang menjalankan tugas lain. Hentikan tugas aktif terlebih dahulu.' });
          return;
        }

        const body = await readJsonBody<{
          message?: string;
          history?: Array<{ role: string; content: string }>;
          context?: { owner?: string; repo?: string; branch?: string };
        }>(req);

        const userMessage = String(body.message ?? '').trim();
        if (!userMessage) {
          sendJson(res, 400, { error: 'Pesan instruksi tidak boleh kosong.' });
          return;
        }

        const agyStatus = await antigravity.inspectStatus(false);
        if (!agyStatus.cliInstalled || !agyStatus.authenticated) {
          sendJson(res, 503, {
            error: agyStatus.message,
            code: agyStatus.cliInstalled ? 'ANTIGRAVITY_NOT_AUTHENTICATED' : 'ANTIGRAVITY_CLI_MISSING',
            antigravity: agyStatus,
          });
          return;
        }

        // Update default repo context (without touching PAT)
        if (githubSession && body.context) {
          if (body.context.owner) githubSession.defaultOwner = body.context.owner;
          if (body.context.repo) githubSession.defaultRepo = body.context.repo;
          if (body.context.branch) githubSession.defaultBranch = body.context.branch;
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });

        const runId = `run_${crypto.randomBytes(6).toString('hex')}`;
        const mcpNonce = crypto.randomBytes(24).toString('hex');
        activeRun = { runId, mcpNonce, res, aborted: false };

        req.on('close', () => {
          if (activeRun && activeRun.runId === runId) {
            activeRun.aborted = true;
            confirmations.cancelForRun(runId);
            antigravity.cancelRun(runId);
            activeRun = null;
          }
        });

        sendSse(res, { type: 'run_started', runId, timestamp: new Date().toISOString() });
        sendSse(res, { type: 'status', state: 'thinking', message: 'Memahami instruksi & menyiapkan konteks...' });
        emitWorkflowStep(res, 'receive_instruction', 'Menerima instruksi pengguna', 'completed');
        emitWorkflowStep(res, 'understand_intent', 'Menganalisis intent & rencana eksekusi via Antigravity', 'running');

        const historyLines = (body.history ?? [])
          .slice(-8)
          .map((m) => `${m.role === 'user' ? 'USER' : 'ASSISTANT'}: ${redactSecrets(m.content, githubSession?.token ? [githubSession.token] : [])}`)
          .join('\n');

        const systemContext = [
          'Anda adalah AI GitHub Management Agent terintegrasi pada aplikasi GitHub Uploader (githubupps).',
          'Gunakan MCP tools dari server "github-uploader-tools" untuk benar-benar menjalankan operasi GitHub dan inspeksi workspace lokal.',
          'JANGAN pernah mengklaim operasi berhasil sebelum mendapatkan hasil valid dari tool.',
          'JANGAN pernah meminta atau menampilkan GitHub Personal Access Token pengguna — autentikasi ditangani otomatis secara aman oleh GitHub Tool Executor lokal.',
          `Konteks GitHub aktif: owner="${githubSession?.defaultOwner || githubSession?.audit.username || 'belum dipilih'}", repo="${githubSession?.defaultRepo || 'belum dipilih'}", branch="${githubSession?.defaultBranch || 'main'}".`,
          'Jawab dalam bahasa Indonesia yang ringkas, profesional, dan jelas, sertakan URL GitHub atau hasil nyata dari tool.',
          historyLines ? `Riwayat percakapan singkat:\n${historyLines}` : '',
        ]
          .filter(Boolean)
          .join('\n');

        const mcpServerScript = path.resolve(process.cwd(), 'local-runtime', 'mcp-github-server.ts');
        const tsxCli = path.resolve(process.cwd(), 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');

        try {
          emitWorkflowStep(res, 'analyze_context', 'Menghubungkan sesi Antigravity ACP dengan MCP GitHub Tools', 'completed');
          const { stopReason } = await antigravity.runAcpPrompt({
            runId,
            prompt: userMessage,
            systemContext,
            mcpServerCommand: tsxCli,
            mcpServerArgs: [mcpServerScript],
            mcpEnv: [
              { name: 'MCP_RUNTIME_URL', value: `http://${host}:${port}` },
              { name: 'MCP_INTERNAL_NONCE', value: mcpNonce },
              { name: 'MCP_RUN_ID', value: runId },
            ],
            onTextDelta: (delta) => {
              const safeDelta = redactSecrets(delta, githubSession?.token ? [githubSession.token] : []);
              sendSse(res, { type: 'text_delta', delta: safeDelta });
            },
            onStatus: (msg) => {
              sendSse(res, { type: 'status', state: 'thinking', message: msg });
            },
          });

          if (activeRun && activeRun.runId === runId && !activeRun.aborted) {
            emitWorkflowStep(res, 'return_result', 'Tugas selesai dan respons dikirim', 'completed');
            sendSse(res, { type: 'status', state: 'completed', message: 'Tugas selesai.' });
            sendSse(res, {
              type: 'run_completed',
              runId,
              stopReason,
              timestamp: new Date().toISOString(),
            });
            res.end();
          }
        } catch (err) {
          if (activeRun && activeRun.runId === runId && !activeRun.aborted) {
            const safeErr = redactSecrets(
              err instanceof Error ? err.message : 'Terjadi kesalahan saat menjalankan Agent.',
              githubSession?.token ? [githubSession.token] : []
            );
            sendSse(res, { type: 'status', state: 'failed', message: safeErr });
            sendSse(res, { type: 'error', message: safeErr });
            sendSse(res, {
              type: 'run_completed',
              runId,
              stopReason: 'error',
              timestamp: new Date().toISOString(),
            });
            res.end();
          }
        } finally {
          if (activeRun && activeRun.runId === runId) {
            confirmations.cancelForRun(runId);
            activeRun = null;
          }
        }
        return;
      }

      sendJson(res, 404, { error: `Endpoint tidak ditemukan: ${reqUrl.pathname}` });
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : 'Kesalahan internal Local Runtime.',
        githubSession?.token ? [githubSession.token] : []
      );
      sendJson(res, 400, { error: msg });
    }
  });

  return {
    server,
    host,
    port,
    authToken,
    workspaceRoot,
    start: () =>
      new Promise<void>((resolve) => {
        server.listen(port, host, () => resolve());
      }),
    stop: () =>
      new Promise<void>((resolve, reject) => {
        antigravity.disconnect();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

// Start standalone CLI runtime when invoked directly
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const runtime = createLocalRuntimeServer();
  void runtime.start().then(() => {
    console.log('');
    console.log('==============================================================');
    console.log('  githubupps — Local AI Agent Runtime (Antigravity Bridge)');
    console.log('==============================================================');
    console.log(`  Endpoint       : http://${runtime.host}:${runtime.port}`);
    console.log(`  Workspace Root : ${runtime.workspaceRoot}`);
    console.log(`  Pairing Token  : ${runtime.authToken}`);
    console.log('--------------------------------------------------------------');
    console.log('  Keamanan:');
    console.log('  • Hanya mendengar di 127.0.0.1 (lokal perangkat Anda)');
    console.log('  • DNS Rebinding & CORS Allowlist aktif');
    console.log('  • GitHub PAT disimpan hanya di memori lokal, tidak ke cloud');
    console.log('==============================================================');
    console.log('');
  });

  const shutdown = () => {
    void runtime.stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
