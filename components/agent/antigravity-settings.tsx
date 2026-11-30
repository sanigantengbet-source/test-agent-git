'use client';

import { useState } from 'react';
import {
  CheckCircle2,
  XCircle,
  Terminal,
  ShieldCheck,
  RefreshCw,
  Plug,
  Unplug,
  Copy,
  Check,
  ExternalLink,
  AlertTriangle,
  Eye,
  EyeOff,
  Wrench,
  ChevronDown,
  ChevronUp,
  Cpu,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAgent } from '@/lib/agent-context';
import { useGithub } from '@/lib/github-context';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

const TOOL_CATEGORY_LABELS: Record<string, string> = {
  repository: 'Repository Management',
  file: 'File Management',
  branch: 'Branch Management',
  commit: 'Commit Management',
  issue: 'Issues Management',
  pull_request: 'Pull Request Management',
  release: 'Release Management',
  actions: 'GitHub Actions',
  tag: 'Tags Management',
  collaborator: 'Collaborator Management',
  workspace: 'Local Workspace & Analyzer',
};

export function AntigravitySettings({ onOpenAgent }: { onOpenAgent?: () => void }) {
  const { config } = useGithub();
  const {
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
    isConnectingRuntime,
    isCheckingAntigravity,
    connectRuntime,
    disconnectRuntime,
    refreshAntigravity,
    handleConnectAntigravity,
    handleDisconnectAntigravity,
    refreshGitHubAudit,
  } = useAgent();

  const [urlInput, setUrlInput] = useState(prefs.runtimeUrl);
  const [tokenInput, setTokenInput] = useState(pairingToken);
  const [showPairingToken, setShowPairingToken] = useState(false);
  const [osTab, setOsTab] = useState<'macosLinux' | 'windowsPowershell' | 'windowsCmd'>('macosLinux');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showToolsCatalog, setShowToolsCatalog] = useState(false);

  const copyCommand = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success('Perintah disalin ke clipboard');
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      toast.error('Gagal menyalin perintah');
    }
  };

  const handleConnectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPairingToken(tokenInput);
    await connectRuntime(urlInput, tokenInput);
  };

  const groupedTools = tools.reduce<Record<string, typeof tools>>((acc, tool) => {
    if (!acc[tool.category]) acc[tool.category] = [];
    acc[tool.category].push(tool);
    return acc;
  }, {});

  const installCommand = antigravity.installGuides[osTab];
  const safeAuthUrl =
    antigravity.authUrl && /^https:\/\//i.test(antigravity.authUrl)
      ? antigravity.authUrl
      : null;

  const onboardingSteps = [
    {
      num: '01',
      title: 'Jalankan Local Runtime',
      desc: 'Jalankan npm run runtime di perangkat Anda & pasangkan token',
      done: runtimeState === 'online',
    },
    {
      num: '02',
      title: 'Pasang Antigravity CLI',
      desc: 'Instalasi satu kali perintah resmi agy',
      done: antigravity.cliInstalled,
    },
    {
      num: '03',
      title: 'Login Akun Antigravity',
      desc: 'Autentikasi akun Google Anda sendiri tanpa API Key tambahan',
      done: antigravity.authenticated,
    },
    {
      num: '04',
      title: 'Hubungkan GitHub Classic PAT',
      desc: 'Simpan token lokal di browser & verifikasi scope',
      done: Boolean(githubAudit?.connected),
    },
  ];

  return (
    <div className="space-y-6">
      {/* Guided 4-Step Onboarding Progress */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Panduan Onboarding AI Agent (4 Langkah)</CardTitle>
          <CardDescription>
            Setup hanya dilakukan satu kali. Setelah terhubung, seluruh pengelolaan GitHub dapat dijalankan langsung lewat chat tanpa perlu mengetik perintah terminal harian.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {onboardingSteps.map((step) => (
              <div
                key={step.num}
                className={`rounded-lg border p-3 space-y-1 ${
                  step.done
                    ? 'border-emerald-500/30 bg-emerald-500/5'
                    : 'border-border bg-muted/20'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-mono font-semibold text-muted-foreground">{step.num}</span>
                  {step.done ? (
                    <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Selesai
                    </span>
                  ) : (
                    <span className="text-muted-foreground">Menunggu</span>
                  )}
                </div>
                <p className="text-sm font-semibold text-foreground">{step.title}</p>
                <p className="text-xs text-muted-foreground">{step.desc}</p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Status Overview Strip */}
      <Card>
        <CardHeader className="pb-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <CardTitle className="text-lg">Status Sistem AI Agent</CardTitle>
              <CardDescription>
                Arsitektur Local-First: frontend berjalan di cloud (Vercel), seluruh eksekusi Antigravity CLI dan GitHub Tools berjalan lokal di perangkat Anda.
              </CardDescription>
            </div>
            {onOpenAgent && (
              <Button variant="outline" size="sm" onClick={onOpenAgent} className="whitespace-nowrap shrink-0">
                Buka Workspace AI Agent
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {/* 1. Runtime Status */}
            <div className="rounded-lg border border-border p-3.5 space-y-1">
              <p className="text-xs text-muted-foreground">Runtime Status</p>
              <div className="flex items-center gap-1.5 text-sm font-semibold">
                {runtimeState === 'online' ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span className="text-emerald-700 dark:text-emerald-400">Local Runtime Online</span>
                  </>
                ) : (
                  <>
                    <XCircle className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span>Local Runtime Offline</span>
                  </>
                )}
              </div>
              <p className="text-xs font-mono text-muted-foreground truncate">
                {runtimeStatus ? `${runtimeStatus.host}:${runtimeStatus.port}` : prefs.runtimeUrl}
              </p>
            </div>

            {/* 2. Antigravity Connection Status */}
            <div className="rounded-lg border border-border p-3.5 space-y-1">
              <p className="text-xs text-muted-foreground">Antigravity Connection</p>
              <div className="flex items-center gap-1.5 text-sm font-semibold">
                {antigravity.state === 'connected' ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span className="text-emerald-700 dark:text-emerald-400">Antigravity Connected</span>
                  </>
                ) : (
                  <>
                    <XCircle className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span>Antigravity Disconnected</span>
                  </>
                )}
              </div>
              <p className="text-xs text-muted-foreground">Protokol: ACP (JSON-RPC stdio)</p>
            </div>

            {/* 3. CLI Installation Status */}
            <div className="rounded-lg border border-border p-3.5 space-y-1">
              <p className="text-xs text-muted-foreground">CLI Installation</p>
              <div className="flex items-center gap-1.5 text-sm font-semibold">
                {antigravity.cliInstalled ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>CLI Terpasang</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span>CLI Belum Terpasang</span>
                  </>
                )}
              </div>
              <p className="text-xs font-mono text-muted-foreground truncate">
                {antigravity.cliVersion ?? 'Binary agy belum ditemukan'}
              </p>
            </div>

            {/* 4. Authentication Status */}
            <div className="rounded-lg border border-border p-3.5 space-y-1">
              <p className="text-xs text-muted-foreground">Authentication Status</p>
              <div className="flex items-center gap-1.5 text-sm font-semibold">
                {antigravity.authenticated ? (
                  <>
                    <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>Terautentikasi</span>
                  </>
                ) : antigravity.state === 'authenticating' ? (
                  <>
                    <RefreshCw className="h-4 w-4 text-amber-600 animate-spin shrink-0" />
                    <span>Menunggu Login</span>
                  </>
                ) : (
                  <>
                    <XCircle className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span>Belum Login</span>
                  </>
                )}
              </div>
              <p className="text-xs text-muted-foreground">Login Google resmi CLI</p>
            </div>

            {/* 5. Agent Availability */}
            <div className="rounded-lg border border-border p-3.5 space-y-1">
              <p className="text-xs text-muted-foreground">Agent Availability</p>
              <div className="flex items-center gap-1.5 text-sm font-semibold">
                {runtimeState === 'online' && antigravity.agentAvailable ? (
                  <>
                    <Cpu className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span className="text-emerald-700 dark:text-emerald-400">Siap Digunakan</span>
                  </>
                ) : (
                  <>
                    <Cpu className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span>Belum Tersedia</span>
                  </>
                )}
              </div>
              <p className="text-xs font-mono tabular-nums text-muted-foreground">
                {tools.length > 0 ? `${tools.length} GitHub tools siap` : 'Menunggu runtime'}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Step 1: Local Runtime Connection */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">1. Koneksi Local Runtime (127.0.0.1:3030)</CardTitle>
          <CardDescription>
            Jalankan Local Runtime di komputer Anda agar browser dapat berkomunikasi aman dengan Antigravity CLI dan GitHub Tool Executor secara lokal.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-lg border border-border bg-muted/40 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <p className="text-xs text-muted-foreground">Perintah menjalankan Local Runtime di direktori project:</p>
              <code className="block font-mono text-sm text-foreground break-all">npm run runtime</code>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void copyCommand('runtime', 'npm run runtime')}
              className="whitespace-nowrap shrink-0 gap-1.5"
            >
              {copiedKey === 'runtime' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              Salin Perintah
            </Button>
          </div>

          <form onSubmit={handleConnectSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="runtime-url">Endpoint Local Runtime</Label>
                <Input
                  id="runtime-url"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="http://127.0.0.1:3030"
                />
                <p className="text-xs text-muted-foreground">
                  Dibatasi hanya untuk <code className="font-mono">127.0.0.1</code> atau <code className="font-mono">localhost</code>.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="pairing-token">Local Runtime Pairing Token</Label>
                <div className="flex gap-2">
                  <Input
                    id="pairing-token"
                    type={showPairingToken ? 'text' : 'password'}
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder="Salin Pairing Token dari terminal runtime"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={() => setShowPairingToken((v) => !v)}
                    aria-label={showPairingToken ? 'Sembunyikan Pairing Token' : 'Tampilkan Pairing Token'}
                  >
                    {showPairingToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Disimpan hanya di memori tab browser — tidak ditulis ke cloud atau URL.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg border border-border p-3.5">
              <div className="space-y-0.5 pr-4">
                <Label htmlFor="auto-sync-pat" className="text-sm font-medium">
                  Sinkronisasi Otomatis GitHub PAT ke Local Runtime
                </Label>
                <p className="text-xs text-muted-foreground">
                  Mengirim PAT secara lokal (127.0.0.1) ke memori GitHub Tool Executor saja. Token tidak pernah dikirim ke Vercel atau model AI.
                </p>
              </div>
              <Switch
                id="auto-sync-pat"
                checked={prefs.autoSyncGitHubToken}
                onCheckedChange={(checked) => updatePrefs({ autoSyncGitHubToken: checked })}
              />
            </div>

            {runtimeError && (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
                {runtimeError}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={isConnectingRuntime} className="gap-2 whitespace-nowrap">
                <Plug className="h-4 w-4" />
                {isConnectingRuntime
                  ? 'Menghubungkan...'
                  : runtimeState === 'online'
                    ? 'Reconnect Local Runtime'
                    : 'Hubungkan Local Runtime'}
              </Button>
              {runtimeState === 'online' && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={disconnectRuntime}
                  className="gap-2 whitespace-nowrap"
                >
                  <Unplug className="h-4 w-4" />
                  Putuskan Runtime
                </Button>
              )}
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Step 2: Antigravity CLI Authentication */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">2. Autentikasi Akun Antigravity (Official CLI)</CardTitle>
          <CardDescription>
            Setiap pengguna menggunakan akun Antigravity masing-masing tanpa Gemini API Key tambahan. Proses login dijalankan langsung oleh mekanisme resmi Antigravity CLI (<code className="font-mono">agy acp</code>).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium text-foreground">Hasil Pemeriksaan Resmi</span>
              {antigravity.lastCheckedAt && (
                <span className="text-xs font-mono tabular-nums text-muted-foreground">
                  Terakhir diperiksa: {new Date(antigravity.lastCheckedAt).toLocaleTimeString()}
                </span>
              )}
            </div>
            <p className="text-sm text-muted-foreground">{antigravity.message}</p>
            {antigravity.cliPath && (
              <p className="text-xs font-mono text-muted-foreground">
                Binary: {antigravity.cliPath} {antigravity.cliVersion ? `· ${antigravity.cliVersion}` : ''}
              </p>
            )}
            {safeAuthUrl && (
              <div className="pt-2">
                <Button asChild size="sm" variant="default" className="gap-2">
                  <a href={safeAuthUrl} target="_blank" rel="noreferrer">
                    <ExternalLink className="h-4 w-4" />
                    Buka Halaman Login Google Antigravity
                  </a>
                </Button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              onClick={() => void handleConnectAntigravity()}
              disabled={runtimeState !== 'online' || isCheckingAntigravity}
              className="gap-2 whitespace-nowrap"
            >
              <Terminal className="h-4 w-4" />
              {antigravity.authenticated ? 'Reconnect Antigravity' : 'Connect Antigravity'}
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={() => void refreshAntigravity()}
              disabled={runtimeState !== 'online' || isCheckingAntigravity}
              className="gap-2 whitespace-nowrap"
            >
              <RefreshCw className={`h-4 w-4 ${isCheckingAntigravity ? 'animate-spin' : ''}`} />
              Verifikasi Status
            </Button>

            {antigravity.authenticated && (
              <Button
                type="button"
                variant="outline"
                onClick={() => void handleDisconnectAntigravity()}
                disabled={isCheckingAntigravity}
                className="gap-2 whitespace-nowrap text-destructive hover:text-destructive"
              >
                <Unplug className="h-4 w-4" />
                Disconnect
              </Button>
            )}
          </div>

          {/* Official Antigravity CLI Install Guide */}
          <div className="rounded-lg border border-border p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <p className="text-sm font-medium text-foreground">
                Panduan Instalasi Resmi Antigravity CLI (<code className="font-mono">agy</code>)
              </p>
              <div className="inline-flex items-center gap-1 rounded-md bg-muted p-1">
                <button
                  type="button"
                  onClick={() => setOsTab('macosLinux')}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    osTab === 'macosLinux'
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  macOS / Linux
                </button>
                <button
                  type="button"
                  onClick={() => setOsTab('windowsPowershell')}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    osTab === 'windowsPowershell'
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  PowerShell
                </button>
                <button
                  type="button"
                  onClick={() => setOsTab('windowsCmd')}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    osTab === 'windowsCmd'
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Windows CMD
                </button>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-md bg-muted/50 border border-border px-3 py-2.5">
              <code className="font-mono text-xs text-foreground break-all">{installCommand}</code>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void copyCommand(`install-${osTab}`, installCommand)}
                className="whitespace-nowrap shrink-0 gap-1.5"
              >
                {copiedKey === `install-${osTab}` ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                Salin
              </Button>
            </div>

            <p className="text-xs text-muted-foreground">
              Setelah terpasang, pastikan <code className="font-mono">~/.local/bin</code> berada di PATH Anda, lalu klik <strong>Connect Antigravity</strong> untuk login dengan akun Google Anda sendiri. Kami tidak pernah membaca atau mengekstrak token internal keyring Antigravity.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Step 3: GitHub PAT Scope Audit */}
      <Card>
        <CardHeader>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">3. Pemeriksaan Izin (Scope) GitHub Token</CardTitle>
              <CardDescription>
                Memverifikasi scope Classic Personal Access Token secara langsung ke GitHub API agar AI Agent hanya menjalankan operasi yang diizinkan.
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refreshGitHubAudit()}
              disabled={!config.token}
              className="gap-1.5 whitespace-nowrap shrink-0"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Periksa Scope
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {!config.token ? (
            <p className="text-sm text-muted-foreground">
              GitHub Personal Access Token belum diisi. Konfigurasikan token Anda pada bagian Konfigurasi GitHub di atas terlebih dahulu.
            </p>
          ) : githubAudit?.connected ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" />
                  GitHub Connected
                </span>
                <span className="text-muted-foreground" aria-hidden="true">·</span>
                <span className="font-mono text-foreground">@{githubAudit.username}</span>
                <span className="text-muted-foreground" aria-hidden="true">·</span>
                <span className="text-muted-foreground">
                  Scopes: {githubAudit.scopes.length > 0 ? githubAudit.scopes.join(', ') : 'Tidak terbaca (non-classic)'}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="rounded-md border border-border px-3 py-2 flex items-center justify-between">
                  <span>Repo &amp; File</span>
                  <span className={githubAudit.capabilities.repositories ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-muted-foreground'}>
                    {githubAudit.capabilities.repositories ? 'Aktif' : 'Terbatas'}
                  </span>
                </div>
                <div className="rounded-md border border-border px-3 py-2 flex items-center justify-between">
                  <span>Hapus Repo</span>
                  <span className={githubAudit.capabilities.deleteRepository ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-amber-600 dark:text-amber-400 font-medium'}>
                    {githubAudit.capabilities.deleteRepository ? 'Aktif' : 'Perlu delete_repo'}
                  </span>
                </div>
                <div className="rounded-md border border-border px-3 py-2 flex items-center justify-between">
                  <span>Actions</span>
                  <span className={githubAudit.capabilities.workflows ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-amber-600 dark:text-amber-400 font-medium'}>
                    {githubAudit.capabilities.workflows ? 'Aktif' : 'Perlu workflow'}
                  </span>
                </div>
                <div className="rounded-md border border-border px-3 py-2 flex items-center justify-between">
                  <span>Collaborator</span>
                  <span className={githubAudit.capabilities.collaborators ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-muted-foreground'}>
                    {githubAudit.capabilities.collaborators ? 'Aktif' : 'Terbatas'}
                  </span>
                </div>
              </div>

              {githubAudit.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 space-y-1 text-xs text-amber-700 dark:text-amber-300">
                  {githubAudit.warnings.map((w, i) => (
                    <p key={i}>• {w}</p>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
              <strong>GitHub Authentication Error:</strong> {githubAudit?.error || 'Token gagal diverifikasi.'}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Modular Tool Executor Catalog */}
      <Card>
        <CardHeader className="pb-3">
          <button
            type="button"
            onClick={() => setShowToolsCatalog((v) => !v)}
            className="flex items-center justify-between w-full text-left"
            aria-expanded={showToolsCatalog}
          >
            <div className="space-y-1">
              <CardTitle className="text-base flex items-center gap-2">
                <Wrench className="h-4 w-4 text-muted-foreground" />
                Katalog Modular GitHub Tool Executor
              </CardTitle>
              <CardDescription>
                10 kategori GitHub REST API + Local Workspace Analyzer dengan konfirmasi keamanan untuk aksi destruktif.
              </CardDescription>
            </div>
            {showToolsCatalog ? (
              <ChevronUp className="h-4 w-4 text-muted-foreground shrink-0" />
            ) : (
              <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
            )}
          </button>
        </CardHeader>
        {showToolsCatalog && (
          <CardContent className="pt-0 space-y-4">
            {tools.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Hubungkan Local Runtime untuk memuat daftar lengkap tool aktif langsung dari runtime lokal Anda.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {Object.entries(groupedTools).map(([cat, list]) => (
                  <div key={cat} className="rounded-lg border border-border p-3.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <h4 className="text-sm font-semibold">{TOOL_CATEGORY_LABELS[cat] ?? cat}</h4>
                      <span className="text-xs font-mono tabular-nums text-muted-foreground">
                        {list.length} tools
                      </span>
                    </div>
                    <ul className="space-y-1.5 text-xs">
                      {list.map((tool) => (
                        <li key={tool.name} className="flex items-start justify-between gap-2">
                          <span className="font-mono text-foreground">{tool.name}</span>
                          {tool.destructive && (
                            <span className="text-destructive font-medium shrink-0">Konfirmasi</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        )}
      </Card>
    </div>
  );
}
