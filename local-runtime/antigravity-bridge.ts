import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { AntigravityStatus } from './types';

export const ANTIGRAVITY_INSTALL_GUIDES = {
  macosLinux: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
  windowsPowershell: 'irm https://antigravity.google/cli/install.ps1 | iex',
  windowsCmd: 'curl -fsSL https://antigravity.google/cli/install.cmd -o install.cmd && install.cmd && del install.cmd',
};

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

async function fileExecutable(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the official `agy` binary path from PATH or default user install directories.
 * Never fabricates installation if binary is absent.
 */
export async function findAntigravityBinary(): Promise<string | null> {
  const candidates: string[] = [];
  const envBin = process.env.ANTIGRAVITY_CLI_PATH?.trim();
  if (envBin) candidates.push(envBin);

  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const binNames = process.platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy'] : ['agy'];

  for (const dir of pathDirs) {
    for (const name of binNames) {
      candidates.push(path.join(dir, name));
    }
  }

  const home = os.homedir();
  candidates.push(
    path.join(home, '.local', 'bin', 'agy'),
    path.join(home, '.antigravity', 'bin', 'agy'),
    '/usr/local/bin/agy'
  );

  for (const candidate of candidates) {
    if (await fileExecutable(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Runs `agy --version` with shell: false and a strict timeout.
 */
export async function getAntigravityCliVersion(binaryPath: string): Promise<string | null> {
  return new Promise((resolve) => {
    let stdout = '';
    const child = spawn(binaryPath, ['--version'], {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      resolve(null);
    }, 5000);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });

    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(stdout.trim() || 'installed');
      } else {
        resolve(null);
      }
    });
  });
}

function isAuthErrorMessage(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes('auth') ||
    lower.includes('login') ||
    lower.includes('sign in') ||
    lower.includes('unauthenticated') ||
    lower.includes('credential') ||
    lower.includes('unauthorized')
  );
}

/**
 * Probes official `agy acp` over JSON-RPC 2.0 stdio (`initialize` + `session/new`)
 * to verify real authentication status without reading or touching any internal keyring/token files.
 */
export async function probeAntigravityAcpAuth(
  binaryPath: string,
  workspaceRoot: string
): Promise<{ authenticated: boolean; message: string; authUrl: string | null }> {
  return new Promise((resolve) => {
    let settled = false;
    let stderrBuf = '';
    let detectedUrl: string | null = null;

    const child = spawn(binaryPath, ['acp'], {
      shell: false,
      cwd: workspaceRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const finish = (result: { authenticated: boolean; message: string; authUrl: string | null }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        authenticated: false,
        message: 'Timeout saat memverifikasi sesi Antigravity ACP. Pastikan Anda sudah login melalui Antigravity CLI.',
        authUrl: detectedUrl,
      });
    }, 8000);

    const rl = readline.createInterface({ input: child.stdout });

    const sendRpc = (payload: Record<string, unknown>) => {
      if (!child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      }
    };

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: JsonRpcResponse;
      try {
        msg = JSON.parse(trimmed) as JsonRpcResponse;
      } catch {
        return;
      }

      if (msg.id === 1) {
        if (msg.error) {
          const errText = msg.error.message || 'Initialize ACP gagal';
          finish({
            authenticated: false,
            message: isAuthErrorMessage(errText)
              ? 'Antigravity CLI belum login. Klik "Connect Antigravity" untuk memulai autentikasi Google resmi.'
              : `ACP initialize gagal: ${errText}`,
            authUrl: detectedUrl,
          });
          return;
        }
        // Check if initialize advertised required auth methods without active session
        sendRpc({
          jsonrpc: '2.0',
          id: 2,
          method: 'session/new',
          params: {
            cwd: workspaceRoot,
            mcpServers: [],
          },
        });
      } else if (msg.id === 2) {
        if (msg.error) {
          const errText = msg.error.message || 'Autentikasi diperlukan';
          finish({
            authenticated: false,
            message: isAuthErrorMessage(errText)
              ? 'Akun Antigravity belum terautentikasi. Jalankan login resmi melalui tombol Connect Antigravity.'
              : `Sesi Antigravity tidak siap: ${errText}`,
            authUrl: detectedUrl,
          });
        } else if (msg.result && typeof msg.result.sessionId === 'string') {
          finish({
            authenticated: true,
            message: 'Antigravity CLI terverifikasi melalui protokol resmi ACP.',
            authUrl: null,
          });
        } else {
          finish({
            authenticated: false,
            message: 'Respons ACP tidak mengembalikan sessionId yang valid.',
            authUrl: null,
          });
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderrBuf += text;
      const urlMatch = text.match(/https:\/\/[^\s"'<>]+/);
      if (urlMatch) detectedUrl = urlMatch[0];
    });

    child.on('error', (err) => {
      finish({
        authenticated: false,
        message: `Gagal menjalankan agy acp: ${err.message}`,
        authUrl: detectedUrl,
      });
    });

    child.on('close', (code) => {
      if (!settled) {
        const cleanErr = stderrBuf.trim().slice(0, 240);
        finish({
          authenticated: false,
          message:
            cleanErr ||
            `Proses agy acp berhenti (exit code ${code ?? 'unknown'}). Pastikan Anda sudah login dengan akun Google Anda.`,
          authUrl: detectedUrl,
        });
      }
    });

    sendRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: 1,
        capabilities: {},
      },
    });
  });
}

