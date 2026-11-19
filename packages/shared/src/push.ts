import { z } from "zod";

/**
 * Hosts of the browser vendors' push services. The API only ever sends to these, so a client
 * can't make the server POST to an arbitrary URL.
 */
export const PUSH_SERVICE_HOSTS = [
  "fcm.googleapis.com", // Chrome, Edge (Chromium), Opera, Brave
  "updates.push.services.mozilla.com", // Firefox
  "push.services.mozilla.com",
  "web.push.apple.com", // Safari
  "notify.windows.com", // legacy Edge (WNS), as *.notify.windows.com
] as const;

export function isPushServiceUrl(raw: string): boolean {
  // Parsed by hand: this package has no DOM/Node typings, so no global URL.
  const m = /^https:\/\/([a-z0-9.-]+)(?::\d+)?(?:[/?#]|$)/i.exec(raw.trim());
  if (!m?.[1] || /\s/.test(raw)) return false;
  const host = m[1].toLowerCase();
  return PUSH_SERVICE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

export const pushConfigSchema = z.object({
  enabled: z.boolean(),
  /** VAPID public key (base64url), passed to PushManager.subscribe as applicationServerKey. */
  publicKey: z.string().nullable(),
});
export type PushConfig = z.infer<typeof pushConfigSchema>;

/** The JSON form of a browser PushSubscription, plus a label for the device list. */
export const pushSubscribeSchema = z.object({
  endpoint: z.string().max(2048).refine(isPushServiceUrl, "Not a recognised browser push service"),
  keys: z.object({
    p256dh: z.string().min(16).max(256),
    auth: z.string().min(8).max(64),
  }),
  label: z.string().trim().max(80).optional(),
});
export type PushSubscribe = z.infer<typeof pushSubscribeSchema>;

export const pushDeviceSchema = z.object({
  id: z.string(),
  label: z.string().nullable(),
  /** Lets the page recognise "this device" without exposing other devices' endpoints. */
  endpointTail: z.string(),
  createdAt: z.string(),
  lastSuccessAt: z.string().nullable(),
});
export type PushDevice = z.infer<typeof pushDeviceSchema>;

export const pushDevicesSchema = z.object({ devices: z.array(pushDeviceSchema) });

/** What the service worker receives. */
export interface PushPayload {
  title: string;
  body: string;
  /** In-app path to open on click. */
  url: string;
  /** Collapses repeats of the same notification. */
  tag: string;
  kind: string;
}

/** Last characters of an endpoint, used to match the current browser's subscription. */
export const endpointTail = (endpoint: string) => endpoint.slice(-24);
