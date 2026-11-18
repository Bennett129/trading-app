import { fromNodeHeaders } from "better-auth/node";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { AUTH_BASE_PATH, type Auth } from "../auth.js";

declare module "fastify" {
  interface FastifyRequest {
    user: { id: string; email: string; name: string };
  }
}

/** Forwards /api/auth/* to Better Auth's fetch handler. */
export async function authRoutes(
  app: FastifyInstance,
  { auth, origin }: { auth: Auth; origin: string },
) {
  // Pass bodies through untouched (this plugin is encapsulated, so other routes keep JSON parsing).
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) => done(null, body));

  app.route({
    method: ["GET", "POST"],
    url: `${AUTH_BASE_PATH}/*`,
    async handler(req, reply) {
      const request = new Request(new URL(req.url, origin), {
        method: req.method,
        headers: fromNodeHeaders(req.headers),
        body: req.method === "GET" ? undefined : (req.body as Buffer | undefined),
      });
      const res = await auth.handler(request);

      reply.status(res.status);
      for (const [key, value] of res.headers) {
        if (key.toLowerCase() !== "set-cookie") reply.header(key, value);
      }
      const cookies = res.headers.getSetCookie();
      if (cookies.length) reply.header("set-cookie", cookies);
      return reply.send(res.body ? Buffer.from(await res.arrayBuffer()) : null);
    },
  });
}

/** preHandler that resolves the session or replies 401. Sets `req.user`. */
export function requireUser(auth: Auth) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) return reply.code(401).send({ error: "unauthorized" });
    const { id, email, name } = session.user;
    req.user = { id, email, name };
  };
}
