/** Price with sensible precision: 4 dp under $1, 2 dp otherwise. */
export function formatPrice(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const digits = Math.abs(n) < 1 ? 4 : 2;
  return n.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** Signed percentage from a fraction: 0.0123 → "+1.23%". Uses a real minus sign. */
export function formatPct(fraction: number | null | undefined, digits = 2): string {
  if (fraction == null || !Number.isFinite(fraction)) return "—";
  const s = `${Math.abs(fraction * 100).toFixed(digits)}%`;
  return fraction > 0 ? `+${s}` : fraction < 0 ? `−${s}` : s;
}

export function formatChange(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const s = Math.abs(n).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return n > 0 ? `+${s}` : n < 0 ? `−${s}` : s;
}

export function formatVolume(n: number | null | undefined): string {
  if (n == null) return "—";
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(
    n,
  );
}

/** Tailwind text colour for a signed value. */
export const trendClass = (n: number | null | undefined) =>
  n == null || n === 0 ? "text-muted" : n > 0 ? "text-up" : "text-down";

/** Signed dollars: +$1,234.56 / −$12.00 / $0.00. */
export function formatSignedUsd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const s = Math.abs(n).toLocaleString("en-US", { style: "currency", currency: "USD" });
  return n > 0.004 ? `+${s}` : n < -0.004 ? `−${s}` : s;
}
