import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { getMe } from "@/lib/session";
import { AccountSettings } from "./account-settings";
import { AppearanceSettings } from "./appearance-settings";
import { DataKeySettings } from "./data-key-settings";
import { PushSettings } from "./push-settings";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const me = await getMe();
  if (!me?.account) redirect("/");

  return (
    <>
      <PageHeader
        title="Settings"
        description="Your paper account, appearance, notifications and market data."
      />
      <AccountSettings email={me.user.email} account={me.account} />
      <AppearanceSettings />
      <PushSettings />
      <DataKeySettings />
      <p className="mt-6 text-xs text-muted">Appearance settings are saved on this device.</p>
    </>
  );
}
