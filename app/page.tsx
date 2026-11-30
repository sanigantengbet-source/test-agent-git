"use client"

import { useState } from "react"
import { Uploader } from "@/components/dashboard/uploader"
import { SettingsPanel } from "@/components/dashboard/settings-panel"
import { Explorer } from "@/components/dashboard/explorer"
import { Repositories } from "@/components/dashboard/repositories"
import { UploadHistoryChart } from "@/components/dashboard/upload-history-chart"
import { AgentWorkspace } from "@/components/agent/agent-workspace"
import { ThemeToggle } from "@/components/theme-toggle"
import { Github, FolderGit2, Settings, UploadCloud, BookMarked, BookOpen, Bot } from "lucide-react"
import { motion } from "motion/react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Toaster } from "@/components/ui/sonner"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogDescription } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { StartupPopup } from "@/components/startup-popup"
import { PWAInstallButton } from "@/components/pwa-install-button"
import { OfflineIndicator } from "@/components/offline-indicator"

export default function Home() {
  const [activeTab, setActiveTab] = useState("upload")
  const [settingsSection, setSettingsSection] = useState<"github" | "agent">("github")

  const openAgentSetup = () => {
    setSettingsSection("agent")
    setActiveTab("settings")
  }

  const openAgentWorkspace = () => {
    setActiveTab("agent")
  }

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <StartupPopup />
      <header className="border-b sticky top-0 bg-background/95 backdrop-blur z-10">
        <div className="container mx-auto px-4 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 shrink-0">
            <Github className="h-6 w-6" />
            <span className="font-bold text-lg whitespace-nowrap">githubupps</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            <Dialog>
              <DialogTrigger asChild>
                <Button variant="ghost" size="icon" title="Panduan Penggunaan" aria-label="Panduan Penggunaan">
                  <BookOpen className="h-5 w-5" />
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-xl max-h-[80vh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>Cara Pemakaian githubupps</DialogTitle>
                  <DialogDescription>Panduan lengkap penggunaan aplikasi dan AI Agent lokal step-by-step</DialogDescription>
                </DialogHeader>
                <div className="space-y-4 py-4 text-sm text-muted-foreground">
                  <div className="space-y-2">
                    <h3 className="font-bold text-foreground">1. Konfigurasi Awal (Pengaturan)</h3>
                    <p>Buka tab <strong>Pengaturan</strong>. Masukkan <strong>Personal Access Token</strong> (Classic PAT) dari GitHub Anda. Pastikan token memiliki izin untuk membaca dan menulis repository (scope <code className="font-mono">repo</code>).</p>
                    <div className="bg-muted/50 p-3 rounded-md text-xs mt-2 border border-border text-foreground">
                      <strong>Keamanan API Key Terjamin:</strong> Personal Access Token Anda 100% tersimpan secara lokal di browser (IndexedDB) dan tidak pernah dikirim ke server cloud Vercel atau model AI.
                    </div>
                  </div>
                  <div className="space-y-2">
                    <h3 className="font-bold text-foreground">2. Pilih Repository</h3>
                    <p>Masukkan <strong>Username</strong> GitHub Anda. Sistem akan otomatis memuat daftar repository. Pilih repository yang dituju dan cabang (branch) seperti <code className="font-mono">main</code> atau <code className="font-mono">master</code>.</p>
                  </div>
                  <div className="space-y-2">
                    <h3 className="font-bold text-foreground">3. Tentukan Target Folder</h3>
                    <p>Jika Anda ingin mengunggah file ke folder tertentu dalam repository, isi <strong>Target Folder</strong> (contoh: <code className="font-mono">assets/images</code>). Jika ingin mengunggah ke root, biarkan kosong. Klik <strong>Simpan Konfigurasi</strong>.</p>
                  </div>
                  <div className="space-y-2">
                    <h3 className="font-bold text-foreground">4. Mengunggah File (Unggah)</h3>
                    <p>Buka tab <strong>Unggah</strong>. Anda bisa drag &amp; drop file, memilih folder penuh (Pilih Folder), atau mengekstrak file dari dalam ZIP (Ekstrak &amp; Unggah ZIP). Setelah file masuk antrean, klik <strong>Mulai Unggah</strong>.</p>
                  </div>
                  <div className="space-y-2">
                    <h3 className="font-bold text-foreground">5. Manajemen File &amp; Repository</h3>
                    <p>Gunakan tab <strong>Penjelajah</strong> untuk melihat, mencari, dan menghapus file dari repository. Gunakan tab <strong>Repositori</strong> untuk melihat daftar repositori dan membuat repositori baru langsung dari aplikasi.</p>
                  </div>
                  <div className="space-y-2">
                    <h3 className="font-bold text-foreground">6. AI Agent Berbasis Antigravity CLI (Lokal)</h3>
                    <p>Untuk mengelola GitHub melalui chat natural language, jalankan <code className="font-mono">npm run runtime</code> di perangkat lokal Anda, pasangkan Pairing Token di <strong>Pengaturan → AI Agent &amp; Antigravity</strong>, lalu klik <strong>Connect Antigravity</strong> untuk login dengan akun Google Anda sendiri tanpa memerlukan Gemini API Key tambahan.</p>
                  </div>
                </div>
              </DialogContent>
            </Dialog>
            <ThemeToggle />
          </div>
        </div>
      </header>
      <main className="flex-1 container mx-auto p-4 sm:p-6 lg:p-8">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35 }}
        >
          <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
            <div className="flex justify-center mb-6 overflow-x-auto pb-2">
              <TabsList className="flex w-max min-w-full sm:min-w-0 sm:grid sm:grid-cols-5 h-auto p-1">
                <TabsTrigger value="upload" aria-label="Unggah" className="flex gap-2 py-2.5 px-4 sm:py-2 whitespace-nowrap">
                  <UploadCloud className="h-5 w-5 sm:h-4 sm:w-4 shrink-0" /> <span className="hidden sm:inline">Unggah</span>
                </TabsTrigger>
                <TabsTrigger value="explorer" aria-label="Penjelajah" className="flex gap-2 py-2.5 px-4 sm:py-2 whitespace-nowrap">
                  <FolderGit2 className="h-5 w-5 sm:h-4 sm:w-4 shrink-0" /> <span className="hidden sm:inline">Penjelajah</span>
                </TabsTrigger>
                <TabsTrigger value="repositories" aria-label="Repositori" className="flex gap-2 py-2.5 px-4 sm:py-2 whitespace-nowrap">
                  <BookMarked className="h-5 w-5 sm:h-4 sm:w-4 shrink-0" /> <span className="hidden sm:inline">Repositori</span>
                </TabsTrigger>
                <TabsTrigger value="agent" aria-label="AI Agent" className="flex gap-2 py-2.5 px-4 sm:py-2 whitespace-nowrap">
                  <Bot className="h-5 w-5 sm:h-4 sm:w-4 shrink-0" /> <span className="hidden sm:inline">AI Agent</span>
                </TabsTrigger>
                <TabsTrigger value="settings" aria-label="Pengaturan" className="flex gap-2 py-2.5 px-4 sm:py-2 whitespace-nowrap">
                  <Settings className="h-5 w-5 sm:h-4 sm:w-4 shrink-0" /> <span className="hidden sm:inline">Pengaturan</span>
                </TabsTrigger>
              </TabsList>
            </div>

            <TabsContent value="upload" forceMount className="data-[state=inactive]:hidden fade-in-50 animate-in slide-in-from-bottom-2 duration-300">
              <Uploader />
              <UploadHistoryChart />
            </TabsContent>

            <TabsContent value="explorer" forceMount className="data-[state=inactive]:hidden fade-in-50 animate-in slide-in-from-bottom-2 duration-300">
              <Explorer />
            </TabsContent>

            <TabsContent value="repositories" forceMount className="data-[state=inactive]:hidden fade-in-50 animate-in slide-in-from-bottom-2 duration-300">
              <Repositories />
            </TabsContent>

            <TabsContent value="agent" forceMount className="data-[state=inactive]:hidden fade-in-50 animate-in slide-in-from-bottom-2 duration-300">
              <AgentWorkspace onOpenSetup={openAgentSetup} />
            </TabsContent>

            <TabsContent value="settings" forceMount className="data-[state=inactive]:hidden fade-in-50 animate-in slide-in-from-bottom-2 duration-300">
              <SettingsPanel
                initialSection={settingsSection}
                onOpenAgent={openAgentWorkspace}
              />
            </TabsContent>
          </Tabs>
        </motion.div>
      </main>
      <Toaster />
      <OfflineIndicator />
      <footer className="border-t py-6 text-center text-sm text-muted-foreground bg-muted/20">
        Dibuat oleh <span className="font-bold text-foreground">SANN404 FORUM GROUP</span>
      </footer>
    </div>
  )
}
