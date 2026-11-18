import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "./db/client.js";

/** Postgres integration tests run only when this is set; they wipe that database. */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

/** Drops everything and re-applies migrations, so each suite starts from an empty schema. */
export async function freshTestDb() {
  if (!TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL is not set");
  const database = createDb(TEST_DATABASE_URL);
  await database.db.execute(sql`drop schema if exists public cascade; create schema public;`);
  await database.db.execute(sql`drop schema if exists drizzle cascade;`);
  await migrate(database.db, {
    migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
  });
  return database;
}
