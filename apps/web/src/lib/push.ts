"use client";

import { endpointTail, pushConfigSchema, pushDevicesSchema } from "@trading/shared";
import { z } from "zod";
import { getJson, sendJson } from "./api";

export type PushSupport = "supported" | "unsupported" | "insecure";

export function pushSupport(): PushSupport {
  if (typeof window === "undefined") return "unsupported";
  if (!window.isSecureContext) return "insecure";
  if (
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  ) {
    return "unsupported";
  }
  return "supported";
}

export const getPushConfig = () => getJson("/api/push/config", pushConfigSchema);
export const getPushDevices = () => getJson("/api/me/push/devices", pushDevicesSchema);

/** VAPID keys are base64url; PushManager wants the raw bytes. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration() {
  const reg = await navigator.serviceWorker.register("/sw.js", {
    scope: "/",
    updateViaCache: "none",
  });
  await navigator.serviceWorker.ready;
  return reg;
}

/** This browser's current subscription, if any (without prompting). */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== "supported") return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

export const currentTail = async () => {
  const sub = await currentSubscription();
  return sub ? endpointTail(sub.endpoint) : null;
};

/** "Chrome on Windows"-style label so the device list is readable. */
function deviceLabel(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Browser";
  const os = /Windows/.test(ua)
    ? "Windows"
    : /Android/.test(ua)
      ? "Android"
      : /iPhone|iPad/.test(ua)
        ? "iOS"
        : /Mac OS X/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return os ? `${browser} on ${os}` : browser;
}

/**
 * Asks for permission (the browser shows its own prompt), subscribes this browser and registers
 * it with the API. Must be called from a click.
 */
export async function enablePush(publicKey: string) {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error(
      permission === "denied"
        ? "Notifications are blocked for this site. Allow them in the browser's site settings."
        : "Notifications weren't allowed.",
    );
  }
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another server key can't receive our pushes: replace it.
  const want = keyBytes(publicKey);
  const have = sub?.options.applicationServerKey
    ? new Uint8Array(sub.options.applicationServerKey)
    : null;
  if (sub && (!have || have.length !== want.length || have.some((b, i) => b !== want[i]))) {
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) {
    try {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
    } catch (err) {
      throw new Error(await explainSubscribeError(err));
    }
  }
  const json = sub.toJSON();
  await sendJson(
    "POST",
    "/api/me/push/devices",
    { endpoint: json.endpoint, keys: json.keys, label: deviceLabel() },
    z.object({ id: z.string() }),
  );
}

/**
 * "Registration failed - push service error" means the browser couldn't reach its own push
 * service; nothing reached our server. Turn that into something the user can act on.
 */
async function explainSubscribeError(err: unknown): Promise<string> {
  const raw = err instanceof Error ? err.message : String(err);
  const brave = await (navigator as Navigator & { brave?: { isBrave(): Promise<boolean> } }).brave
    ?.isBrave()
    .catch(() => false);
  if (brave) {
    return 'Brave has push messaging switched off. Open brave://settings/privacy, turn on "Use Google services for push messaging", restart Brave and try again.';
  }
  if (/push service/i.test(raw) || (err instanceof DOMException && err.name === "AbortError")) {
    return `Your browser couldn't register with its push service (${raw}). This usually means a VPN, ad blocker/DNS filter, firewall or antivirus is blocking it, or the browser is built without push support. Try another browser or network to check.`;
  }
  return raw;
}

/** Unsubscribes this browser and removes it from the account. */
export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  await sendJson("POST", "/api/me/push/devices/remove", { endpoint: sub.endpoint }, z.unknown());
  await sub.unsubscribe();
}

export const removeDevice = (id: string) =>
  sendJson("DELETE", `/api/me/push/devices/${id}`, undefined, z.unknown());

export const sendTestPush = () =>
  sendJson("POST", "/api/me/push/test", {}, z.object({ sent: z.number() }));
