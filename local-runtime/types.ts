export type RuntimeConnectionState = 'online' | 'offline' | 'connecting' | 'auth_required';

export type AntigravityConnectionState =
  | 'connected'
  | 'disconnected'
  | 'cli_not_installed'
  | 'not_authenticated'
  | 'authenticating'
  | 'error';

export type GitHubConnectionState = 'connected' | 'disconnected' | 'error';

export type AgentExecutionState =
  | 'idle'
  | 'thinking'
  | 'executing'
  | 'awaiting_confirmation'
  | 'completed'
  | 'failed'
  | 'stopped';

export type ToolCategory =
  | 'repository'
  | 'file'
  | 'branch'
  | 'commit'
  | 'issue'
  | 'pull_request'
  | 'release'
  | 'actions'
  | 'tag'
  | 'collaborator'
  | 'workspace';

export interface AntigravityStatus {
  state: AntigravityConnectionState;
  cliInstalled: boolean;
  cliVersion: string | null;
  cliPath: string | null;
  authenticated: boolean;
  agentAvailable: boolean;
  protocol: 'acp-jsonrpc-stdio';
  authUrl: string | null;
  lastCheckedAt: string;
  message: string;
  installGuides: {
    macosLinux: string;
    windowsPowershell: string;
    windowsCmd: string;
  };
}

export interface GitHubScopeAudit {
  connected: boolean;
  username: string | null;
  avatarUrl: string | null;
  name: string | null;
  scopes: string[];
  tokenType: 'classic' | 'fine-grained-or-unknown';
  capabilities: {
    repositories: boolean;
    deleteRepository: boolean;
    workflows: boolean;
    collaborators: boolean;
  };
  warnings: string[];
  error?: string;
}

export interface RuntimeStatusPayload {
  online: boolean;
  version: string;
  host: string;
  port: number;
  workspaceRoot: string;
  uptimeSeconds: number;
  antigravity: AntigravityStatus;
  github: GitHubScopeAudit;
  activeRunId: string | null;
  pendingConfirmations: ConfirmationRequest[];
}

export interface ToolMetadata {
  name: string;
  category: ToolCategory;
  description: string;
  requiredScopes: string[];
  destructive: boolean;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description: string; enum?: string[] }>;
    required?: string[];
  };
}

export interface ConfirmationRequest {
  id: string;
  runId: string;
  toolName: string;
  actionName: string;
  targetRepo: string;
  summary: string;
  changes: string[];
  impact: string;
  severity: 'high' | 'critical';
  createdAt: string;
  expiresAt: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
}

export interface WorkflowStepEvent {
  id: string;
  stage:
    | 'receive_instruction'
    | 'understand_intent'
    | 'analyze_context'
    | 'select_tools'
    | 'validate_parameters'
    | 'check_permissions'
    | 'request_confirmation'
    | 'execute_tool'
    | 'validate_result'
    | 'return_result';
  label: string;
  status: 'running' | 'completed' | 'failed' | 'waiting';
  detail?: string;
  timestamp: string;
}

export interface ToolExecutionLog {
  id: string;
  toolName: string;
  category: ToolCategory;
  status: 'running' | 'awaiting_confirmation' | 'completed' | 'failed' | 'cancelled';
  argsSummary: Record<string, unknown>;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  resultSummary?: string;
  error?: string;
}

export type AgentStreamEvent =
  | { type: 'run_started'; runId: string; timestamp: string }
  | { type: 'status'; state: AgentExecutionState; message?: string }
  | { type: 'workflow_step'; step: WorkflowStepEvent }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_start'; log: ToolExecutionLog }
  | { type: 'tool_result'; log: ToolExecutionLog }
  | { type: 'confirmation_required'; confirmation: ConfirmationRequest }
  | { type: 'confirmation_resolved'; confirmationId: string; approved: boolean }
  | { type: 'error'; message: string; code?: string }
  | { type: 'run_completed'; runId: string; stopReason: string; timestamp: string };
