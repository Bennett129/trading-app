/** Applies pending SQL migrations from ./drizzle. Run with `pnpm --filter @trading/api db:migrate`. */
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { loadConfig } from "../config.js";
import { createDb } from "./client.js";

const config = loadConfig();
if (!config.DATABASE_URL) throw new Error("DATABASE_URL is not set");

const { db, close } = createDb(config.DATABASE_URL);
try {
  await migrate(db, {
    migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)),
  });
  console.log("migrations applied");
} finally {
  await close();
}
