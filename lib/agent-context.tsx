'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useGithub } from '@/lib/github-context';
import {
  appendMessageToConversation,
  createEmptyConversation,
  DEFAULT_RUNTIME_PREFS,
  loadConversationsFromIDB,
  loadRuntimePreferences,
  redactClientSecrets,
  saveConversationsToIDB,
  saveRuntimePreferences,
} from '@/lib/agent-storage';
import {
  auditGitHubTokenInBrowser,
  checkAntigravityStatus,
  checkRuntimeHealth,
  clearGitHubSessionInRuntime,
  connectAntigravity,
  disconnectAntigravity,
  fetchRuntimeStatus,
  fetchRuntimeTools,
  resolveAgentConfirmation,
  stopAgentRun,
  streamAgentChat,
  syncGitHubSessionToRuntime,
  validateLoopbackRuntimeUrl,
} from '@/lib/runtime-client';
import type {
  AgentConversation,
  AgentExecutionState,
  AgentStreamEvent,
  AntigravityStatus,
  ChatMessage,
  ConfirmationRequest,
  GitHubScopeAudit,
  RuntimeConnectionState,
  RuntimePreferences,
  RuntimeStatusPayload,
  ToolExecutionLog,
  ToolMetadata,
  WorkflowStepEvent,
} from '@/lib/agent-types';

const DEFAULT_ANTIGRAVITY_STATUS: AntigravityStatus = {
  state: 'disconnected',
  cliInstalled: false,
  cliVersion: null,
  cliPath: null,
  authenticated: false,
  agentAvailable: false,
  protocol: 'acp-jsonrpc-stdio',
  authUrl: null,
  lastCheckedAt: '',
  message: 'Local Runtime belum terhubung. Jalankan Local Runtime terlebih dahulu untuk memeriksa Antigravity CLI.',
  installGuides: {
    macosLinux: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    windowsPowershell: 'irm https://antigravity.google/cli/install.ps1 | iex',
    windowsCmd:
      'curl -fsSL https://antigravity.google/cli/install.cmd -o install.cmd && install.cmd && del install.cmd',
  },
};

export interface AgentContextType {
  prefs: RuntimePreferences;
  updatePrefs: (next: Partial<RuntimePreferences>) => void;
  pairingToken: string;
  setPairingToken: (token: string) => void;
  runtimeState: RuntimeConnectionState;
  runtimeError: string | null;
  runtimeStatus: RuntimeStatusPayload | null;
  antigravity: AntigravityStatus;
  githubAudit: GitHubScopeAudit | null;
  tools: ToolMetadata[];
  agentState: AgentExecutionState;
  agentStatusMessage: string;
  conversations: AgentConversation[];
  activeConversation: AgentConversation;
  activeConversationId: string;
  pendingConfirmation: ConfirmationRequest | null;
  isConnectingRuntime: boolean;
  isCheckingAntigravity: boolean;
  connectRuntime: (customUrl?: string, customToken?: string) => Promise<boolean>;
  disconnectRuntime: () => void;
  refreshAntigravity: () => Promise<void>;
  handleConnectAntigravity: () => Promise<void>;
  handleDisconnectAntigravity: () => Promise<void>;
  refreshGitHubAudit: () => Promise<void>;
  createNewChat: () => void;
  selectConversation: (id: string) => void;
  deleteConversation: (id: string) => void;
  sendMessage: (prompt: string) => Promise<void>;
  stopGeneration: () => Promise<void>;
  respondToConfirmation: (approved: boolean) => Promise<void>;
}

const AgentContext = createContext<AgentContextType | undefined>(undefined);

