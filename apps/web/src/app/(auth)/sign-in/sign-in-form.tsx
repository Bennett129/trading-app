"use client";

import { Loader2, MailCheck } from "lucide-react";
import { useId, useState } from "react";
import { authClient } from "@/lib/auth-client";

type State = { kind: "idle" } | { kind: "sending" } | { kind: "sent"; email: string };

export function SignInForm({ next, initialError }: { next: string; initialError: string | null }) {
  const emailId = useId();
  const [email, setEmail] = useState("");
  const [state, setState] = useState<State>({ kind: "idle" });
  const [error, setError] = useState<string | null>(initialError);

  const send = async (address: string) => {
    setError(null);
    setState({ kind: "sending" });
    const { error: err } = await authClient.signIn.magicLink({
      email: address,
      callbackURL: next,
      newUserCallbackURL: "/onboarding",
      errorCallbackURL: "/sign-in",
    });
    if (err) {
      setState({ kind: "idle" });
      setError(
        err.status === 429
          ? "Too many requests. Wait a minute and try again."
          : (err.message ?? "Could not send the link. Try again."),
      );
      return;
    }
    setState({ kind: "sent", email: address });
  };

  if (state.kind === "sent") {
    return (
      <section
        className="rounded-xl border bg-surface p-6 text-center shadow-sm"
        aria-live="polite"
      >
        <MailCheck className="mx-auto size-10 text-accent" aria-hidden />
        <h1 className="mt-4 text-xl font-semibold">Check your email</h1>
        <p className="mt-2 text-sm text-muted">
          We sent a sign-in link to <span className="font-medium text-text">{state.email}</span>. It
          works once and expires in 15 minutes.
        </p>
        <div className="mt-6 flex justify-center gap-4 text-sm">
          <button
            type="button"
            onClick={() => send(state.email)}
            className="text-accent hover:underline"
          >
            Resend link
          </button>
          <button
            type="button"
            onClick={() => setState({ kind: "idle" })}
            className="text-muted hover:text-text hover:underline"
          >
            Use a different email
          </button>
        </div>
      </section>
    );
  }

  const sending = state.kind === "sending";
  return (
    <section className="rounded-xl border bg-surface p-6 shadow-sm">
      <h1 className="text-xl font-semibold">Sign in or create an account</h1>
      <p className="mt-1 text-sm text-muted">No password needed. We'll email you a sign-in link.</p>

      <form
        className="mt-6 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void send(email.trim());
        }}
      >
        <div>
          <label htmlFor={emailId} className="mb-1 block text-sm font-medium">
            Email
          </label>
          <input
            id={emailId}
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? `${emailId}-error` : undefined}
            placeholder="you@example.com"
            className="h-10 w-full rounded-lg border bg-surface-2 px-3 text-sm focus:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        {error && (
          <p id={`${emailId}-error`} role="alert" className="text-sm text-down">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={sending}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-accent text-sm font-semibold text-accent-fg hover:opacity-90 disabled:opacity-60"
        >
          {sending && <Loader2 className="size-4 animate-spin" aria-hidden />}
          {sending ? "Sending…" : "Email me a sign-in link"}
        </button>
      </form>
    </section>
  );
}
