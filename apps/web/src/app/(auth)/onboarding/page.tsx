import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getMe } from "@/lib/session";
import { OnboardingForm } from "./onboarding-form";

export const metadata: Metadata = { title: "Get started" };

export default async function OnboardingPage() {
  const me = await getMe();
  if (!me) redirect("/sign-in");
  if (me.account) redirect("/");
  return <OnboardingForm email={me.user.email} />;
}
