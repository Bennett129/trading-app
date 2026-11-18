import { cookies } from "next/headers";
import type { z } from "zod";
import { API_INTERNAL_URL } from "./env";

/**
 * Server-side GET to the API with the visitor's cookies. Returns null for 401/404 so pages can
 * redirect or call notFound(); throws on other errors.
 */
export async function apiGet<S extends z.ZodType>(
  path: string,
  schema: S,
): Promise<z.infer<S> | null> {
  const cookie = (await cookies()).toString();
  const res = await fetch(`${API_INTERNAL_URL}${path}`, {
    headers: cookie ? { cookie } : {},
    cache: "no-store",
  });
  if (res.status === 401 || res.status === 404) return null;
  if (!res.ok) throw new Error(`GET ${path} failed with ${res.status}`);
  return schema.parse(await res.json());
}
