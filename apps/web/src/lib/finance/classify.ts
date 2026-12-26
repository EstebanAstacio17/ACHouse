import { isAssetAccountType, isCreditAccountType, toCents, type AccountLike } from "./money";

export type TxNature =
  | "income"
  | "expense"
  | "debt_payment"
  | "financing_in"
  | "internal_transfer"
  | "intercompany"
  | "adjustment";

export interface ClassifiableTransaction {
  id?: string;
  type: "income" | "expense" | "transfer" | string;
  amount: string | number;
  status?: "pending" | "cleared" | "reconciled" | string | null;
  accountId: string;
  toAccountId?: string | null;
  conceptType?: string | null;
  costBreakdown?: unknown;
  description?: string | null;
  currency?: string | null;
  businessId?: string | null;
  fundingBusinessId?: string | null;
  loanId?: string | null;
  dueDate?: Date | string | null;
  counterparty?: string | null;
}

export interface TxClassification {
  nature: TxNature;
  label: string;
  /** Centavos que cuentan como ingreso en el Estado de Resultados (P&L). */
  pnlIncomeCents: number;
  /** Centavos que cuentan como gasto en el Estado de Resultados (P&L). */
  pnlExpenseCents: number;
  /** Centavos que ENTRAN al efectivo/cuentas activo propias (Flujo de Caja). */
  cashInCents: number;
  /** Centavos que SALEN del efectivo/cuentas activo propias (Flujo de Caja). */
  cashOutCents: number;
  /** Capital abonado a deuda (tarjeta o préstamo). */
  principalPaidCents: number;
  /** Interés pagado (para préstamos, también incluido en pnlExpenseCents). */
  interestPaidCents: number;
  isPending: boolean;
}

export const NEUTRAL_CONCEPT_TYPES = new Set([
  "opening_balance",
  "balance_adjustment",
  "intercompany",
]);

function extractLoanSplitCents(tx: ClassifiableTransaction, amountCents: number): {
  principalCents: number;
  interestCents: number;
} {
  const cb = tx.costBreakdown as Record<string, any> | null | undefined;
  if (cb && typeof cb === "object") {
    const hasPrincipal = cb.principal !== undefined && cb.principal !== null;
    const hasInterest = cb.interest !== undefined && cb.interest !== null;
    if (hasPrincipal || hasInterest) {
      const p = hasPrincipal ? Math.max(0, toCents(cb.principal)) : 0;
      const i = hasInterest ? Math.max(0, toCents(cb.interest)) : 0;
      if (p + i > 0) {
        return {
          principalCents: p,
          interestCents: i,
        };
      }
    }
  }
  // Sin desglose explícito (registros heredados): todo el abono reduce capital
  return { principalCents: amountCents, interestCents: 0 };
}

/**
 * Clasificador ÚNICO contable para toda la plataforma (Dashboard, Cuentas, Préstamos,
 * Reportes, Negocios, Integrantes y Transacciones).
 *
 * Implementa P1:
 * - Las compras en tarjeta (expense en cuenta credit) SÍ son gasto P&L inmediato (cashOut = 0).
 * - Los pagos a tarjeta (transfer hacia cuenta credit / conceptType = card_payment)
 *   son salida de caja (cashOut = amount) y pago de deuda, pero NO duplican el gasto (pnlExpense = 0).
 * - En cuotas de préstamo, el pago total sale de caja (cashOut = amount), solo el interés es gasto P&L,
 *   y el capital reduce la deuda del préstamo.
 */
