import readline from 'node:readline';
import { listToolMetadata } from './github-tools';

/**
 * Local MCP (Model Context Protocol) JSON-RPC 2.0 stdio server spawned by `agy acp`.
 *
 * SECURITY DESIGN:
 * - This process NEVER receives the user's GitHub PAT.
 * - Every `tools/call` forwards strictly to the Local Runtime internal loopback endpoint
 *   using an ephemeral per-run nonce (`MCP_INTERNAL_NONCE`), where the Local Runtime:
 *     1. Validates parameters & token scopes.
 *     2. Enforces the Confirmation Gate for destructive actions.
 *     3. Injects the GitHub PAT exclusively inside the GitHub Tool Executor.
 *     4. Streams live execution logs to the user's UI.
 */

const RUNTIME_URL = process.env.MCP_RUNTIME_URL || 'http://127.0.0.1:3030';
const INTERNAL_NONCE = process.env.MCP_INTERNAL_NONCE || '';
const RUN_ID = process.env.MCP_RUN_ID || 'unknown';

interface McpRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function send(msg: Record<string, unknown>) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleRequest(req: McpRequest) {
  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: 'github-uploader-local-mcp',
          version: '1.0.0',
        },
      },
    });
    return;
  }

  if (req.method === 'notifications/initialized') {
    return;
  }

  if (req.method === 'tools/list') {
    const tools = listToolMetadata().map((t) => ({
      name: t.name,
      description: `${t.description}${t.destructive ? ' [REQUIRES USER CONFIRMATION]' : ''}`,
      inputSchema: t.parameters,
    }));
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: { tools },
    });
    return;
  }

  if (req.method === 'tools/call') {
    const toolName = String(req.params?.name ?? '');
    const args = (req.params?.arguments ?? {}) as Record<string, unknown>;

    try {
      const res = await fetch(`${RUNTIME_URL}/internal/mcp-execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-MCP-Nonce': INTERNAL_NONCE,
        },
        body: JSON.stringify({
          runId: RUN_ID,
          toolName,
          args,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        result?: unknown;
        error?: string;
      };

      if (!res.ok || !payload.ok) {
        send({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: payload.error || `Tool ${toolName} gagal dijalankan (HTTP ${res.status}).`,
              },
            ],
          },
        });
        return;
      }

      send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(payload.result, null, 2),
            },
          ],
        },
      });
    } catch (err) {
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: err instanceof Error ? err.message : 'Gagal menghubungi Local Runtime.',
            },
          ],
        },
      });
    }
    return;
  }

  if (req.id !== undefined) {
    send({
      jsonrpc: '2.0',
      id: req.id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed) as McpRequest;
    void handleRequest(parsed);
  } catch {
    // ignore malformed json line
  }
});
