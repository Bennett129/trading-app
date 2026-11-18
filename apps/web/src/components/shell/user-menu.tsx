"use client";

import * as Popover from "@radix-ui/react-popover";
import { LogOut, Settings } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";

export function UserMenu({ email }: { email: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const signOut = async () => {
    setSigningOut(true);
    await authClient.signOut();
    router.replace("/sign-in");
    router.refresh();
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`Account menu for ${email}`}
          className="ml-1 grid size-8 place-items-center rounded-full bg-accent/15 text-sm font-semibold text-accent uppercase hover:bg-accent/25"
        >
          {email.charAt(0)}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          className="z-50 w-64 rounded-xl border bg-surface p-1 shadow-xl"
        >
          <p className="truncate px-3 pt-2 pb-1 text-xs text-muted">Signed in as</p>
          <p className="truncate px-3 pb-2 text-sm font-medium">{email}</p>
          <div className="my-1 border-t" />
          <Link
            href="/settings"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-surface-2"
          >
            <Settings className="size-4 text-muted" aria-hidden /> Settings
          </Link>
          <button
            type="button"
            onClick={signOut}
            disabled={signingOut}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-surface-2 disabled:opacity-60"
          >
            <LogOut className="size-4 text-muted" aria-hidden />
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