export function classifyTransaction(
  tx: ClassifiableTransaction,
  accountsById?: Map<string, AccountLike> | Record<string, AccountLike>
): TxClassification {
  const amountCents = Math.abs(toCents(tx.amount));
  const isPending = tx.status === "pending";
  const concept = (tx.conceptType || "").toLowerCase().trim();

  const getAcc = (id?: string | null): AccountLike | undefined => {
    if (!id || !accountsById) return undefined;
    if (accountsById instanceof Map) return accountsById.get(id);
    return accountsById[id];
  };

  const fromAcc = getAcc(tx.accountId);
  const toAcc = getAcc(tx.toAccountId);

  const fromIsCredit = isCreditAccountType(fromAcc?.type);
  const toIsCredit = isCreditAccountType(toAcc?.type);
  const fromIsAsset = fromAcc ? isAssetAccountType(fromAcc.type) : !fromIsCredit;
  const toIsAsset = toAcc ? isAssetAccountType(toAcc.type) : !toIsCredit;

  // 1. Saldos iniciales y ajustes manuales -> neutros en P&L y Flujo de Caja
  if (concept === "opening_balance" || concept === "balance_adjustment") {
    return {
      nature: "adjustment",
      label: concept === "opening_balance" ? "Saldo Inicial" : "Ajuste Contable",
      pnlIncomeCents: 0,
      pnlExpenseCents: 0,
      cashInCents: 0,
      cashOutCents: 0,
      principalPaidCents: 0,
      interestPaidCents: 0,
      isPending,
    };
  }

  // 2. Liquidaciones entre negocios -> neutras en P&L y Flujo consolidado del hogar
  if (concept === "intercompany") {
    return {
      nature: "intercompany",
      label: "Liquidación entre Negocios",
      pnlIncomeCents: 0,
      pnlExpenseCents: 0,
      cashInCents: 0,
      cashOutCents: 0,
      principalPaidCents: 0,
      interestPaidCents: 0,
      isPending,
    };
  }

  // 3. Desembolso de préstamo -> financiamiento (no es ingreso P&L, sí entra a caja)
  if (concept === "loan_disbursement") {
    return {
      nature: "financing_in",
      label: "Desembolso de Préstamo",
      pnlIncomeCents: 0,
      pnlExpenseCents: 0,
      cashInCents: !isPending && fromIsAsset ? amountCents : 0,
      cashOutCents: 0,
      principalPaidCents: 0,
      interestPaidCents: 0,
      isPending,
    };
  }

  // 4. Pago de tarjeta de crédito (P1: salida de caja + pago de deuda, NO gasto P&L)
  const isCardPayment =
    concept === "card_payment" ||
    (tx.type === "transfer" && !fromIsCredit && toIsCredit);

  if (isCardPayment) {
    return {
      nature: "debt_payment",
      label: "Pago de Tarjeta",
      pnlIncomeCents: 0,
      pnlExpenseCents: 0,
      cashInCents: 0,
      cashOutCents: !isPending && fromIsAsset ? amountCents : 0,
      principalPaidCents: isPending ? 0 : amountCents,
      interestPaidCents: 0,
      isPending,
    };
  }

  // 5. Pago de préstamo (capital reduce deuda, solo interés es gasto P&L)
  if (concept === "loan_payment") {
    const { principalCents, interestCents } = extractLoanSplitCents(tx, amountCents);
    return {
      nature: "debt_payment",
      label: "Pago de Préstamo",
      pnlIncomeCents: 0,
      pnlExpenseCents: isPending ? 0 : interestCents,
      cashInCents: 0,
      cashOutCents: !isPending && fromIsAsset ? amountCents : 0,
      principalPaidCents: isPending ? 0 : principalCents,
      interestPaidCents: isPending ? 0 : interestCents,
      isPending,
    };
  }

  // 6. Avance de efectivo desde tarjeta hacia cuenta activo
  if (concept === "cash_advance" || (tx.type === "transfer" && fromIsCredit && toIsAsset)) {
    return {
      nature: "financing_in",
      label: "Avance de Tarjeta",
      pnlIncomeCents: 0,
      pnlExpenseCents: 0,
      cashInCents: !isPending && toIsAsset ? amountCents : 0,
      cashOutCents: 0,
      principalPaidCents: 0,
      interestPaidCents: 0,
      isPending,
    };
  }

  // 7. Transferencias internas entre cuentas
  if (tx.type === "transfer") {
    return {
      nature: "internal_transfer",
      label: "Transferencia Interna",
      pnlIncomeCents: 0,
      pnlExpenseCents: 0,
      cashInCents: 0,
      cashOutCents: 0,
      principalPaidCents: 0,
      interestPaidCents: 0,
      isPending,
    };
  }

  // 8. Ingreso (o reembolso)
  if (tx.type === "income") {
    const isRefund = concept === "refund";
    return {
      nature: "income",
      label: isRefund ? "Reembolso" : "Ingreso",
      pnlIncomeCents: isPending ? 0 : amountCents,
      pnlExpenseCents: 0,
      cashInCents: !isPending && fromIsAsset ? amountCents : 0,
      cashOutCents: 0,
      principalPaidCents: 0,
      interestPaidCents: 0,
      isPending,
    };
  }

  // 9. Egreso / Gasto (en cuenta activo sale de caja; en tarjeta aumenta deuda y no sale de caja aún)
  return {
    nature: "expense",
    label: fromIsCredit ? "Consumo en Tarjeta" : "Gasto",
    pnlIncomeCents: 0,
    pnlExpenseCents: isPending ? 0 : amountCents,
    cashInCents: 0,
    cashOutCents: !isPending && fromIsAsset ? amountCents : 0,
    principalPaidCents: 0,
    interestPaidCents: 0,
    isPending,
  };
}

/**
 * Determina el efecto con signo (+/-) sobre una cuenta específica en centavos.
 */
export function getSignedAmountForAccount(
  tx: ClassifiableTransaction,
  accountId: string
): number {
  const amt = Math.abs(toCents(tx.amount));
  if (tx.type === "income") {
    return tx.accountId === accountId ? amt : 0;
  }
  if (tx.type === "expense") {
    return tx.accountId === accountId ? -amt : 0;
  }
  if (tx.type === "transfer") {
    let delta = 0;
    if (tx.accountId === accountId) delta -= amt;
    if (tx.toAccountId === accountId) delta += amt;
    return delta;
  }
  return 0;
}

/**
 * Calcula los deltas contables que produce una transacción sobre sus cuentas.
 */
export function calculateAccountDeltas(tx: {
  type: "income" | "expense" | "transfer";
  amount: string | number;
  accountId: string;
  toAccountId?: string | null;
}): Array<{ accountId: string; deltaCents: number }> {
  const amtCents = Math.abs(toCents(tx.amount));
  if (amtCents <= 0) return [];

  if (tx.type === "income") {
    return [{ accountId: tx.accountId, deltaCents: amtCents }];
  }
  if (tx.type === "expense") {
    return [{ accountId: tx.accountId, deltaCents: -amtCents }];
  }
  if (tx.type === "transfer") {
    const out: Array<{ accountId: string; deltaCents: number }> = [
      { accountId: tx.accountId, deltaCents: -amtCents },
    ];
    if (tx.toAccountId) {
      out.push({ accountId: tx.toAccountId, deltaCents: amtCents });
    }
    return out;
  }
  return [];
}
