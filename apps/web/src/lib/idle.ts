import { focusManager } from "@tanstack/react-query";
import { approximateUsSession } from "@trading/shared";
import { useEffect } from "react";

const IDLE_MS = 15 * 60_000;
const ACTIVITY = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

/**
 * Stops background polling in a tab nobody has touched for 15 minutes while the market is closed;
 * any input resumes it. Every poll reaches Postgres, so one forgotten tab would otherwise keep a
 * scale-to-zero database awake all night. During the session prices keep updating untouched.
 */
export function usePausePollingWhenIdle() {
  useEffect(() => {
    let lastActivity = Date.now();
    let paused = false;
    // undefined hands control back to React Query's own tab-visibility check.
    const setPaused = (next: boolean) => {
      if (next === paused) return;
      paused = next;
      focusManager.setFocused(next ? false : undefined);
    };
    const onActivity = () => {
      lastActivity = Date.now();
      setPaused(false);
    };
    const id = setInterval(
      () => setPaused(Date.now() - lastActivity >= IDLE_MS && approximateUsSession() !== "open"),
      60_000,
    );
    for (const e of ACTIVITY) window.addEventListener(e, onActivity, { passive: true });
    return () => {
      clearInterval(id);
      for (const e of ACTIVITY) window.removeEventListener(e, onActivity);
      setPaused(false);
    };
  }, []);
}