export class AntigravityManager {
  private activeLoginProcess: ChildProcessWithoutNullStreams | null = null;
  private activeAcpProcesses = new Map<string, ChildProcessWithoutNullStreams>();
  private manualDisconnected = false;
  private latestAuthUrl: string | null = null;
  private lastStatus: AntigravityStatus;

  constructor(private readonly workspaceRoot: string) {
    this.lastStatus = {
      state: 'disconnected',
      cliInstalled: false,
      cliVersion: null,
      cliPath: null,
      authenticated: false,
      agentAvailable: false,
      protocol: 'acp-jsonrpc-stdio',
      authUrl: null,
      lastCheckedAt: new Date().toISOString(),
      message: 'Belum diperiksa. Jalankan pemeriksaan status Antigravity CLI.',
      installGuides: ANTIGRAVITY_INSTALL_GUIDES,
    };
  }

  getCachedStatus(): AntigravityStatus {
    return this.lastStatus;
  }

  async inspectStatus(forceReconnect = false): Promise<AntigravityStatus> {
    if (forceReconnect) {
      this.manualDisconnected = false;
    }

    const binaryPath = await findAntigravityBinary();
    const now = new Date().toISOString();

    if (!binaryPath) {
      this.lastStatus = {
        state: 'cli_not_installed',
        cliInstalled: false,
        cliVersion: null,
        cliPath: null,
        authenticated: false,
        agentAvailable: false,
        protocol: 'acp-jsonrpc-stdio',
        authUrl: null,
        lastCheckedAt: now,
        message: 'Antigravity CLI (agy) tidak ditemukan di perangkat ini. Ikuti panduan instalasi resmi di bawah.',
        installGuides: ANTIGRAVITY_INSTALL_GUIDES,
      };
      return this.lastStatus;
    }

    const version = await getAntigravityCliVersion(binaryPath);

    if (this.manualDisconnected) {
      this.lastStatus = {
        state: 'disconnected',
        cliInstalled: true,
        cliVersion: version,
        cliPath: binaryPath,
        authenticated: false,
        agentAvailable: false,
        protocol: 'acp-jsonrpc-stdio',
        authUrl: null,
        lastCheckedAt: now,
        message: 'Koneksi Antigravity diputuskan dari Local Runtime. Klik Reconnect untuk menyambungkan kembali.',
        installGuides: ANTIGRAVITY_INSTALL_GUIDES,
      };
      return this.lastStatus;
    }

    const probe = await probeAntigravityAcpAuth(binaryPath, this.workspaceRoot);

    this.lastStatus = {
      state: probe.authenticated ? 'connected' : 'not_authenticated',
      cliInstalled: true,
      cliVersion: version,
      cliPath: binaryPath,
      authenticated: probe.authenticated,
      agentAvailable: probe.authenticated,
      protocol: 'acp-jsonrpc-stdio',
      authUrl: probe.authUrl ?? this.latestAuthUrl,
      lastCheckedAt: now,
      message: probe.message,
      installGuides: ANTIGRAVITY_INSTALL_GUIDES,
    };

    return this.lastStatus;
  }

