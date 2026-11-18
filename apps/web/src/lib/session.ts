import { type Me, meSchema } from "@trading/shared";
import { cookies } from "next/headers";
import { cache } from "react";
import { API_INTERNAL_URL } from "./env";

/**
 * The signed-in user and their active paper account, or null when signed out.
 * Cached per request, so layouts and pages can both call it.
 */
export const getMe = cache(async (): Promise<Me | null> => {
  const cookie = (await cookies()).toString();
  if (!cookie) return null;
  const res = await fetch(`${API_INTERNAL_URL}/api/me`, {
    headers: { cookie },
    cache: "no-store",
  });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`GET /api/me failed with ${res.status}`);
  return meSchema.parse(await res.json());
});
