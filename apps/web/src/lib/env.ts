/** Server-side only: where the Next.js server reaches the API (also used by the /api rewrite). */
export const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";
