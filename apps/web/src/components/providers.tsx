"use client";

import * as Tooltip from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Preferences } from "@trading/shared";
import { ThemeProvider } from "next-themes";
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";
import { usePausePollingWhenIdle } from "@/lib/idle";
import { htmlAttributes, writePreferencesCookie } from "@/lib/preferences";

interface PreferencesContextValue {
  prefs: Preferences;
  update: (patch: Partial<Preferences>) => void;
  mobileNavOpen: boolean;
  setMobileNavOpen: (open: boolean) => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

export function usePreferences(): PreferencesContextValue {
  const ctx = useContext(PreferencesContext);
  if (!ctx) throw new Error("usePreferences must be used inside <Providers>");
  return ctx;
}

export function Providers({
  initialPreferences,
  children,
}: {
  initialPreferences: Preferences;
  children: ReactNode;
}) {
  const [prefs, setPrefs] = useState(initialPreferences);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { staleTime: 15_000, retry: 1, refetchOnWindowFocus: false } },
      }),
  );

  usePausePollingWhenIdle();

  const update = useCallback((patch: Partial<Preferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      for (const [k, v] of Object.entries(htmlAttributes(next))) {
        document.documentElement.setAttribute(k, v);
      }
      writePreferencesCookie(next);
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({ prefs, update, mobileNavOpen, setMobileNavOpen }),
    [prefs, update, mobileNavOpen],
  );

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
        <Tooltip.Provider delayDuration={300}>
          <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>
        </Tooltip.Provider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
