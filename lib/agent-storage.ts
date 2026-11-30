import { get, set } from 'idb-keyval';
import type { AgentConversation, ChatMessage, RuntimePreferences } from './agent-types';

const CONVERSATIONS_IDB_KEY = 'github-uploader-agent-conversations';
const RUNTIME_PREFS_LS_KEY = 'github-uploader-runtime-prefs';

export const DEFAULT_RUNTIME_PREFS: RuntimePreferences = {
  runtimeUrl: 'http://127.0.0.1:3030',
  autoSyncGitHubToken: true,
};

const CLIENT_SECRET_PATTERNS: RegExp[] = [
  /ghp_[A-Za-z0-9_]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /gho_[A-Za-z0-9_]{20,}/g,
  /ghu_[A-Za-z0-9_]{20,}/g,
  /ghs_[A-Za-z0-9_]{20,}/g,
  /ghr_[A-Za-z0-9_]{20,}/g,
];

/**
 * Ensures GitHub Personal Access Tokens are never stored in chat history or logs.
 */
export function redactClientSecrets(text: string): string {
  let clean = text;
  for (const pattern of CLIENT_SECRET_PATTERNS) {
    clean = clean.replace(pattern, '[REDACTED_GITHUB_TOKEN]');
  }
  return clean;
}

export function sanitizeConversationForStorage(conv: AgentConversation): AgentConversation {
  return {
    ...conv,
    title: redactClientSecrets(conv.title),
    messages: conv.messages.map((msg) => ({
      ...msg,
      content: redactClientSecrets(msg.content),
      error: msg.error ? redactClientSecrets(msg.error) : undefined,
    })),
  };
}

export function deriveConversationTitle(firstPrompt: string): string {
  const clean = redactClientSecrets(firstPrompt).trim().replace(/\s+/g, ' ');
  if (!clean) return 'Percakapan Baru';
  return clean.length > 48 ? `${clean.slice(0, 48)}...` : clean;
}

export function createEmptyConversation(id?: string): AgentConversation {
  const now = new Date().toISOString();
  return {
    id: id ?? `conv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title: 'Percakapan Baru',
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

export function appendMessageToConversation(
  conv: AgentConversation,
  message: ChatMessage
): AgentConversation {
  const cleanMsg: ChatMessage = {
    ...message,
    content: redactClientSecrets(message.content),
    error: message.error ? redactClientSecrets(message.error) : undefined,
  };

  const nextMessages = [...conv.messages, cleanMsg];
  const nextTitle =
    conv.messages.length === 0 && cleanMsg.role === 'user'
      ? deriveConversationTitle(cleanMsg.content)
      : conv.title;

  return {
    ...conv,
    title: nextTitle,
    updatedAt: new Date().toISOString(),
    messages: nextMessages,
  };
}

export async function loadConversationsFromIDB(): Promise<AgentConversation[]> {
  try {
    const saved = await get<AgentConversation[]>(CONVERSATIONS_IDB_KEY);
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

export async function saveConversationsToIDB(conversations: AgentConversation[]): Promise<void> {
  try {
    const sanitized = conversations.map(sanitizeConversationForStorage);
    await set(CONVERSATIONS_IDB_KEY, sanitized);
  } catch {
    // ignore storage quota errors gracefully
  }
}

export function loadRuntimePreferences(): RuntimePreferences {
  if (typeof window === 'undefined') return DEFAULT_RUNTIME_PREFS;
  try {
    const raw = window.localStorage.getItem(RUNTIME_PREFS_LS_KEY);
    if (!raw) return DEFAULT_RUNTIME_PREFS;
    const parsed = JSON.parse(raw) as Partial<RuntimePreferences>;
    return {
      runtimeUrl:
        typeof parsed.runtimeUrl === 'string' && parsed.runtimeUrl.trim()
          ? parsed.runtimeUrl.trim()
          : DEFAULT_RUNTIME_PREFS.runtimeUrl,
      autoSyncGitHubToken:
        typeof parsed.autoSyncGitHubToken === 'boolean'
          ? parsed.autoSyncGitHubToken
          : DEFAULT_RUNTIME_PREFS.autoSyncGitHubToken,
    };
  } catch {
    return DEFAULT_RUNTIME_PREFS;
  }
}

export function saveRuntimePreferences(prefs: RuntimePreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RUNTIME_PREFS_LS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}
