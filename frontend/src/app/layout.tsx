import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Geist, Geist_Mono } from "next/font/google";
import { HealthProvider } from "@/hooks/use-health";
import { AuthProvider } from "@/hooks/use-auth";
import { AlertsProvider } from "@/hooks/use-alerts";
import { PlanProvider } from "@/hooks/use-plan";
import { ModeBanner } from "@/components/layout/mode-banner";
import { Sidebar } from "@/components/layout/sidebar";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: { default: "Recall", template: "%s · Recall" },
  description: "A search engine for the physical world.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // Phone browsers and their extensions (dark mode, translation, content
    // blockers) add attributes to <html> and <body> before React loads; that
    // isn't a bug in the page. Only these two elements' own attributes are exempt.
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="min-h-full" suppressHydrationWarning>
        <AuthProvider>
          <HealthProvider>
            <PlanProvider>
              <AlertsProvider>
                <div className="flex min-h-dvh flex-col md:flex-row">
                  <Sidebar />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <ModeBanner />
                    <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-8 sm:py-10">
                      {children}
                    </main>
                  </div>
                </div>
              </AlertsProvider>
            </PlanProvider>
          </HealthProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
