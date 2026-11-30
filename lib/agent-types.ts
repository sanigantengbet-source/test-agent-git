import type {
  AgentExecutionState,
  AgentStreamEvent,
  AntigravityConnectionState,
  AntigravityStatus,
  ConfirmationRequest,
  GitHubConnectionState,
  GitHubScopeAudit,
  RuntimeConnectionState,
  RuntimeStatusPayload,
  ToolCategory,
  ToolExecutionLog,
  ToolMetadata,
  WorkflowStepEvent,
} from '@/local-runtime/types';

export type {
  AgentExecutionState,
  AgentStreamEvent,
  AntigravityConnectionState,
  AntigravityStatus,
  ConfirmationRequest,
  GitHubConnectionState,
  GitHubScopeAudit,
  RuntimeConnectionState,
  RuntimeStatusPayload,
  ToolCategory,
  ToolExecutionLog,
  ToolMetadata,
  WorkflowStepEvent,
};

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  status?: 'streaming' | 'completed' | 'failed' | 'stopped';
  toolLogs?: ToolExecutionLog[];
  workflowSteps?: WorkflowStepEvent[];
  error?: string;
}

export interface AgentConversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

export interface RuntimePreferences {
  runtimeUrl: string;
  autoSyncGitHubToken: boolean;
}
