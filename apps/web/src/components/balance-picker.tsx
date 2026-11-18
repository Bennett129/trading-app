"use client";

import {
  BALANCE_PRESETS,
  formatUsd,
  MAX_STARTING_BALANCE,
  MIN_STARTING_BALANCE,
  startingBalanceSchema,
} from "@trading/shared";
import { useId, useState } from "react";
import { cn } from "@/lib/cn";

const compact = (n: number) =>
  formatUsd(n, { notation: "compact", maximumFractionDigits: 0 }).replace("K", "k");

export type BalanceChoice = { value: number | null; error: string | null };

/** Preset amounts plus a custom field. Reports the parsed value (or a validation error). */
export function BalancePicker({
  initial = 10_000,
  onChange,
}: {
  initial?: number;
  onChange: (choice: BalanceChoice) => void;
}) {
  const name = useId();
  const customId = useId();
  const isPreset = (BALANCE_PRESETS as readonly number[]).includes(initial);
  const [mode, setMode] = useState<"preset" | "custom">(isPreset ? "preset" : "custom");
  const [preset, setPreset] = useState<number>(isPreset ? initial : 10_000);
  const [custom, setCustom] = useState(isPreset ? "" : String(initial));
  const [error, setError] = useState<string | null>(null);

  const report = (value: number | null, err: string | null) => {
    setError(err);
    onChange({ value, error: err });
  };

  const parseCustom = (raw: string) => {
    if (!raw.trim()) return report(null, "Enter an amount");
    const n = Number(raw.replace(/[$,\s]/g, ""));
    const result = startingBalanceSchema.safeParse(n);
    if (!result.success) return report(null, result.error.issues[0]?.message ?? "Invalid amount");
    report(result.data, null);
  };

  return (
    <fieldset className="space-y-3">
      <legend className="sr-only">Starting balance</legend>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {BALANCE_PRESETS.map((amount) => (
          <label key={amount} className="cursor-pointer">
            <input
              type="radio"
              name={name}
              className="peer sr-only"
              checked={mode === "preset" && preset === amount}
              onChange={() => {
                setMode("preset");
                setPreset(amount);
                report(amount, null);
              }}
            />
            <span
              className={cn(
                "num flex h-12 items-center justify-center rounded-lg border text-sm font-semibold transition-colors",
                "peer-focus-visible:outline-2 peer-focus-visible:outline-accent",
                mode === "preset" && preset === amount
                  ? "border-accent bg-accent/10 text-accent"
                  : "bg-surface-2 hover:border-(--text)/30",
              )}
            >
              {compact(amount)}
            </span>
          </label>
        ))}
        <label className="col-span-2 cursor-pointer sm:col-span-1">
          <input
            type="radio"
            name={name}
            className="peer sr-only"
            checked={mode === "custom"}
            onChange={() => {
              setMode("custom");
              parseCustom(custom);
              requestAnimationFrame(() => document.getElementById(customId)?.focus());
            }}
          />
          <span
            className={cn(
              "flex h-12 items-center justify-center rounded-lg border text-sm font-semibold transition-colors",
              "peer-focus-visible:outline-2 peer-focus-visible:outline-accent",
              mode === "custom"
                ? "border-accent bg-accent/10 text-accent"
                : "bg-surface-2 hover:border-(--text)/30",
            )}
          >
            Custom
          </span>
        </label>
      </div>

      {mode === "custom" && (
        <div>
          <label htmlFor={customId} className="mb-1 block text-sm font-medium">
            Custom amount (USD)
          </label>
          <div className="relative">
            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted">
              $
            </span>
            <input
              id={customId}
              inputMode="decimal"
              autoComplete="off"
              value={custom}
              onChange={(e) => {
                setCustom(e.target.value);
                parseCustom(e.target.value);
              }}
              aria-invalid={Boolean(error)}
              aria-describedby={`${customId}-hint`}
              placeholder="25,000"
              className="num h-10 w-full rounded-lg border bg-surface-2 pr-3 pl-7 text-sm focus:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
          <p
            id={`${customId}-hint`}
            className={cn("mt-1 text-xs", error && custom ? "text-down" : "text-muted")}
          >
            {error && custom
              ? error
              : `Between ${formatUsd(MIN_STARTING_BALANCE, { maximumFractionDigits: 0 })} and ${formatUsd(MAX_STARTING_BALANCE, { maximumFractionDigits: 0 })}.`}
          </p>
        </div>
      )}
    </fieldset>
  );
}
