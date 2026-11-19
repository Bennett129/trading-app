"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, KeyRound, Loader2 } from "lucide-react";
import { useId, useState } from "react";
import { z } from "zod";
import { getJson, sendJson } from "@/lib/api";
import { cn } from "@/lib/cn";

const statusSchema = z.object({
  enabled: z.boolean(),
  connected: z.boolean(),
  hint: z.string().nullable(),
  feed: z.enum(["iex", "sip"]).nullable(),
  status: z.enum(["ok", "invalid"]).nullable(),
  checkedAt: z.string().nullable(),
});

const input =
  "h-9 w-full rounded-lg border bg-surface-2 px-3 font-mono text-sm focus:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * Optional: the user's own free Alpaca key, so their prices come from their own account (not a
 * shared key) with their own rate limit. The secret is sent once, stored encrypted, never shown.
 */
export function DataKeySettings() {
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ["data-key"],
    queryFn: ({ signal }) => getJson("/api/me/data-key", statusSchema, { signal }),
  });
  const afterChange = () => {
    // Everything price-related may now come from a different key.
    void qc.invalidateQueries();
  };
  const save = useMutation({
    mutationFn: (b: { keyId: string; secretKey: string; feed: "iex" | "sip" }) =>
      sendJson("PUT", "/api/me/data-key", b, statusSchema),
    onSuccess: (s) => {
      qc.setQueryData(["data-key"], s);
      afterChange();
    },
  });
  const remove = useMutation({
    mutationFn: () => sendJson("DELETE", "/api/me/data-key", undefined, z.unknown()),
    onSuccess: afterChange,
  });
  const [keyId, setKeyId] = useState("");
  const [secret, setSecret] = useState("");
  const [feed, setFeed] = useState<"iex" | "sip">("iex");
  const ids = { k: useId(), s: useId(), f: useId() };
  const s = status.data;

  return (
    <section className="mt-6 rounded-xl border bg-surface p-(--pad)" aria-labelledby="data-h">
      <h2 id="data-h" className="flex items-center gap-2 text-base font-semibold">
        <KeyRound className="size-4" aria-hidden /> Market data
      </h2>
      <p className="mt-1 text-sm text-muted">
        Optional. Connect your own free Alpaca key and your charts and quotes come from your own
        account. The secret is checked with Alpaca, stored encrypted and never shown again. Paper
        fills still use the app's shared feed so everyone is filled the same way.
      </p>

      {status.isPending ? (
        <p className="mt-4 text-sm text-muted">Loading…</p>
      ) : !s?.enabled ? (
        <p className="mt-4 text-sm text-muted">
          Switched off on this server (set <code>DATA_KEY_SECRET</code> in the API's .env to enable
          it).
        </p>
      ) : s.connected ? (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          <CheckCircle2 className="size-4 text-up" aria-hidden />
          <span>
            Using your key ending <span className="font-mono">…{s.hint}</span> (
            {s.feed?.toUpperCase()} feed)
            {s.checkedAt && (
              <span className="text-muted">
                {" "}
                · checked {new Date(s.checkedAt).toLocaleDateString()}
              </span>
            )}
          </span>
          <button
            type="button"
            onClick={() => remove.mutate()}
            disabled={remove.isPending}
            className="ml-auto h-8 rounded-lg border px-3 text-sm text-down hover:bg-down/10"
          >
            Disconnect
          </button>
        </div>
      ) : (
        <form
          className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_8rem_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(
              { keyId: keyId.trim(), secretKey: secret.trim(), feed },
              { onSuccess: () => setSecret("") },
            );
          }}
        >
          <div>
            <label htmlFor={ids.k} className="mb-1 block text-xs font-medium text-muted">
              API key ID
            </label>
            <input
              id={ids.k}
              value={keyId}
              onChange={(e) => setKeyId(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              required
              className={input}
            />
          </div>
          <div>
            <label htmlFor={ids.s} className="mb-1 block text-xs font-medium text-muted">
              Secret key
            </label>
            <input
              id={ids.s}
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              autoComplete="off"
              required
              className={input}
            />
          </div>
          <div>
            <label htmlFor={ids.f} className="mb-1 block text-xs font-medium text-muted">
              Feed
            </label>
            <select
              id={ids.f}
              value={feed}
              onChange={(e) => setFeed(e.target.value as "iex" | "sip")}
              className={cn(input, "font-sans")}
            >
              <option value="iex">IEX (free)</option>
              <option value="sip">SIP (paid plan)</option>
            </select>
          </div>
          <button
            type="submit"
            disabled={save.isPending}
            className="flex h-9 items-center justify-center gap-2 rounded-lg bg-accent px-4 text-sm font-semibold text-accent-fg disabled:opacity-60"
          >
            {save.isPending && <Loader2 className="size-4 animate-spin" aria-hidden />}
            Check & save
          </button>
          {save.error && (
            <p role="alert" className="text-xs text-down sm:col-span-full">
              {save.error.message}
            </p>
          )}
        </form>
      )}
    </section>
  );
}