  /**
   * Starts the official `agy acp --login` authentication flow without ever touching internal tokens.
   */
  async connect(): Promise<AntigravityStatus> {
    this.manualDisconnected = false;
    const status = await this.inspectStatus(true);
    if (!status.cliInstalled || !status.cliPath) {
      return status;
    }
    if (status.authenticated) {
      return status;
    }

    if (this.activeLoginProcess) {
      try {
        this.activeLoginProcess.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.activeLoginProcess = null;
    }

    this.latestAuthUrl = null;
    const child = spawn(status.cliPath, ['acp', '--login'], {
      shell: false,
      cwd: this.workspaceRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.activeLoginProcess = child;

    const captureUrl = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      const match = text.match(/https:\/\/[^\s"'<>]+/);
      if (match) {
        this.latestAuthUrl = match[0];
        this.lastStatus = {
          ...this.lastStatus,
          state: 'authenticating',
          authUrl: this.latestAuthUrl,
          message: 'Selesaikan login Google Anda melalui browser yang terbuka atau tautan autentikasi resmi.',
        };
      }
    };

    child.stdout.on('data', captureUrl);
    child.stderr.on('data', captureUrl);

    child.on('close', () => {
      if (this.activeLoginProcess === child) {
        this.activeLoginProcess = null;
      }
      void this.inspectStatus(false);
    });

    // Wait briefly (up to 1.8s) to capture any printed auth URL before returning honest authenticating state
    await new Promise((r) => setTimeout(r, 1800));

    this.lastStatus = {
      ...status,
      state: 'authenticating',
      authenticated: false,
      agentAvailable: false,
      authUrl: this.latestAuthUrl,
      lastCheckedAt: new Date().toISOString(),
      message: this.latestAuthUrl
        ? 'Autentikasi Antigravity sedang berlangsung. Buka tautan login Google resmi lalu klik Verifikasi Status.'
        : 'Proses login resmi `agy acp --login` dimulai. Selesaikan login Google di browser Anda, lalu klik Verifikasi Status.',
    };

    return this.lastStatus;
  }

  disconnect(): AntigravityStatus {
    this.manualDisconnected = true;
    this.latestAuthUrl = null;

    if (this.activeLoginProcess) {
      try {
        this.activeLoginProcess.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.activeLoginProcess = null;
    }

    for (const proc of this.activeAcpProcesses.values()) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    this.activeAcpProcesses.clear();

    this.lastStatus = {
      ...this.lastStatus,
      state: this.lastStatus.cliInstalled ? 'disconnected' : 'cli_not_installed',
      authenticated: false,
      agentAvailable: false,
      authUrl: null,
      lastCheckedAt: new Date().toISOString(),
      message: 'Sesi Antigravity di Local Runtime telah diputus. Untuk menghapus kredensial keyring OS, jalankan `/logout` di `agy`.',
    };
    return this.lastStatus;
  }

  cancelRun(runId: string): boolean {
    const proc = this.activeAcpProcesses.get(runId);
    if (!proc) return false;
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    this.activeAcpProcesses.delete(runId);
    return true;
  }

  /**
   * Executes a real Antigravity ACP turn (`initialize` -> `session/new` with MCP GitHub Server -> `session/prompt`)
   * streaming real `session/update` text deltas and tool lifecycle events.
   */
  async runAcpPrompt(options: {
    runId: string;
    prompt: string;
    systemContext: string;
    mcpServerCommand: string;
    mcpServerArgs: string[];
    mcpEnv: Array<{ name: string; value: string }>;
    onTextDelta: (delta: string) => void;
    onStatus: (message: string) => void;
  }): Promise<{ stopReason: string }> {
    const status = await this.inspectStatus(false);
    if (!status.cliInstalled || !status.cliPath) {
      throw new Error('Antigravity CLI (agy) belum terpasang di perangkat lokal Anda.');
    }
    if (!status.authenticated) {
      throw new Error('Akun Antigravity belum terautentikasi. Hubungkan akun Antigravity di Pengaturan terlebih dahulu.');
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let sessionId: string | null = null;
      let stderrText = '';

      const child = spawn(status.cliPath!, ['acp'], {
        shell: false,
        cwd: this.workspaceRoot,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      this.activeAcpProcesses.set(options.runId, child);

      const cleanup = () => {
        this.activeAcpProcesses.delete(options.runId);
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      };

      const sendRpc = (payload: Record<string, unknown>) => {
        if (!child.stdin.destroyed) {
          child.stdin.write(`${JSON.stringify(payload)}\n`);
        }
      };

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(new Error('Eksekusi Antigravity Agent melewati batas waktu (5 menit).'));
        }
      }, 5 * 60 * 1000);

      const rl = readline.createInterface({ input: child.stdout });

      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg: JsonRpcResponse;
        try {
          msg = JSON.parse(trimmed) as JsonRpcResponse;
        } catch {
          return;
        }

        // Handle streaming notifications from Antigravity ACP
        if (msg.method === 'session/update' && msg.params) {
          const update = (msg.params.update ?? msg.params) as Record<string, unknown>;
          const updateType = String(update.sessionUpdate ?? update.type ?? '');

          if (
            updateType === 'agent_message_chunk' ||
            updateType === 'message_chunk' ||
            updateType === 'text'
          ) {
            const content = update.content as { text?: string } | undefined;
            const text = typeof content?.text === 'string'
              ? content.text
              : typeof update.text === 'string'
                ? update.text
                : '';
            if (text) options.onTextDelta(text);
          } else if (updateType === 'agent_thought_chunk') {
            options.onStatus('Agent sedang menganalisis instruksi dan memilih tools...');
          } else if (updateType === 'tool_call' || updateType === 'tool_call_update') {
            const title = String(update.title ?? update.name ?? 'tool');
            options.onStatus(`Menjalankan tool: ${title}`);
          }
          return;
        }

        // Handle RPC responses
        if (msg.id === 1) {
          if (msg.error) {
            settled = true;
            clearTimeout(timeout);
            cleanup();
            reject(new Error(msg.error.message || 'Gagal inisialisasi protokol Antigravity ACP.'));
            return;
          }
          sendRpc({
            jsonrpc: '2.0',
            id: 2,
            method: 'session/new',
            params: {
              cwd: this.workspaceRoot,
              mcpServers: [
                {
                  name: 'github-uploader-tools',
                  command: options.mcpServerCommand,
                  args: options.mcpServerArgs,
                  env: options.mcpEnv,
                },
              ],
            },
          });
        } else if (msg.id === 2) {
          if (msg.error || !msg.result?.sessionId) {
            settled = true;
            clearTimeout(timeout);
            cleanup();
            reject(new Error(msg.error?.message || 'Gagal membuat sesi Antigravity ACP.'));
            return;
          }
          sessionId = String(msg.result.sessionId);
          sendRpc({
            jsonrpc: '2.0',
            id: 3,
            method: 'session/prompt',
            params: {
              sessionId,
              prompt: [
                {
                  type: 'text',
                  text: `${options.systemContext}\n\nInstruksi pengguna:\n${options.prompt}`,
                },
              ],
            },
          });
        } else if (msg.id === 3) {
          settled = true;
          clearTimeout(timeout);
          const stopReason = String(msg.result?.stopReason ?? 'end_turn');
          if (msg.error) {
            cleanup();
            reject(new Error(msg.error.message || 'Eksekusi prompt Antigravity gagal.'));
          } else {
            cleanup();
            resolve({ stopReason });
          }
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderrText += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          cleanup();
          reject(err);
        }
      });

      child.on('close', (code) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          cleanup();
          if (code === 0) {
            resolve({ stopReason: 'end_turn' });
          } else {
            reject(new Error(stderrText.trim() || `Proses Antigravity berhenti (exit code ${code ?? 'unknown'}).`));
          }
        }
      });

      sendRpc({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: 1,
          capabilities: {},
        },
      });
    });
  }
}
