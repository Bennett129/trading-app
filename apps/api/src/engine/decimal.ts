/**
 * Fixed-point decimals on BigInt, so the ledger never touches binary floating point.
 *
 * A `Dec` is an integer count of 10^-SCALE units. Quantities, prices and cash all share one
 * scale; values are rounded only where they're stored (cash to cents, qty to 6 dp, prices to 4).
 */
const SCALE = 12;
const ONE = 10n ** BigInt(SCALE);

export type Dec = bigint & { readonly __dec: unique symbol };
const d = (n: bigint) => n as Dec;

export const ZERO = d(0n);

export function dec(value: string | number): Dec {
  const s = typeof value === "number" ? numberToString(value) : value.trim();
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new Error(`invalid decimal: ${value}`);
  const [, sign, int = "0", frac = ""] = m;
  const fracPadded = `${frac}${"0".repeat(SCALE)}`.slice(0, SCALE);
  // Digits beyond SCALE are rounded half-up.
  const extra = frac.length > SCALE && Number(frac[SCALE]) >= 5 ? 1n : 0n;
  const abs = BigInt(int) * ONE + BigInt(fracPadded) + extra;
  return d(sign ? -abs : abs);
}

function numberToString(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`invalid decimal: ${n}`);
  // toFixed avoids exponent notation; 12 dp is beyond any price precision we use.
  return n.toFixed(SCALE);
}

export const add = (a: Dec, b: Dec) => d(a + b);
export const sub = (a: Dec, b: Dec) => d(a - b);
export const neg = (a: Dec) => d(-a);
export const mul = (a: Dec, b: Dec) => roundDiv(a * b, ONE);
export const div = (a: Dec, b: Dec) => {
  if (b === 0n) throw new Error("division by zero");
  return roundDiv(a * ONE, b);
};
export const cmp = (a: Dec, b: Dec) => (a < b ? -1 : a > b ? 1 : 0);
export const min = (a: Dec, b: Dec) => (a < b ? a : b);
export const max = (a: Dec, b: Dec) => (a > b ? a : b);
export const isZero = (a: Dec) => a === 0n;
export const isNeg = (a: Dec) => a < 0n;

/** Integer division rounding half away from zero. */
function roundDiv(num: bigint, den: bigint): Dec {
  const q = num / den;
  const r = num % den;
  if (r === 0n) return d(q);
  const twice = (r < 0n ? -r : r) * 2n;
  const away = twice >= (den < 0n ? -den : den);
  if (!away) return d(q);
  return d(num < 0n !== den < 0n ? q - 1n : q + 1n);
}

/** Rounds to `dp` decimal places, half away from zero. */
export function round(a: Dec, dp: number): Dec {
  const unit = 10n ** BigInt(SCALE - dp);
  return d(roundDiv(a, unit) * unit);
}

/** Truncates toward zero to `dp` places (e.g. "how many shares can I afford"). */
export function floor(a: Dec, dp: number): Dec {
  const unit = 10n ** BigInt(SCALE - dp);
  return d((a / unit) * unit);
}

export function toFixed(a: Dec, dp: number): string {
  const r = round(a, dp);
  const neg = r < 0n;
  const abs = neg ? -r : r;
  const int = abs / ONE;
  const frac = (abs % ONE).toString().padStart(SCALE, "0").slice(0, dp);
  return `${neg ? "-" : ""}${int}${dp > 0 ? `.${frac}` : ""}`;
}

export const toNumber = (a: Dec) => Number(toFixed(a, SCALE));

/** Storage precisions. */
export const CASH_DP = 2;
export const PRICE_DP = 4;
export const QTY_DP = 6;
export const cash = (a: Dec) => toFixed(a, CASH_DP);
export const price = (a: Dec) => toFixed(a, PRICE_DP);
export const qty = (a: Dec) => toFixed(a, QTY_DP);
