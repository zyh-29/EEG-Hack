import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { HealthProvider } from "@/hooks/use-health";
import { AuthProvider } from "@/hooks/use-auth";
import { AlertsProvider } from "@/hooks/use-alerts";
import { PlanProvider } from "@/hooks/use-plan";
import { PlanGate } from "@/components/billing/plan-gate";
import { AccountGate } from "@/components/layout/account-gate";
import { ModeBanner } from "@/components/layout/mode-banner";
import { Sidebar } from "@/components/layout/sidebar";
import { TabBar } from "@/components/layout/tab-bar";
import { THEME_SCRIPT } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Recall", template: "%s · Recall" },
  description: "Find your things. Your cameras remember where they are.",
  // Added to an iPhone's home screen, Recall opens full screen like an app.
  appleWebApp: { capable: true, title: "Recall", statusBarStyle: "default" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover", // pages keep clear of the notch and home indicator themselves
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f2f2f7" },
    { media: "(prefers-color-scheme: dark)", color: "#000000" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // Phone browsers and their extensions (dark mode, translation, content
    // blockers) add attributes to <html> and <body> before React loads; that
    // isn't a bug in the page. Only these two elements' own attributes are exempt.
    <html lang="en" className="h-full" suppressHydrationWarning>
      <body className="min-h-full" suppressHydrationWarning>
        {/* Light or dark from the saved choice, before anything paints. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <AuthProvider>
          <HealthProvider>
            <PlanProvider>
              <AlertsProvider>
                <div className="flex min-h-dvh flex-col md:flex-row">
                  <Sidebar />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <ModeBanner />
                    <main className="mx-auto w-full max-w-6xl flex-1 pt-[max(env(safe-area-inset-top),1.5rem)] pr-[max(env(safe-area-inset-right),1rem)] pb-[calc(var(--tabbar)+2rem)] pl-[max(env(safe-area-inset-left),1rem)] sm:pr-[max(env(safe-area-inset-right),2rem)] sm:pl-[max(env(safe-area-inset-left),2rem)] md:pt-10 md:pl-8">
                      <PlanGate>
                        <AccountGate>{children}</AccountGate>
                      </PlanGate>
                    </main>
                  </div>
                </div>
                <TabBar />
              </AlertsProvider>
            </PlanProvider>
          </HealthProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
