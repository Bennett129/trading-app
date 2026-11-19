"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, Loader2, Monitor, Send, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import {
  currentTail,
  disablePush,
  enablePush,
  getPushConfig,
  getPushDevices,
  type PushSupport,
  pushSupport,
  removeDevice,
  sendTestPush,
} from "@/lib/push";

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/**
 * Settings → Notifications: browser push for price alerts, fills, order updates and screen
 * matches. Each browser/device is turned on separately; the list shows all of them.
 */
export function PushSettings() {
  const qc = useQueryClient();
  const [support, setSupport] = useState<PushSupport | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  const [tail, setTail] = useState<string | null | undefined>(undefined);
  const [note, setNote] = useState<string | null>(null);

  const config = useQuery({ queryKey: ["push-config"], queryFn: getPushConfig });
  const devices = useQuery({ queryKey: ["push-devices"], queryFn: getPushDevices });

  const refreshLocal = async () => {
    const s = pushSupport();
    setSupport(s);
    if (s === "supported") {
      setPermission(Notification.permission);
      setTail(await currentTail());
    } else setTail(null);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: run once on mount
  useEffect(() => {
    void refreshLocal();
  }, []);

  const after = async () => {
    await refreshLocal();
    await qc.invalidateQueries({ queryKey: ["push-devices"] });
  };
  const enable = useMutation({
    mutationFn: () => enablePush(config.data?.publicKey ?? ""),
    onSuccess: async () => {
      setNote(null);
      await after();
    },
    onError: async () => {
      await refreshLocal();
    },
  });
  const disable = useMutation({ mutationFn: disablePush, onSuccess: after });
  const remove = useMutation({ mutationFn: removeDevice, onSuccess: after });
  const test = useMutation({
    mutationFn: sendTestPush,
    onSuccess: (r) =>
      setNote(
        r.sent > 0
          ? `Sent to ${r.sent} device${r.sent === 1 ? "" : "s"}. It should appear in a few seconds.`
          : "No device accepted the test. Try turning notifications off and on again.",
      ),
  });

  const list = devices.data?.devices ?? [];
  const here = tail ? list.find((d) => d.endpointTail === tail) : undefined;
  const busy = enable.isPending || disable.isPending;

  let body: React.ReactNode;
  if (config.isPending || support === null || tail === undefined) {
    body = <p className="mt-4 text-sm text-muted">Loading…</p>;
  } else if (!config.data?.enabled) {
    body = (
      <p className="mt-4 text-sm text-muted">
        Switched off on this server (set the <code>VAPID_*</code> keys in the API's .env).
      </p>
    );
  } else if (support !== "supported") {
    body = (
      <p className="mt-4 text-sm text-muted">
        {support === "insecure"
          ? "Push needs a secure page (https or localhost)."
          : "This browser doesn't support web push. On iPhone and iPad, add Papertrade to the Home Screen first."}
      </p>
    );
  } else {
    body = (
      <div className="mt-4 space-y-4">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {here ? (
            <>
              <Bell className="size-4 text-up" aria-hidden />
              <span>On for this browser.</span>
              <button
                type="button"
                onClick={() => test.mutate()}
                disabled={test.isPending}
                className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-lg glass px-3 text-sm"
              >
                {test.isPending ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                ) : (
                  <Send className="size-4" aria-hidden />
                )}
                Send test
              </button>
              <button
                type="button"
                onClick={() => disable.mutate()}
                disabled={busy}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg glass px-3 text-sm text-down"
              >
                <BellOff className="size-4" aria-hidden /> Turn off
              </button>
            </>
          ) : (
            <>
              <BellOff className="size-4 text-muted" aria-hidden />
              <span className="text-muted">
                {permission === "denied"
                  ? "Blocked for this site. Allow notifications in the browser's site settings, then reload."
                  : "Off for this browser."}
              </span>
              <button
                type="button"
                onClick={() => enable.mutate()}
                disabled={busy || permission === "denied"}
                className="ml-auto inline-flex h-9 items-center gap-2 rounded-lg glass-tint px-4 text-sm font-semibold"
              >
                {enable.isPending && <Loader2 className="size-4 animate-spin" aria-hidden />}
                Turn on notifications
              </button>
            </>
          )}
        </div>
        {(enable.error || disable.error || test.error) && (
          <p role="alert" className="text-xs text-down">
            {(enable.error ?? disable.error ?? test.error)?.message}
          </p>
        )}
        {note && (
          <p role="status" className="text-xs text-muted">
            {note}
          </p>
        )}

        {list.length > 0 && (
          <div>
            <h3 className="mb-1 text-xs font-medium text-muted">Devices with notifications on</h3>
            <ul className="space-y-1">
              {list.map((d) => (
                <li key={d.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm">
                  <Monitor className="size-4 shrink-0 text-muted" aria-hidden />
                  <span className="min-w-0 truncate">
                    {d.label ?? "Browser"}
                    {d.id === here?.id && <span className="text-muted"> (this browser)</span>}
                  </span>
                  <span className="ml-auto shrink-0 text-xs text-muted">
                    since {when.format(new Date(d.createdAt))}
                  </span>
                  <button
                    type="button"
                    onClick={() => (d.id === here?.id ? disable.mutate() : remove.mutate(d.id))}
                    disabled={remove.isPending || busy}
                    className="grid size-7 shrink-0 place-items-center rounded glass-ghost text-muted hover:text-down"
                    aria-label={`Turn off notifications for ${d.label ?? "this device"}`}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  }

  return (
    <section className="mt-6 rounded-xl glass-panel p-(--pad)" aria-labelledby="push-h">
      <h2 id="push-h" className="flex items-center gap-2 text-base font-semibold">
        <Bell className="size-4" aria-hidden /> Notifications
      </h2>
      <p className="mt-1 text-sm text-muted">
        Get price alerts, order fills and screen matches as system notifications, even when
        Papertrade isn't open. They're delivered through your browser's push service, encrypted so
        only this browser can read them.
      </p>
      {body}
    </section>
  );
}