export function AgentProvider({ children }: { children: React.ReactNode }) {
  const { config, user } = useGithub();
  const userLogin = typeof user?.login === 'string' ? user.login : '';

  const [prefs, setPrefs] = useState<RuntimePreferences>(DEFAULT_RUNTIME_PREFS);
  // Pairing token stays strictly in React memory (never localStorage or URL)
  const [pairingToken, setPairingToken] = useState<string>('');
  const [runtimeState, setRuntimeState] = useState<RuntimeConnectionState>('offline');
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatusPayload | null>(null);
  const [antigravity, setAntigravity] = useState<AntigravityStatus>(DEFAULT_ANTIGRAVITY_STATUS);
  const [githubAudit, setGithubAudit] = useState<GitHubScopeAudit | null>(null);
  const [tools, setTools] = useState<ToolMetadata[]>([]);

  const [agentState, setAgentState] = useState<AgentExecutionState>('idle');
  const [agentStatusMessage, setAgentStatusMessage] = useState<string>('');
  const [pendingConfirmation, setPendingConfirmation] = useState<ConfirmationRequest | null>(null);
  const [isConnectingRuntime, setIsConnectingRuntime] = useState(false);
  const [isCheckingAntigravity, setIsCheckingAntigravity] = useState(false);

  const [conversations, setConversations] = useState<AgentConversation[]>(() => [
    createEmptyConversation('conv_initial'),
  ]);
  const [activeConversationId, setActiveConversationId] = useState<string>('conv_initial');

  const abortRef = useRef<AbortController | null>(null);
  const loadedConversationsRef = useRef(false);

  // Load preferences and IndexedDB chat history on mount
  useEffect(() => {
    let active = true;
    void loadConversationsFromIDB().then((saved) => {
      if (!active) return;
      loadedConversationsRef.current = true;
      setPrefs(loadRuntimePreferences());
      if (saved.length > 0) {
        setConversations(saved);
        setActiveConversationId(saved[0].id);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Persist conversations to IndexedDB whenever they change after initial load
  useEffect(() => {
    if (!loadedConversationsRef.current) return;
    void saveConversationsToIDB(conversations);
  }, [conversations]);

  // Audit GitHub PAT scopes directly in browser whenever PAT changes
  const refreshGitHubAudit = useCallback(async () => {
    if (!config.token) {
      setGithubAudit(null);
      if (runtimeState === 'online' && pairingToken) {
        void clearGitHubSessionInRuntime(prefs.runtimeUrl, pairingToken).catch(() => {});
      }
      return;
    }

    const browserAudit = await auditGitHubTokenInBrowser(config.token);
    setGithubAudit(browserAudit);

    if (runtimeState === 'online' && pairingToken && prefs.autoSyncGitHubToken && browserAudit.connected) {
      try {
        const synced = await syncGitHubSessionToRuntime(prefs.runtimeUrl, pairingToken, {
          token: config.token,
          username: config.username || userLogin || browserAudit.username || '',
          repo: config.repo,
          branch: config.branch || 'main',
        });
        setGithubAudit(synced);
      } catch {
        // Keep browser audit if loopback sync momentarily fails
      }
    }
  }, [config.token, config.username, config.repo, config.branch, userLogin, runtimeState, pairingToken, prefs.runtimeUrl, prefs.autoSyncGitHubToken]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void refreshGitHubAudit();
    }, 0);
    return () => clearTimeout(timer);
  }, [refreshGitHubAudit]);

  const updatePrefs = useCallback((next: Partial<RuntimePreferences>) => {
    setPrefs((prev) => {
      const merged = { ...prev, ...next };
      saveRuntimePreferences(merged);
      return merged;
    });
  }, []);

  const connectRuntime = useCallback(
    async (customUrl?: string, customToken?: string): Promise<boolean> => {
      const targetUrl = (customUrl ?? prefs.runtimeUrl).trim();
      const targetToken = (customToken ?? pairingToken).trim();

      setIsConnectingRuntime(true);
      setRuntimeError(null);

      try {
        const safeUrl = validateLoopbackRuntimeUrl(targetUrl);
        setRuntimeState('connecting');

        const health = await checkRuntimeHealth(safeUrl);
        if (!health.online) {
          setRuntimeState('offline');
          setRuntimeStatus(null);
          setAntigravity(DEFAULT_ANTIGRAVITY_STATUS);
          setRuntimeError(
            'Local Runtime tidak terdeteksi di ' +
              safeUrl +
              '. Jalankan `npm run runtime` di perangkat lokal Anda.'
          );
          return false;
        }

        if (!targetToken) {
          setRuntimeState('auth_required');
          setRuntimeError('Local Runtime terdeteksi online. Masukkan Pairing Token dari terminal lokal Anda.');
          return false;
        }

        const res = await fetchRuntimeStatus(safeUrl, targetToken);
        if (res.authError || !res.status) {
          setRuntimeState('auth_required');
          setRuntimeError(res.error || 'Pairing token tidak cocok.');
          return false;
        }

        if (customUrl) updatePrefs({ runtimeUrl: safeUrl });
        if (customToken) setPairingToken(targetToken);

        setRuntimeState('online');
        setRuntimeStatus(res.status);
        setAntigravity(res.status.antigravity);

        const loadedTools = await fetchRuntimeTools(safeUrl, targetToken);
        setTools(loadedTools);

        // Sync local GitHub PAT to Local Runtime memory if available
        if (config.token && prefs.autoSyncGitHubToken) {
          const synced = await syncGitHubSessionToRuntime(safeUrl, targetToken, {
            token: config.token,
            username: config.username || userLogin || '',
            repo: config.repo,
            branch: config.branch || 'main',
          });
          setGithubAudit(synced);
        }

        toast.success('Local Runtime terhubung di ' + safeUrl);
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal terhubung ke Local Runtime.';
        setRuntimeState('offline');
        setRuntimeError(msg);
        toast.error(msg);
        return false;
      } finally {
        setIsConnectingRuntime(false);
      }
    },
    [prefs.runtimeUrl, prefs.autoSyncGitHubToken, pairingToken, config.token, config.username, config.repo, config.branch, userLogin, updatePrefs]
  );

  const disconnectRuntime = useCallback(() => {
    if (pairingToken && runtimeState === 'online') {
      void clearGitHubSessionInRuntime(prefs.runtimeUrl, pairingToken).catch(() => {});
    }
    setRuntimeState('offline');
    setRuntimeStatus(null);
    setAntigravity(DEFAULT_ANTIGRAVITY_STATUS);
    setPairingToken('');
    setTools([]);
    setPendingConfirmation(null);
    toast.info('Koneksi Local Runtime diputus.');
  }, [pairingToken, runtimeState, prefs.runtimeUrl]);

  const refreshAntigravity = useCallback(async () => {
    if (runtimeState !== 'online' || !pairingToken) {
      toast.error('Hubungkan Local Runtime terlebih dahulu.');
      return;
    }
    setIsCheckingAntigravity(true);
    try {
      const next = await checkAntigravityStatus(prefs.runtimeUrl, pairingToken);
      setAntigravity(next);
      if (next.authenticated) {
        toast.success('Antigravity CLI terverifikasi dan siap digunakan.');
      } else {
        toast.info(next.message);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal memeriksa status Antigravity.');
    } finally {
      setIsCheckingAntigravity(false);
    }
  }, [runtimeState, pairingToken, prefs.runtimeUrl]);

  const handleConnectAntigravity = useCallback(async () => {
    if (runtimeState !== 'online' || !pairingToken) {
      toast.error('Jalankan dan hubungkan Local Runtime terlebih dahulu.');
      return;
    }
    setIsCheckingAntigravity(true);
    try {
      const next = await connectAntigravity(prefs.runtimeUrl, pairingToken);
      setAntigravity(next);
      if (next.authenticated) {
        toast.success('Akun Antigravity berhasil terhubung.');
      } else if (!next.cliInstalled) {
        toast.error('Antigravity CLI (agy) belum terpasang. Ikuti panduan instalasi.');
      } else {
        toast.info(next.message);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal memulai autentikasi Antigravity.');
    } finally {
      setIsCheckingAntigravity(false);
    }
  }, [runtimeState, pairingToken, prefs.runtimeUrl]);

  const handleDisconnectAntigravity = useCallback(async () => {
    if (runtimeState !== 'online' || !pairingToken) return;
    setIsCheckingAntigravity(true);
    try {
      const next = await disconnectAntigravity(prefs.runtimeUrl, pairingToken);
      setAntigravity(next);
      toast.info('Koneksi Antigravity diputuskan.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal memutuskan Antigravity.');
    } finally {
      setIsCheckingAntigravity(false);
    }
  }, [runtimeState, pairingToken, prefs.runtimeUrl]);

  const activeConversation =
    conversations.find((c) => c.id === activeConversationId) ?? conversations[0];

  const createNewChat = useCallback(() => {
    const fresh = createEmptyConversation();
    setConversations((prev) => [fresh, ...prev]);
    setActiveConversationId(fresh.id);
    setAgentState('idle');
    setAgentStatusMessage('');
  }, []);

  const selectConversation = useCallback((id: string) => {
    setActiveConversationId(id);
  }, []);

  const deleteConversation = useCallback(
    (id: string) => {
      setConversations((prev) => {
        const remaining = prev.filter((c) => c.id !== id);
        if (remaining.length === 0) {
          const fresh = createEmptyConversation();
          setActiveConversationId(fresh.id);
          return [fresh];
        }
        if (id === activeConversationId) {
          setActiveConversationId(remaining[0].id);
        }
        return remaining;
      });
    },
    [activeConversationId]
  );

  const updateAssistantMessage = useCallback(
    (convId: string, msgId: string, updater: (msg: ChatMessage) => ChatMessage) => {
      setConversations((prev) =>
        prev.map((conv) => {
          if (conv.id !== convId) return conv;
          return {
            ...conv,
            updatedAt: new Date().toISOString(),
            messages: conv.messages.map((m) => (m.id === msgId ? updater(m) : m)),
          };
        })
      );
    },
    []
  );

  const sendMessage = useCallback(
    async (rawPrompt: string) => {
      const prompt = redactClientSecrets(rawPrompt).trim();
      if (!prompt) return;

      if (agentState === 'thinking' || agentState === 'executing' || agentState === 'awaiting_confirmation') {
        toast.info('Agent sedang bekerja. Hentikan proses aktif sebelum mengirim instruksi baru.');
        return;
      }

      const convId = activeConversation.id;
      const userMsg: ChatMessage = {
        id: `msg_u_${Date.now()}`,
        role: 'user',
        content: prompt,
        createdAt: new Date().toISOString(),
        status: 'completed',
      };

      const assistantMsgId = `msg_a_${Date.now() + 1}`;
      const placeholderAssistant: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        createdAt: new Date().toISOString(),
        status: 'streaming',
        toolLogs: [],
        workflowSteps: [],
      };

      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== convId) return c;
          const withUser = appendMessageToConversation(c, userMsg);
          return appendMessageToConversation(withUser, placeholderAssistant);
        })
      );

      // Honest check: do not simulate or fake Antigravity/Runtime execution if offline or unauthenticated
      if (runtimeState !== 'online' || !pairingToken) {
        const offlineNote =
          'Local Runtime belum terhubung. Jalankan `npm run runtime` pada perangkat lokal Anda lalu hubungkan di tab **Pengaturan → AI Agent & Antigravity** untuk mengeksekusi instruksi ini secara langsung ke GitHub API.';
        setAgentState('failed');
        setAgentStatusMessage('Local Runtime Offline');
        updateAssistantMessage(convId, assistantMsgId, (m) => ({
          ...m,
          content: offlineNote,
          status: 'failed',
          error: 'Local Runtime Offline',
        }));
        return;
      }

      if (!antigravity.cliInstalled || !antigravity.authenticated) {
        const agyNote = !antigravity.cliInstalled
          ? 'Antigravity CLI (`agy`) belum terpasang di perangkat lokal Anda. Buka **Pengaturan → AI Agent & Antigravity** untuk melihat perintah instalasi resmi.'
          : 'Akun Antigravity Anda belum terautentikasi. Buka **Pengaturan → AI Agent & Antigravity** dan klik **Connect Antigravity** untuk login dengan akun Google Anda.';
        setAgentState('failed');
        setAgentStatusMessage('Antigravity Disconnected');
        updateAssistantMessage(convId, assistantMsgId, (m) => ({
          ...m,
          content: agyNote,
          status: 'failed',
          error: 'Antigravity Disconnected',
        }));
        return;
      }

      setAgentState('thinking');
      setAgentStatusMessage('Menghubungkan ke Antigravity Agent...');
      const controller = new AbortController();
      abortRef.current = controller;

      const priorHistory = activeConversation.messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .slice(-8)
        .map((m) => ({ role: m.role, content: m.content }));

      try {
        await streamAgentChat({
          runtimeUrl: prefs.runtimeUrl,
          pairingToken,
          message: prompt,
          history: priorHistory,
          context: {
            owner: config.username || userLogin || '',
            repo: config.repo || '',
            branch: config.branch || 'main',
          },
          signal: controller.signal,
          onEvent: (event: AgentStreamEvent) => {
            switch (event.type) {
              case 'status':
                setAgentState(event.state);
                if (event.message) setAgentStatusMessage(event.message);
                break;
              case 'text_delta':
                updateAssistantMessage(convId, assistantMsgId, (m) => ({
                  ...m,
                  content: m.content + event.delta,
                }));
                break;
              case 'workflow_step':
                updateAssistantMessage(convId, assistantMsgId, (m) => ({
                  ...m,
                  workflowSteps: [...(m.workflowSteps ?? []), event.step],
                }));
                break;
              case 'tool_start':
                updateAssistantMessage(convId, assistantMsgId, (m) => ({
                  ...m,
                  toolLogs: [
                    ...(m.toolLogs ?? []).filter((t) => t.id !== event.log.id),
                    event.log,
                  ],
                }));
                break;
              case 'tool_result':
                updateAssistantMessage(convId, assistantMsgId, (m) => ({
                  ...m,
                  toolLogs: (m.toolLogs ?? []).map((t) =>
                    t.id === event.log.id ? event.log : t
                  ),
                }));
                break;
              case 'confirmation_required':
                setPendingConfirmation(event.confirmation);
                setAgentState('awaiting_confirmation');
                setAgentStatusMessage(`Konfirmasi diperlukan: ${event.confirmation.actionName}`);
                break;
              case 'confirmation_resolved':
                setPendingConfirmation((curr) =>
                  curr && curr.id === event.confirmationId ? null : curr
                );
                break;
              case 'error':
                setAgentState('failed');
                setAgentStatusMessage(event.message);
                updateAssistantMessage(convId, assistantMsgId, (m) => ({
                  ...m,
                  status: 'failed',
                  error: event.message,
                  content: m.content || event.message,
                }));
                toast.error(event.message);
                break;
              case 'run_completed':
                setPendingConfirmation(null);
                setAgentState(event.stopReason === 'error' ? 'failed' : event.stopReason === 'cancelled' ? 'stopped' : 'completed');
                updateAssistantMessage(convId, assistantMsgId, (m) => ({
                  ...m,
                  status:
                    event.stopReason === 'error'
                      ? 'failed'
                      : event.stopReason === 'cancelled'
                        ? 'stopped'
                        : 'completed',
                }));
                break;
            }
          },
        });
      } catch (err) {
        if (controller.signal.aborted) {
          setAgentState('stopped');
          setAgentStatusMessage('Dihentikan oleh pengguna.');
          updateAssistantMessage(convId, assistantMsgId, (m) => ({
            ...m,
            status: 'stopped',
            content: m.content || 'Eksekusi agent dihentikan oleh pengguna.',
          }));
        } else {
          const msg = err instanceof Error ? err.message : 'Gagal menjalankan agent.';
          setAgentState('failed');
          setAgentStatusMessage(msg);
          updateAssistantMessage(convId, assistantMsgId, (m) => ({
            ...m,
            status: 'failed',
            error: msg,
            content: m.content || msg,
          }));
          toast.error(msg);
        }
      } finally {
        abortRef.current = null;
      }
    },
    [
      agentState,
      activeConversation,
      runtimeState,
      pairingToken,
      antigravity.cliInstalled,
      antigravity.authenticated,
      prefs.runtimeUrl,
      config.username,
      config.repo,
      config.branch,
      userLogin,
      updateAssistantMessage,
    ]
  );

  const stopGeneration = useCallback(async () => {
    abortRef.current?.abort();
    setPendingConfirmation(null);
    if (runtimeState === 'online' && pairingToken) {
      await stopAgentRun(prefs.runtimeUrl, pairingToken).catch(() => {});
    }
    setAgentState('stopped');
    setAgentStatusMessage('Eksekusi dihentikan.');
    toast.info('Agent dihentikan.');
  }, [runtimeState, pairingToken, prefs.runtimeUrl]);

  const respondToConfirmation = useCallback(
    async (approved: boolean) => {
      if (!pendingConfirmation || !pairingToken) return;
      const id = pendingConfirmation.id;
      try {
        await resolveAgentConfirmation(prefs.runtimeUrl, pairingToken, id, approved);
        setPendingConfirmation(null);
        if (approved) {
          toast.info('Tindakan dikonfirmasi. Melanjutkan eksekusi...');
        } else {
          toast.info('Tindakan destruktif dibatalkan.');
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Gagal memproses konfirmasi.');
      }
    },
    [pendingConfirmation, pairingToken, prefs.runtimeUrl]
  );

  return (
    <AgentContext.Provider
      value={{
        prefs,
        updatePrefs,
        pairingToken,
        setPairingToken,
        runtimeState,
        runtimeError,
        runtimeStatus,
        antigravity,
        githubAudit,
        tools,
        agentState,
        agentStatusMessage,
        conversations,
        activeConversation,
        activeConversationId,
        pendingConfirmation,
        isConnectingRuntime,
        isCheckingAntigravity,
        connectRuntime,
        disconnectRuntime,
        refreshAntigravity,
        handleConnectAntigravity,
        handleDisconnectAntigravity,
        refreshGitHubAudit,
        createNewChat,
        selectConversation,
        deleteConversation,
        sendMessage,
        stopGeneration,
        respondToConfirmation,
      }}
    >
      {children}
    </AgentContext.Provider>
  );
}

export function useAgent() {
  const ctx = useContext(AgentContext);
  if (!ctx) throw new Error('useAgent must be used within AgentProvider');
  return ctx;
}
