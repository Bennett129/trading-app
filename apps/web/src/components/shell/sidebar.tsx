"use client";

import * as Tooltip from "@radix-ui/react-tooltip";
import { ChevronsLeft, ChevronsRight, LineChart, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { usePreferences } from "@/components/providers";
import { cn } from "@/lib/cn";
import { isActive, NAV_ITEMS } from "@/lib/nav";

export function Sidebar() {
  const { prefs, update, mobileNavOpen, setMobileNavOpen } = usePreferences();
  const pathname = usePathname();
  const collapsed = prefs.sidebarCollapsed;

  // Close the mobile drawer on navigation.
  // biome-ignore lint/correctness/useExhaustiveDependencies: run on route change only
  useEffect(() => setMobileNavOpen(false), [pathname]);

  return (
    <>
      {/* Mobile backdrop */}
      <div
        aria-hidden
        onClick={() => setMobileNavOpen(false)}
        className={cn(
          "fixed inset-0 z-30 bg-black/40 transition-opacity md:hidden",
          mobileNavOpen ? "opacity-100" : "pointer-events-none opacity-0",
        )}
      />
      <aside
        aria-label="Main navigation"
        className={cn(
          "fixed inset-y-0 left-0 z-40 flex w-64 flex-col glass-rail transition-[transform,width] duration-200",
          "md:sticky md:top-0 md:h-dvh md:translate-x-0",
          mobileNavOpen ? "translate-x-0" : "-translate-x-full",
          collapsed ? "md:w-16" : "md:w-60",
        )}
      >
        <div className="flex h-14 items-center gap-2 px-4">
          <LineChart className="size-6 shrink-0 text-accent" aria-hidden />
          <span
            className={cn(
              "font-semibold tracking-tight",
              collapsed && "md:sr-only",
            )}
          >
            Papertrade
          </span>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="ml-auto rounded-md p-1 text-muted glass-ghost md:hidden"
            aria-label="Close navigation"
          >
            <X className="size-5" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto p-2">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const active = isActive(pathname, href);
            const link = (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-(--row) items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors",
                  active
                    ? // ? "bg-accent/10 text-accent border-t border-accent/10 border-2"
                      "glass-tint"
                    : "text-muted glass-ghost hover:text-text",
                  collapsed && "md:justify-center md:px-0",
                )}
              >
                <Icon className="size-5 shrink-0" aria-hidden />
                <span className={cn(collapsed && "md:sr-only")}>{label}</span>
              </Link>
            );
            return collapsed ? (
              <Tooltip.Root key={href}>
                <Tooltip.Trigger asChild>{link}</Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content
                    side="right"
                    sideOffset={8}
                    className="z-50 hidden rounded-md bg-text px-2 py-1 text-xs text-bg shadow md:block"
                  >
                    {label}
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            ) : (
              <div key={href}>{link}</div>
            );
          })}
        </nav>

        <div className="hidden  p-2 md:block">
          <button
            type="button"
            onClick={() => update({ sidebarCollapsed: !collapsed })}
            className={cn(
              "flex h-(--row) w-full items-center gap-3 rounded-lg px-3 text-sm text-muted glass-ghost hover:text-text",
              collapsed && "justify-center px-0",
            )}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
          >
            {collapsed ? (
              <ChevronsRight className="size-5" />
            ) : (
              <ChevronsLeft className="size-5" />
            )}
            {!collapsed && <span>Collapse</span>}
          </button>
        </div>
      </aside>
    </>
  );
}
