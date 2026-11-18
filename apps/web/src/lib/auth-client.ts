"use client";

import { magicLinkClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

/** Talks to /api/auth on this origin (proxied to the API). */
export const authClient = createAuthClient({ plugins: [magicLinkClient()] });
