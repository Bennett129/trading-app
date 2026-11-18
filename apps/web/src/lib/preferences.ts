import { PREFERENCES_COOKIE, type Preferences, parsePreferences } from "@trading/shared";

export function readPreferencesCookie(raw: string | undefined): Preferences {
  if (!raw) return parsePreferences(undefined);
  try {
    return parsePreferences(decodeURIComponent(raw));
  } catch {
    return parsePreferences(raw);
  }
}

/** Attributes applied to <html>. Used by the server render and by client-side updates. */
export function htmlAttributes(p: Preferences): Record<string, string> {
  return {
    "data-font": p.fontScale,
    "data-density": p.density,
    "data-palette": p.palette,
    "data-accent": p.accent,
    "data-reduced-motion": String(p.reducedMotion),
  };
}

export function writePreferencesCookie(p: Preferences): void {
  const value = encodeURIComponent(JSON.stringify(p));
  // biome-ignore lint/suspicious/noDocumentCookie: tiny, synchronous, read server-side on next request
  document.cookie = `${PREFERENCES_COOKIE}=${value}; path=/; max-age=31536000; samesite=lax`;
}
