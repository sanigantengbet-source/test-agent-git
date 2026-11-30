'use client';

import { useState, useRef, useEffect } from 'react';
import Markdown from 'react-markdown';
import {
  Bot,
  Send,
  Square,
  Plus,
  Trash2,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
  Wrench,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Terminal,
  ShieldCheck,
} from 'lucide-react';
import { useAgent } from '@/lib/agent-context';
import { useGithub } from '@/lib/github-context';
import { useIsMobile } from '@/hooks/use-mobile';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ConfirmationDialog } from '@/components/agent/confirmation-dialog';
import type { ChatMessage } from '@/lib/agent-types';

const EXAMPLE_PROMPTS = [
  'Tampilkan semua repository saya.',
  'Buat repository baru bernama my-portfolio dengan deskripsi personal portfolio.',
  'Periksa struktur project saya dan buatkan README.md.',
  'Buat branch development dari main.',
  'Periksa commit terakhir di repository aktif.',
  'Periksa workflow GitHub Actions pada repository aktif.',
];

function MessageExecutionDetails({ message }: { message: ChatMessage }) {
  const [expanded, setExpanded] = useState(true);
  const toolLogs = message.toolLogs ?? [];
  const workflowSteps = message.workflowSteps ?? [];

  if (toolLogs.length === 0 && workflowSteps.length === 0) return null;

  return (
    <div className="mt-3 rounded-lg border border-border bg-muted/30 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
        aria-expanded={expanded}
      >
        <span className="flex items-center gap-2">
          <Wrench className="h-3.5 w-3.5" />
          <span>
            Log Eksekusi ({toolLogs.length} tool · {workflowSteps.length} langkah)
          </span>
        </span>
        {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
      </button>

      {expanded && (
        <div className="border-t border-border px-3 py-2.5 space-y-2.5 text-xs">
          {toolLogs.length > 0 && (
            <div className="space-y-1.5">
              {toolLogs.map((log) => (
                <div
                  key={log.id}
                  className="rounded-md border border-border bg-background px-2.5 py-2 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-medium text-foreground flex items-center gap-1.5">
                      {log.status === 'running' && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                      )}
                      {log.status === 'completed' && (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      )}
                      {(log.status === 'failed' || log.status === 'cancelled') && (
                        <XCircle className="h-3.5 w-3.5 text-destructive" />
                      )}
                      {log.status === 'awaiting_confirmation' && (
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                      )}
                      {log.toolName}
                    </span>
                    <span className="font-mono tabular-nums text-muted-foreground">
                      {log.durationMs !== undefined ? `${log.durationMs}ms` : log.status}
                    </span>
                  </div>
                  {Object.keys(log.argsSummary).length > 0 && (
                    <p className="font-mono text-[11px] text-muted-foreground break-all">
                      Args: {JSON.stringify(log.argsSummary)}
                    </p>
                  )}
                  {log.error && <p className="text-destructive">{log.error}</p>}
                </div>
              ))}
            </div>
          )}

          {workflowSteps.length > 0 && (
            <ol className="space-y-1 text-[11px] text-muted-foreground">
              {workflowSteps.map((step) => (
                <li key={step.id} className="flex items-center justify-between gap-2">
                  <span className="truncate">
                    {step.status === 'completed' ? '✓' : step.status === 'failed' ? '✕' : '•'}{' '}
                    {step.label}
                  </span>
                  <span className="font-mono tabular-nums shrink-0">
                    {new Date(step.timestamp).toLocaleTimeString()}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}

export function AgentWorkspace({ onOpenSetup }: { onOpenSetup: () => void }) {
  const { config, user } = useGithub();
  const {
    runtimeState,
    antigravity,
    githubAudit,
    agentState,
    agentStatusMessage,
    conversations,
    activeConversation,
    activeConversationId,
    pendingConfirmation,
    createNewChat,
    selectConversation,
    deleteConversation,
    sendMessage,
    stopGeneration,
    respondToConfirmation,
  } = useAgent();

  const isMobile = useIsMobile();
  const [input, setInput] = useState('');
  const [sidebarOverride, setSidebarOverride] = useState<boolean | null>(null);
  const sidebarOpen = sidebarOverride ?? !isMobile;
  const setSidebarOpen = (next: boolean) => setSidebarOverride(next);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const isRunning =
    agentState === 'thinking' ||
    agentState === 'executing' ||
    agentState === 'awaiting_confirmation';

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeConversation.messages.length, agentState]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isRunning) return;
    setInput('');
    await sendMessage(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const agentStatusLabel = (() => {
    switch (agentState) {
      case 'thinking':
        return 'Agent Thinking';
      case 'executing':
        return 'Agent Executing';
      case 'awaiting_confirmation':
        return 'Menunggu Konfirmasi';
      case 'completed':
        return 'Task Completed';
      case 'failed':
        return 'Task Failed';
      case 'stopped':
        return 'Dihentikan';
      default:
        return 'Siap';
    }
  })();

  const isReady = runtimeState === 'online' && antigravity.authenticated;

  return (
    <div className="max-w-6xl mx-auto mt-4">
      <div className="rounded-xl border border-border bg-card overflow-hidden flex flex-col lg:flex-row min-h-[640px] lg:h-[calc(100vh-220px)]">
        {/* Chat Sidebar */}
        {sidebarOpen && (
          <aside className="w-full lg:w-72 border-b lg:border-b-0 lg:border-r border-border bg-muted/20 flex flex-col shrink-0">
            <div className="p-3 border-b border-border flex items-center justify-between gap-2">
              <Button
                type="button"
                onClick={createNewChat}
                size="sm"
                className="flex-1 gap-2 whitespace-nowrap"
              >
                <Plus className="h-4 w-4" />
                Chat Baru
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setSidebarOpen(false)}
                aria-label="Tutup sidebar riwayat chat"
                className="shrink-0"
              >
                <PanelLeftClose className="h-4 w-4" />
              </Button>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1 max-h-48 lg:max-h-none">
              <p className="px-2 py-1 text-xs font-medium text-muted-foreground">
                Riwayat Percakapan (IndexedDB)
              </p>
              {conversations.map((conv) => {
                const isActive = conv.id === activeConversationId;
                return (
                  <div
                    key={conv.id}
                    className={`group flex items-center gap-1 rounded-md px-2 py-1.5 text-sm transition-colors ${
                      isActive
                        ? 'bg-accent text-accent-foreground font-medium'
                        : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => selectConversation(conv.id)}
                      className="flex-1 flex items-center gap-2 text-left min-w-0 py-0.5"
                    >
                      <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{conv.title}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteConversation(conv.id)}
                      aria-label={`Hapus percakapan ${conv.title}`}
                      className="opacity-70 lg:opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-destructive/10 hover:text-destructive transition-opacity shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Live Honest Connection Telemetry */}
            <div className="p-3 border-t border-border space-y-2 text-xs bg-background/60">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Runtime</span>
                <span
                  className={
                    runtimeState === 'online'
                      ? 'font-medium text-emerald-600 dark:text-emerald-400'
                      : 'text-muted-foreground'
                  }
                >
                  {runtimeState === 'online' ? 'Local Runtime Online' : 'Local Runtime Offline'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Antigravity</span>
                <span
                  className={
                    antigravity.authenticated
                      ? 'font-medium text-emerald-600 dark:text-emerald-400'
                      : 'text-muted-foreground'
                  }
                >
                  {antigravity.authenticated ? 'Antigravity Connected' : 'Antigravity Disconnected'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">GitHub</span>
                <span
                  className={
                    githubAudit?.connected
                      ? 'font-medium text-emerald-600 dark:text-emerald-400'
                      : config.token
                        ? 'text-destructive font-medium'
                        : 'text-muted-foreground'
                  }
                >
                  {githubAudit?.connected
                    ? 'GitHub Connected'
                    : config.token
                      ? 'GitHub Auth Error'
                      : 'Belum Terhubung'}
                </span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onOpenSetup}
                className="w-full mt-1 gap-1.5 text-xs whitespace-nowrap"
              >
                <Settings2 className="h-3.5 w-3.5" />
                Pengaturan &amp; Koneksi Agent
              </Button>
            </div>
          </aside>
        )}

        {/* Main Chat Area */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Chat Header */}
          <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-3 bg-background/60">
            <div className="flex items-center gap-2 min-w-0">
              {!sidebarOpen && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setSidebarOpen(true)}
                  aria-label="Buka sidebar riwayat chat"
                  className="shrink-0"
                >
                  <PanelLeftOpen className="h-4 w-4" />
                </Button>
              )}
              <div className="min-w-0">
                <h2 className="text-sm font-semibold truncate">{activeConversation.title}</h2>
                <p className="text-xs text-muted-foreground truncate font-mono">
                  {config.repo
                    ? `${config.username || user?.login || 'user'}/${config.repo} · ${config.branch || 'main'}`
                    : 'Belum ada repository default dipilih'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 shrink-0 text-xs">
              <span className="hidden sm:inline-flex items-center gap-1.5 text-muted-foreground">
                {isRunning && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{agentStatusLabel}</span>
              </span>
              {isRunning && (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => void stopGeneration()}
                  className="gap-1.5 whitespace-nowrap"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  Stop Agent
                </Button>
              )}
            </div>
          </div>

          {/* Honest Setup Banner when Local Runtime or Antigravity is not ready */}
          {!isReady && (
            <div className="px-4 py-3 border-b border-border bg-muted/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div className="flex items-start gap-2.5">
                <Terminal className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <p className="font-medium text-foreground">
                    {runtimeState !== 'online' ? (
                      'Local Runtime Offline — Jalankan runtime lokal untuk mengaktifkan eksekusi AI Agent'
                    ) : !antigravity.cliInstalled ? (
                      <>
                        Antigravity CLI (<code className="font-mono">agy</code>) belum terpasang di perangkat Anda
                      </>
                    ) : (
                      'Antigravity Disconnected — Hubungkan akun Google Anda melalui Antigravity CLI'
                    )}
                  </p>
                  <p className="text-muted-foreground">
                    {runtimeState !== 'online' ? (
                      <>
                        Buka terminal project lalu jalankan <code className="font-mono">npm run runtime</code>, kemudian masukkan Pairing Token di Pengaturan AI Agent.
                      </>
                    ) : (
                      antigravity.message
                    )}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={onOpenSetup}
                className="whitespace-nowrap shrink-0"
              >
                Panduan Setup
              </Button>
            </div>
          )}

          {/* Messages Viewport */}
          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
            {activeConversation.messages.length === 0 ? (
              <div className="max-w-2xl mx-auto py-3 space-y-4">
                <div className="space-y-1.5 text-center">
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-muted/50 mx-auto">
                    <Bot className="h-5 w-5 text-foreground" />
                  </div>
                  <h3 className="text-lg font-bold tracking-tight">
                    AI GitHub Management Workspace
                  </h3>
                  <p className="text-xs sm:text-sm text-muted-foreground max-w-lg mx-auto">
                    Kelola repository, file, branch, commit, pull request, release, dan GitHub Actions melalui percakapan natural language menggunakan akun Antigravity lokal Anda.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {EXAMPLE_PROMPTS.map((example) => (
                    <button
                      key={example}
                      type="button"
                      onClick={() => setInput(example)}
                      className="text-left rounded-lg border border-border bg-background hover:bg-muted/50 px-3.5 py-3 text-xs text-foreground transition-colors"
                    >
                      {example}
                    </button>
                  ))}
                </div>

                <div className="rounded-lg border border-border bg-muted/20 p-3.5 text-xs text-muted-foreground flex items-start gap-2.5">
                  <ShieldCheck className="h-4 w-4 text-foreground shrink-0 mt-0.5" />
                  <p>
                    <strong className="text-foreground">Keamanan Lokal Aktif:</strong> GitHub Personal Access Token Anda tidak pernah dikirim ke Vercel maupun model AI. Operasi destruktif (hapus repo, hapus branch, hapus file, merge PR) selalu membutuhkan konfirmasi eksplisit Anda.
                  </p>
                </div>
              </div>
            ) : (
              <div className="max-w-3xl mx-auto space-y-5">
                {activeConversation.messages.map((msg) => {
                  const isUser = msg.role === 'user';
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`max-w-[92%] sm:max-w-[85%] rounded-xl px-4 py-3 text-sm ${
                          isUser
                            ? 'bg-primary text-primary-foreground'
                            : 'border border-border bg-background text-foreground w-full'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3 mb-1 text-[11px] opacity-75">
                          <span className="font-medium">
                            {isUser ? 'Anda' : 'Antigravity GitHub Agent'}
                          </span>
                          <span className="font-mono tabular-nums">
                            {new Date(msg.createdAt).toLocaleTimeString()}
                          </span>
                        </div>

                        {isUser ? (
                          <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                        ) : (
                          <>
                            {msg.content ? (
                              <div className="prose prose-sm dark:prose-invert max-w-none break-words">
                                <Markdown>{msg.content}</Markdown>
                              </div>
                            ) : msg.status === 'streaming' ? (
                              <p className="text-muted-foreground flex items-center gap-2 text-xs">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                {agentStatusMessage || 'Agent sedang memproses...'}
                              </p>
                            ) : null}

                            {msg.error && (
                              <div className="mt-2.5 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                                {msg.error}
                              </div>
                            )}

                            <MessageExecutionDetails message={msg} />
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>
            )}
          </div>

          {/* Chat Composer */}
          <form
            onSubmit={handleSubmit}
            className="p-3 sm:p-4 border-t border-border bg-background/80 space-y-2"
          >
            <div className="flex items-end gap-2 max-w-3xl mx-auto">
              <Textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Ketik instruksi GitHub (misal: Buat branch development atau tampilkan commit terakhir)..."
                className="min-h-[48px] max-h-36 resize-none text-sm"
                aria-label="Instruksi untuk AI Agent"
                disabled={isRunning}
              />
              {isRunning ? (
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => void stopGeneration()}
                  className="h-12 px-4 gap-2 whitespace-nowrap shrink-0"
                >
                  <Square className="h-4 w-4 fill-current" />
                  Stop
                </Button>
              ) : (
                <Button
                  type="submit"
                  disabled={!input.trim()}
                  className="h-12 px-4 gap-2 whitespace-nowrap shrink-0"
                  aria-label="Kirim instruksi ke AI Agent"
                >
                  <Send className="h-4 w-4" />
                  Kirim
                </Button>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground text-center">
              Riwayat chat tersimpan lokal di browser (IndexedDB). Enter untuk kirim · Shift+Enter untuk baris baru.
            </p>
          </form>
        </div>
      </div>

      <ConfirmationDialog
        request={pendingConfirmation}
        onConfirm={() => void respondToConfirmation(true)}
        onCancel={() => void respondToConfirmation(false)}
      />
    </div>
  );
}
