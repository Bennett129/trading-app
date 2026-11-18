import { LineChart } from "lucide-react";
import type { ReactNode } from "react";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-4 py-10">
      <div className="mb-8 flex items-center gap-2">
        <LineChart className="size-7 text-accent" aria-hidden />
        <span className="text-lg font-semibold tracking-tight">Papertrade</span>
      </div>
      <main className="w-full max-w-md">{children}</main>
      <p className="mt-8 max-w-md text-center text-xs text-muted">
        Simulated trading with real market data. No real money is involved. Not investment advice.
      </p>
    </div>
  );
}
