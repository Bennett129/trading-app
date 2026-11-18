"use client";

import * as Popover from "@radix-ui/react-popover";
import type { NotificationKind } from "@trading/shared";
import { ArrowLeftRight, Bell, BellOff, BellRing, Info, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useMarkRead, useNotifications } from "@/lib/alerts";
import { cn } from "@/lib/cn";

const ICON: Record<NotificationKind, typeof Bell> = {
  alert: BellRing,
  fill: ArrowLeftRight,
  order: TriangleAlert,
  account: Info,
};

const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
};

/** Fills, alerts and account events. Polls every 15 s; the badge pulses when something new arrives. */
export function NotificationsBell() {
  const { data } = useNotifications();
  const markRead = useMarkRead();
  const [open, setOpen] = useState(false);
  const [pulse, setPulse] = useState(false);
  const lastUnread = useRef<number | null>(null);
  const items = data?.notifications ?? [];
  const unread = data?.unread ?? 0;

  useEffect(() => {
    const prev = lastUnread.current;
    lastUnread.current = unread;
    if (prev == null || unread <= prev) return;
    setPulse(true);
    const id = setTimeout(() => setPulse(false), 2_000);
    return () => clearTimeout(id);
  }, [unread]);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="relative grid size-9 place-items-center rounded-lg text-muted hover:bg-surface-2 hover:text-text"
          aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        >
          <Bell className={cn("size-5", pulse && "motion-safe:animate-bounce")} />
          {unread > 0 && (
            <span className="absolute top-1 right-1 grid min-w-4 place-items-center rounded-full bg-accent px-1 text-[0.625rem] font-semibold text-accent-fg">
              {unread > 9 ? "9+" : unread}
            </span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          className="z-50 w-[22rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-surface shadow-xl"
        >
          <div className="flex items-center justify-between border-b px-4 py-3">
            <h2 className="text-sm font-semibold">Notifications</h2>
            {unread > 0 && (
              <button
                type="button"
                onClick={() => markRead.mutate("all")}
                className="text-xs text-accent hover:underline"
              >
                Mark all read
              </button>
            )}
          </div>
          {items.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-6 py-10 text-center text-sm text-muted">
              <BellOff className="size-6" aria-hidden />
              <p>No notifications yet.</p>
              <p className="text-xs">
                Fills, price alerts, dividends and splits will show up here.
              </p>
            </div>
          ) : (
            <ul className="max-h-96 divide-y overflow-y-auto">
              {items.map((n) => {
                const Icon = ICON[n.kind];
                const content = (
                  <div className="flex gap-3">
                    <Icon
                      className={cn(
                        "mt-0.5 size-4 shrink-0",
                        n.readAt ? "text-muted" : "text-accent",
                      )}
                      aria-hidden
                    />
                    <div className="min-w-0 flex-1">
                      <p className={cn("text-sm", !n.readAt && "font-medium")}>{n.title}</p>
                      <p className="text-xs text-muted">{n.body}</p>
                      <p className="mt-0.5 text-[0.7rem] text-muted">{ago(n.createdAt)}</p>
                    </div>
                    {!n.readAt && (
                      <span className="mt-1.5 size-2 shrink-0 rounded-full bg-accent">
                        <span className="sr-only">Unread</span>
                      </span>
                    )}
                  </div>
                );
                const onClick = () => {
                  if (!n.readAt) markRead.mutate([n.id]);
                  setOpen(false);
                };
                return (
                  <li key={n.id}>
                    {n.link ? (
                      <Link
                        href={n.link}
                        onClick={onClick}
                        className="block px-4 py-3 hover:bg-surface-2"
                      >
                        {content}
                      </Link>
                    ) : (
                      <button
                        type="button"
                        onClick={onClick}
                        className="block w-full px-4 py-3 text-left hover:bg-surface-2"
                      >
                        {content}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <div className="border-t px-4 py-2 text-right">
            <Link
              href="/alerts"
              onClick={() => setOpen(false)}
              className="text-xs text-accent hover:underline"
            >
              Manage alerts
            </Link>
          </div>
          <Popover.Arrow className="fill-(--surface)" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
