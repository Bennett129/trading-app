import type { z } from "zod";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** Extra detail some endpoints send, e.g. why company data is unavailable. */
    readonly reason?: string,
  ) {
    super(`API ${status}: ${code}`);
  }
}

/** Browser-side GET against this origin's /api proxy, validated with a shared schema. */
export async function getJson<S extends z.ZodType>(
  path: string,
  schema: S,
  init?: RequestInit,
): Promise<z.infer<S>> {
  const res = await fetch(path, { cache: "no-store", ...init });
  if (res.status === 401 && typeof window !== "undefined") {
    window.location.assign(`/sign-in?next=${encodeURIComponent(window.location.pathname)}`);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      message?: string;
      reason?: string;
    };
    const err = new ApiError(res.status, body.error ?? "request_failed", body.reason);
    if (body.message) err.message = body.message;
    throw err;
  }
  return schema.parse(await res.json());
}

/** POST/DELETE with JSON. Errors carry the API's `message` when it sends one (e.g. order rejections). */
export async function sendJson<S extends z.ZodType>(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body: unknown,
  schema: S,
): Promise<z.infer<S>> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && typeof window !== "undefined") {
    window.location.assign(`/sign-in?next=${encodeURIComponent(window.location.pathname)}`);
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    const err = new ApiError(res.status, data.error ?? "request_failed");
    if (data.message) err.message = data.message;
    throw err;
  }
  if (res.status === 204) return schema.parse(undefined);
  return schema.parse(await res.json());
}
