"use client";

import { Menu } from "lucide-react";
import { usePreferences } from "@/components/providers";
import { MarketStatus } from "./market-status";
import { NotificationsBell } from "./notifications-bell";
import { SymbolSearch } from "./symbol-search";
import { ThemeToggle } from "./theme-toggle";
import { UserMenu } from "./user-menu";

export function TopBar({ email }: { email: string }) {
  const { setMobileNavOpen } = usePreferences();
  return (
    <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b bg-surface/85 px-4 backdrop-blur">
      <button
        type="button"
        onClick={() => setMobileNavOpen(true)}
        className="grid size-9 place-items-center rounded-lg text-muted hover:bg-surface-2 md:hidden"
        aria-label="Open navigation"
      >
        <Menu className="size-5" />
      </button>
      <SymbolSearch />
      <div className="ml-auto flex items-center gap-1">
        <MarketStatus />
        <ThemeToggle />
        <NotificationsBell />
        <UserMenu email={email} />
      </div>
    </header>
  );
}
