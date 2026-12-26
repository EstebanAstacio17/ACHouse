import { formatMoney } from "@/lib/geo";

export type AccountKind = "checking" | "savings" | "cash" | "credit";

export interface AccountLike {
  id: string;
  name: string;
  type: AccountKind | string;
  balance: string | number | null | undefined;
  currency?: string | null;
  creditLimit?: string | number | null;
  availableCredit?: string | number | null;
  businessId?: string | null;
}

export interface CreditCardState {
  creditLimitCents: number;
  balanceCents: number;
  /** Deuda actual (>= 0). Si balance = -2000, debtCents = 200000. */
  debtCents: number;
  /** Saldo a favor por sobrepago (>= 0, P2). Si balance = +5000, surplusCents = 500000. */
  surplusCents: number;
  /** Crédito disponible real: creditLimit + balance (incluye saldo a favor). */
  availableCents: number;
  /** Porcentaje de utilización del límite (0..100). */
  utilizationPct: number;
}

/**
 * Convierte un valor monetario (string o number) a centavos enteros para evitar errores de parseFloat.
 */
export function toCents(value: string | number | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return 0;
    return Math.round((value + Math.sign(value) * Number.EPSILON) * 100);
  }
  const cleaned = String(value).trim().replace(/,/g, "");
  if (!cleaned) return 0;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Math.sign(num) * Number.EPSILON) * 100);
}

/**
 * Convierte centavos enteros a string decimal fijo con 2 decimales (sin -0.00).
 */
export function fromCents(cents: number): string {
  const safe = Math.round(cents);
  if (safe === 0 || !Number.isFinite(safe)) return "0.00";
  return (safe / 100).toFixed(2);
}

/**
 * Convierte centavos enteros a number (solo para visualización o gráficas).
 */
export function centsToNumber(cents: number): number {
  const safe = Math.round(cents);
  if (safe === 0 || !Number.isFinite(safe)) return 0;
  return safe / 100;
}

/**
 * Suma una lista de valores monetarios usando centavos enteros.
 */
export function sumCents(values: Array<string | number | null | undefined>): number {
  let total = 0;
  for (const v of values) {
    total += toCents(v);
  }
  return total;
}

/**
 * Formatea centavos enteros usando el helper regional del proyecto.
 */
export function formatCents(
  cents: number,
  currencyCode: string = "DOP",
  options?: { showPlusSign?: boolean }
): string {
  return formatMoney(centsToNumber(cents), currencyCode, options);
}

export function isCreditAccountType(type: string | null | undefined): boolean {
  return type === "credit";
}

export function isAssetAccountType(type: string | null | undefined): boolean {
  return type === "checking" || type === "savings" || type === "cash";
}

/**
 * Calcula la situación exacta de una tarjeta de crédito siguiendo el estándar bancario + P2:
 * - balance < 0 => deuda = -balance
 * - balance = 0 => al día (deuda 0, saldo a favor 0)
 * - balance > 0 => saldo a favor = balance (por sobrepago permitido en P2)
 * - disponible = creditLimit + balance
 */
export function getCreditCardState(account: {
  balance: string | number | null | undefined;
  creditLimit?: string | number | null;
}): CreditCardState {
  const creditLimitCents = Math.max(0, toCents(account.creditLimit));
  const balanceCents = toCents(account.balance);
  const debtCents = balanceCents < 0 ? Math.abs(balanceCents) : 0;
  const surplusCents = balanceCents > 0 ? balanceCents : 0;
  const availableCents = creditLimitCents + balanceCents;
  const utilizationPct =
    creditLimitCents > 0 ? Math.min(100, Math.max(0, (debtCents / creditLimitCents) * 100)) : 0;

  return {
    creditLimitCents,
    balanceCents,
    debtCents,
    surplusCents,
    availableCents,
    utilizationPct,
  };
}

/**
 * Devuelve el monto máximo disponible para gastar/mover desde cualquier cuenta:
 * - Activo (checking/savings/cash): balance actual
 * - Crédito (credit): creditLimit + balance (incluye saldo a favor si existe, P2)
 */
export function getAccountAvailableCents(account: AccountLike): number {
  if (isCreditAccountType(account.type)) {
    return getCreditCardState(account).availableCents;
  }
  return toCents(account.balance);
}
