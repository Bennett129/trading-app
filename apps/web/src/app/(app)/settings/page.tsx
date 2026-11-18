import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { AppearanceSettings } from "./appearance-settings";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <>
      <PageHeader
        title="Settings"
        description="Changes apply instantly and are saved on this device."
      />
      <AppearanceSettings />
      <p className="mt-6 text-xs text-muted">
        Trading, notification, data-key and account settings arrive with sign-in (phase 1). Your
        appearance settings will then sync to your account.
      </p>
    </>
  );
}
