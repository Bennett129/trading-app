import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getMe } from "@/lib/session";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in" };

const ERRORS: Record<string, string> = {
  INVALID_TOKEN: "That sign-in link is invalid or was already used. Request a new one.",
  EXPIRED_TOKEN: "That sign-in link has expired. Request a new one.",
};

/** Only same-site paths are accepted as a post-sign-in destination. */
const safeNext = (next: string | undefined) =>
  next?.startsWith("/") && !next.startsWith("//") ? next : "/";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  const { next, error } = await searchParams;
  if (await getMe()) redirect(safeNext(next));

  return (
    <SignInForm
      next={safeNext(next)}
      initialError={error ? (ERRORS[error] ?? "Sign-in failed. Request a new link.") : null}
    />
  );
}
