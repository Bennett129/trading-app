"use client";

import {
  ACCENTS,
  DENSITIES,
  FONT_SCALE_PERCENT,
  FONT_SCALES,
  PALETTES,
  type Preferences,
  THEMES,
} from "@trading/shared";
import { TrendingDown, TrendingUp } from "lucide-react";
import { useTheme } from "next-themes";
import { type ReactNode, useEffect, useId, useState } from "react";
import { usePreferences } from "@/components/providers";
import { cn } from "@/lib/cn";

const ACCENT_HEX: Record<Preferences["accent"], string> = {
  indigo: "#6366f1",
  emerald: "#10b981",
  amber: "#f59e0b",
  rose: "#f43f5e",
  sky: "#0ea5e9",
};

const PALETTE_LABEL: Record<Preferences["palette"], string> = {
  "green-red": "Green / red",
  "blue-orange": "Blue / orange (colour-blind safe)",
  mono: "Monochrome",
};

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid gap-3 border-b py-(--pad) last:border-0 sm:grid-cols-[14rem_1fr] sm:items-center">
      <div>
        <p className="text-sm font-medium">{label}</p>
        {hint && <p className="text-xs text-muted">{hint}</p>}
      </div>
      <div>{children}</div>
    </div>
  );
}

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  render = (v) => v,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
  render?: (v: T) => ReactNode;
}) {
  const name = useId();
  // Native radios: arrow-key navigation and screen-reader semantics for free.
  return (
    <fieldset className="inline-flex flex-wrap rounded-lg border bg-surface-2 p-1">
      <legend className="sr-only">{label}</legend>
      {options.map((opt) => (
        <label key={opt} className="cursor-pointer">
          <input
            type="radio"
            name={name}
            value={opt}
            checked={value === opt}
            onChange={() => onChange(opt)}
            className="peer sr-only"
          />
          <span
            className={cn(
              "block rounded-md px-3 py-1.5 text-sm capitalize transition-colors",
              "peer-focus-visible:outline-2 peer-focus-visible:outline-accent",
              value === opt ? "bg-surface text-text shadow-sm" : "text-muted hover:text-text",
            )}
          >
            {render(opt)}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export function AppearanceSettings() {
  const { prefs, update } = usePreferences();
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const motionId = useId();
  useEffect(() => setMounted(true), []);

  return (
    <section className="rounded-xl border bg-surface px-(--pad)" aria-labelledby="appearance-h">
      <h2 id="appearance-h" className="pt-(--pad) text-base font-semibold">
        Appearance
      </h2>

      <Row label="Theme">
        <Segmented
          label="Theme"
          value={(mounted ? theme : "system") as (typeof THEMES)[number]}
          options={THEMES}
          onChange={setTheme}
        />
      </Row>

      <Row label="Accent colour">
        <fieldset className="flex gap-2">
          <legend className="sr-only">Accent colour</legend>
          {ACCENTS.map((a) => (
            <label key={a} className="cursor-pointer" title={a}>
              <input
                type="radio"
                name="accent"
                value={a}
                checked={prefs.accent === a}
                onChange={() => update({ accent: a })}
                className="peer sr-only"
              />
              <span className="sr-only">{a}</span>
              <span
                aria-hidden
                style={{ backgroundColor: ACCENT_HEX[a] }}
                className={cn(
                  "block size-8 rounded-full ring-offset-2 ring-offset-(--surface) transition",
                  "peer-focus-visible:ring-2 peer-focus-visible:ring-accent",
                  prefs.accent === a ? "ring-2 ring-(--text)" : "opacity-80 hover:opacity-100",
                )}
              />
            </label>
          ))}
        </fieldset>
      </Row>

      <Row label="Font size" hint="Scales the whole interface.">
        <Segmented
          label="Font size"
          value={prefs.fontScale}
          options={FONT_SCALES}
          onChange={(fontScale) => update({ fontScale })}
          render={(v) => `${v.toUpperCase()} · ${FONT_SCALE_PERCENT[v]}%`}
        />
      </Row>

      <Row label="Density" hint="Spacing in lists, tables and panels.">
        <Segmented
          label="Density"
          value={prefs.density}
          options={DENSITIES}
          onChange={(density) => update({ density })}
        />
      </Row>

      <Row label="Price colours" hint="Used for gains and losses everywhere, including charts.">
        <div className="flex flex-wrap items-center gap-4">
          <select
            aria-label="Price colours"
            value={prefs.palette}
            onChange={(e) => update({ palette: e.target.value as Preferences["palette"] })}
            className="h-9 rounded-lg border bg-surface-2 px-3 text-sm"
          >
            {PALETTES.map((p) => (
              <option key={p} value={p}>
                {PALETTE_LABEL[p]}
              </option>
            ))}
          </select>
          <span className="num inline-flex items-center gap-1 text-sm font-medium text-up">
            <TrendingUp className="size-4" aria-hidden /> +2.41%
          </span>
          <span className="num inline-flex items-center gap-1 text-sm font-medium text-down">
            <TrendingDown className="size-4" aria-hidden /> −1.18%
          </span>
        </div>
      </Row>

      <Row label="Reduce motion" hint="Turns off animations and transitions.">
        <label htmlFor={motionId} className="inline-flex cursor-pointer items-center gap-3">
          <input
            id={motionId}
            type="checkbox"
            role="switch"
            aria-checked={prefs.reducedMotion}
            checked={prefs.reducedMotion}
            onChange={(e) => update({ reducedMotion: e.target.checked })}
            className="peer sr-only"
          />
          <span
            aria-hidden
            className="relative h-6 w-11 rounded-full bg-surface-2 ring-1 ring-(--border) transition peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-accent after:absolute after:top-0.5 after:left-0.5 after:size-5 after:rounded-full after:bg-white after:shadow after:transition peer-checked:after:translate-x-5"
          />
          <span className="text-sm text-muted">{prefs.reducedMotion ? "On" : "Off"}</span>
        </label>
      </Row>
    </section>
  );
}
