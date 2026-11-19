import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

/** Neon's pooled endpoints (PgBouncer, transaction mode) have "-pooler" in the host name. */
export const isPooledUrl = (url: string) => /@[^/?]*-pooler[.:/]/.test(url);

export function createDb(url: string) {
  const sql = postgres(url, {
    max: 10,
    onnotice: () => {},
    // Named prepared statements are tied to one server session; through a transaction-mode
    // pooler the next query may land on another session, so send unnamed statements there.
    prepare: !isPooledUrl(url),
  });
  const db = drizzle(sql, { schema, casing: "snake_case" });
  return { db, close: () => sql.end({ timeout: 5 }) };
}

export type Db = ReturnType<typeof createDb>["db"];
