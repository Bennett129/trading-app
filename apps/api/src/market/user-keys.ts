import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/client.js";
import { userDataKeys } from "../db/schema.js";
import { AlpacaProvider } from "./alpaca.js";
import { ProviderError } from "./provider.js";
import { MarketService } from "./service.js";

/** AES-256-GCM with a key derived from DATA_KEY_SECRET. Output: base64url(iv | tag | ciphertext). */
export class KeyBox {
  private readonly key: Buffer;
  constructor(secret: string) {
    this.key = createHash("sha256").update(`papertrade-data-keys:${secret}`).digest();
  }
  seal(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url");
  }
  open(sealed: string): string {
    const raw = Buffer.from(sealed, "base64url");
    const d = createDecipheriv("aes-256-gcm", this.key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  }
}

export class DataKeyError extends Error {}

export interface DataKeyStatus {
  enabled: boolean;
  connected: boolean;
  hint: string | null;
  feed: "iex" | "sip" | null;
  status: "ok" | "invalid" | null;
  checkedAt: string | null;
}

/**
 * Users' own Alpaca keys. A user with a key gets their own MarketService (own rate limit, and
 * the data comes from their own Alpaca account); everyone else uses the shared one.
 */
export class UserMarkets {
  private readonly box: KeyBox | null;
  private readonly cache = new Map<string, MarketService | null>();

  constructor(
    private readonly db: Db,
    readonly shared: MarketService,
    secret: string | undefined,
    private readonly log?: FastifyBaseLogger,
    private readonly fetchImpl?: typeof fetch,
  ) {
    this.box = secret ? new KeyBox(secret) : null;
  }

  get enabled() {
    return this.box !== null;
  }

  /** The user's own market, or the shared one. */
  async forUser(userId: string): Promise<MarketService> {
    if (!this.box) return this.shared;
    if (!this.cache.has(userId)) {
      const [row] = await this.db
        .select()
        .from(userDataKeys)
        .where(eq(userDataKeys.userId, userId));
      let svc: MarketService | null = null;
      if (row && row.status === "ok") {
        try {
          const { keyId, secretKey } = JSON.parse(this.box.open(row.encrypted)) as {
            keyId: string;
            secretKey: string;
          };
          svc = new MarketService(
            new AlpacaProvider({
              keyId,
              secretKey,
              feed: row.feed === "sip" ? "sip" : "iex",
              fetch: this.fetchImpl,
            }),
          );
        } catch {
          // DATA_KEY_SECRET changed: the stored key can't be read any more.
          this.log?.warn(
            { userId },
            "stored data key could not be decrypted; using the shared key",
          );
        }
      }
      this.cache.set(userId, svc);
    }
    return this.cache.get(userId) ?? this.shared;
  }

  async status(userId: string): Promise<DataKeyStatus> {
    const [row] = this.box
      ? await this.db.select().from(userDataKeys).where(eq(userDataKeys.userId, userId))
      : [];
    return {
      enabled: this.enabled,
      connected: Boolean(row),
      hint: row?.hint ?? null,
      feed: row ? (row.feed === "sip" ? "sip" : "iex") : null,
      status: row ? (row.status === "ok" ? "ok" : "invalid") : null,
      checkedAt: row?.checkedAt.toISOString() ?? null,
    };
  }

  /** Checks the key with Alpaca, then stores it encrypted. */
  async save(userId: string, keyId: string, secretKey: string, feed: "iex" | "sip") {
    if (!this.box) throw new DataKeyError("Bring-your-own key is switched off on this server");
    const provider = new AlpacaProvider({ keyId, secretKey, feed, fetch: this.fetchImpl });
    try {
      await provider.marketStatus();
      if (feed === "sip") await provider.snapshots(["SPY"]);
    } catch (err) {
      const upstream = err instanceof ProviderError ? err.upstreamStatus : undefined;
      if (upstream === 401 || upstream === 403) {
        throw new DataKeyError(
          feed === "sip"
            ? "Alpaca rejected this key for the SIP feed (it needs a paid data plan). Try IEX."
            : "Alpaca rejected this key ID and secret. Copy both again from your Alpaca dashboard.",
        );
      }
      throw new DataKeyError("Couldn't reach Alpaca to check the key. Try again in a minute.");
    }
    const values = {
      encrypted: this.box.seal(JSON.stringify({ keyId, secretKey })),
      hint: keyId.slice(-4),
      feed,
      status: "ok",
      checkedAt: new Date(),
    };
    await this.db
      .insert(userDataKeys)
      .values({ userId, ...values })
      .onConflictDoUpdate({ target: userDataKeys.userId, set: values });
    this.cache.delete(userId);
  }

  async remove(userId: string) {
    await this.db.delete(userDataKeys).where(eq(userDataKeys.userId, userId));
    this.cache.delete(userId);
  }
}
