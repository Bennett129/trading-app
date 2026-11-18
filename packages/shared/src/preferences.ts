import { z } from "zod";

/**
 * Display preferences. Stored in a cookie so the server can render the right theme, font size
 * and density on the first paint (no flash). They will also be persisted to the DB once auth
 * lands (phase 1).
 */
export const THEMES = ["system", "light", "dark"] as const;
export const FONT_SCALES = ["sm", "md", "lg", "xl"] as const;
export const DENSITIES = ["compact", "comfortable"] as const;
/** Colours for price up / price down. `blue-orange` is safe for red-green colour blindness. */
export const PALETTES = ["green-red", "blue-orange", "mono"] as const;
export const ACCENTS = ["indigo", "emerald", "amber", "rose", "sky"] as const;

export const preferencesSchema = z.object({
  fontScale: z.enum(FONT_SCALES).catch("md"),
  density: z.enum(DENSITIES).catch("comfortable"),
  palette: z.enum(PALETTES).catch("green-red"),
  accent: z.enum(ACCENTS).catch("indigo"),
  reducedMotion: z.boolean().catch(false),
  sidebarCollapsed: z.boolean().catch(false),
});

export type Preferences = z.infer<typeof preferencesSchema>;
export type Theme = (typeof THEMES)[number];

export const DEFAULT_PREFERENCES: Preferences = preferencesSchema.parse({});

export const PREFERENCES_COOKIE = "prefs";

/** Never throws: anything malformed falls back to defaults field by field. */
export function parsePreferences(raw: string | undefined | null): Preferences {
  if (!raw) return DEFAULT_PREFERENCES;
  try {
    return preferencesSchema.parse(JSON.parse(raw));
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export const FONT_SCALE_PERCENT: Record<Preferences["fontScale"], number> = {
  sm: 87.5,
  md: 100,
  lg: 112.5,
  xl: 125,
};
