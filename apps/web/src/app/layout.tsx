import { PREFERENCES_COOKIE } from "@trading/shared";
import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { Providers } from "@/components/providers";
import { htmlAttributes, readPreferencesCookie } from "@/lib/preferences";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono-face", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Papertrade", template: "%s · Papertrade" },
  description: "Paper trading with real market data. Simulated fills, not investment advice.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f7f9" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0d13" },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Preferences live in a cookie so font size, density and colours are right on first paint.
  const prefs = readPreferencesCookie((await cookies()).get(PREFERENCES_COOKIE)?.value);
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${inter.variable} ${mono.variable}`}
      {...htmlAttributes(prefs)}
    >
      <body>
        <Providers initialPreferences={prefs}>{children}</Providers>
      </body>
    </html>
  );
}
