import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "@/components/theme-provider";
import { GithubProvider } from "@/lib/github-context";
import { AgentProvider } from "@/lib/agent-context";

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-plus-jakarta",
  weight: ["400", "500", "600", "700"],
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  weight: ["400", "500", "600"],
});

export const viewport: Viewport = {
  themeColor: "#09090b",
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: "githubupps — AI-Powered GitHub Uploader & Workspace",
  description:
    "AI-powered GitHub Uploader and management workspace with local Antigravity CLI agent integration.",
  openGraph: {
    title: "githubupps — AI-Powered GitHub Uploader & Workspace",
    description:
      "AI-powered GitHub Uploader and management workspace with local Antigravity CLI agent integration.",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "githubupps — AI-Powered GitHub Uploader & Workspace",
    description:
      "AI-powered GitHub Uploader and management workspace with local Antigravity CLI agent integration.",
  },
  icons: {
    icon: [
      { url: "/icon-192x192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512x512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "githubupps",
  },
  formatDetection: {
    telephone: false,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="id"
      suppressHydrationWarning
      className={`${plusJakarta.variable} ${jetbrainsMono.variable}`}
    >
      <body className="font-sans antialiased" suppressHydrationWarning>
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
          <GithubProvider>
            <AgentProvider>{children}</AgentProvider>
          </GithubProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
