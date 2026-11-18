import { type Me, onboardingRequestSchema, type PaperAccount } from "@trading/shared";
import type { FastifyInstance } from "fastify";
import type { Auth } from "../auth.js";
import type { Db } from "../db/client.js";
import {
  AccountConflictError,
  getActiveAccount,
  NoActiveAccountError,
  openAccount,
  resetAccount,
  toDto,
} from "../engine/accounts.js";
import { requireUser } from "./auth.js";

export async function meRoutes(app: FastifyInstance, { auth, db }: { auth: Auth; db: Db }) {
  app.addHook("preHandler", requireUser(auth));

  app.get("/api/me", async (req): Promise<Me> => {
    const account = await getActiveAccount(db, req.user.id);
    return { user: req.user, account: account ? toDto(account) : null };
  });

  app.post("/api/me/onboarding", async (req, reply) => {
    const body = onboardingRequestSchema.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: "invalid_request", issues: body.error.issues });
    }
    try {
      const account = await openAccount(db, req.user.id, body.data.startingBalance);
      return reply.code(201).send(toDto(account) satisfies PaperAccount);
    } catch (err) {
      if (err instanceof AccountConflictError) {
        return reply.code(409).send({ error: "already_onboarded" });
      }
      throw err;
    }
  });

  app.post("/api/me/account/reset", async (req, reply) => {
    const body = onboardingRequestSchema.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: "invalid_request", issues: body.error.issues });
    }
    try {
      const account = await resetAccount(db, req.user.id, body.data.startingBalance);
      return toDto(account) satisfies PaperAccount;
    } catch (err) {
      if (err instanceof NoActiveAccountError) {
        return reply.code(409).send({ error: "not_onboarded" });
      }
      if (err instanceof AccountConflictError) return reply.code(409).send({ error: "conflict" });
      throw err;
    }
  });
}
