import {
  classifyTransaction,
  type ClassifiableTransaction,
} from "./classify";
import {
  getCreditCardState,
  isAssetAccountType,
  isCreditAccountType,
  toCents,
  type AccountLike,
} from "./money";

export interface LoanLike {
  id: string;
  remainingBalance: string | number | null | undefined;
  currency?: string | null;
  isActive?: boolean | null;
}

export interface BusinessLike {
  id: string;
  name: string;
  currency?: string | null;
}

export interface CurrencyPosition {
  currency: string;
  /** Dinero propio en cuentas checking/savings/cash (NUNCA incluye límite de tarjeta). */
  ownCashCents: number;
  /** Saldo a favor en tarjetas por sobrepagos (P2). */
  cardSurplusCents: number;
  /** Deuda acumulada en tarjetas de crédito. */
  cardDebtCents: number;
  /** Deuda acumulada en préstamos activos. */
  loanDebtCents: number;
  /** Deuda total (tarjetas + préstamos). */
  totalDebtCents: number;
  /** Crédito disponible en tarjetas (informativo, del banco). */
  availableCreditCents: number;
  /** Límite total otorgado en tarjetas (informativo, del banco). */
  totalCreditLimitCents: number;
  /** Cuentas por cobrar (ingresos pendientes). */
  receivablesCents: number;
  receivablesCount: number;
  overdueReceivablesCents: number;
  overdueReceivablesCount: number;
  /** Cuentas por pagar (egresos pendientes). */
  payablesCents: number;
  payablesCount: number;
  overduePayablesCents: number;
  overduePayablesCount: number;
  /** Patrimonio neto = Dinero propio + Saldo a favor tarjetas + Por cobrar - Deudas - Por pagar. */
  netWorthCents: number;
}

export interface HouseholdPosition {
  primaryCurrency: string;
  primary: CurrencyPosition;
  byCurrency: Record<string, CurrencyPosition>;
  currencies: string[];
}

export interface PeriodSummary {
  currency: string;
  pnlIncomeCents: number;
  pnlExpenseCents: number;
  pnlNetCents: number;
  cashInCents: number;
  cashOutCents: number;
  netCashFlowCents: number;
  debtPaymentsCents: number;
  cardPaymentsCents: number;
  loanPrincipalPaidCents: number;
  loanInterestPaidCents: number;
  incomeCount: number;
  expenseCount: number;
  debtPaymentCount: number;
}

export interface PeriodMetrics {
  primaryCurrency: string;
  primary: PeriodSummary;
  byCurrency: Record<string, PeriodSummary>;
}

export interface IntercompanyDebt {
  fromBusinessId: string;
  fromName: string;
  toBusinessId: string;
  toName: string;
  currency: string;
  amountCents: number;
}

export interface BusinessFundSummary {
  businessId: string;
  name: string;
  currency: string;
  pnlIncomeCents: number;
  pnlExpenseCents: number;
  pnlNetCents: number;
  pendingIncomeCents: number;
  pendingExpenseCents: number;
  fundedInCents: number;
  fundedOutCents: number;
  /** Balance real de caja/fondo asignado a este negocio. */
  availableFundCents: number;
  /** Positivo: otros negocios le deben a este. Negativo: este negocio debe a otros. */
  intercompanyNetCents: number;
  intercompanyCounterparties: Array<{
    businessId: string;
    name: string;
    netCents: number;
  }>;
}

function emptyPosition(currency: string): CurrencyPosition {
  return {
    currency,
    ownCashCents: 0,
    cardSurplusCents: 0,
    cardDebtCents: 0,
    loanDebtCents: 0,
    totalDebtCents: 0,
    availableCreditCents: 0,
    totalCreditLimitCents: 0,
    receivablesCents: 0,
    receivablesCount: 0,
    overdueReceivablesCents: 0,
    overdueReceivablesCount: 0,
    payablesCents: 0,
    payablesCount: 0,
    overduePayablesCents: 0,
    overduePayablesCount: 0,
    netWorthCents: 0,
  };
}

function emptyPeriodSummary(currency: string): PeriodSummary {
  return {
    currency,
    pnlIncomeCents: 0,
    pnlExpenseCents: 0,
    pnlNetCents: 0,
    cashInCents: 0,
    cashOutCents: 0,
    netCashFlowCents: 0,
    debtPaymentsCents: 0,
    cardPaymentsCents: 0,
    loanPrincipalPaidCents: 0,
    loanInterestPaidCents: 0,
    incomeCount: 0,
    expenseCount: 0,
    debtPaymentCount: 0,
  };
}

export function buildAccountsMap(accounts: AccountLike[]): Map<string, AccountLike> {
  const map = new Map<string, AccountLike>();
  for (const acc of accounts) {
    map.set(acc.id, acc);
  }
  return map;
}

/**
 * Calcula la posición financiera consolidada del hogar, agrupada por moneda (nunca mezcla DOP/USD).
 * El límite de tarjeta de crédito NUNCA se suma al dinero propio.
 */
export function computeHouseholdPosition(
  accounts: AccountLike[],
  loans: LoanLike[] = [],
  transactions: ClassifiableTransaction[] = [],
  defaultCurrency: string = "DOP",
  now: Date = new Date()
): HouseholdPosition {
  const primaryCurrency = (defaultCurrency || "DOP").toUpperCase();
  const byCurrency: Record<string, CurrencyPosition> = {
    [primaryCurrency]: emptyPosition(primaryCurrency),
  };

  const ensure = (code?: string | null): CurrencyPosition => {
    const c = (code || primaryCurrency).toUpperCase();
    if (!byCurrency[c]) byCurrency[c] = emptyPosition(c);
    return byCurrency[c];
  };

  // 1. Cuentas (Activos y Tarjetas)
  for (const acc of accounts) {
    const pos = ensure(acc.currency);
    if (isCreditAccountType(acc.type)) {
      const card = getCreditCardState(acc);
      pos.cardDebtCents += card.debtCents;
      pos.cardSurplusCents += card.surplusCents;
      pos.availableCreditCents += card.availableCents;
      pos.totalCreditLimitCents += card.creditLimitCents;
    } else if (isAssetAccountType(acc.type)) {
      pos.ownCashCents += toCents(acc.balance);
    }
  }

  // 2. Préstamos activos
  for (const loan of loans) {
    if (loan.isActive === false) continue;
    const rem = Math.max(0, toCents(loan.remainingBalance));
    if (rem <= 0) continue;
    const pos = ensure(loan.currency);
    pos.loanDebtCents += rem;
  }

  // 3. Por Cobrar y Por Pagar (transacciones pendientes)
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  for (const tx of transactions) {
    if (tx.status !== "pending") continue;
    const amt = Math.abs(toCents(tx.amount));
    if (amt <= 0) continue;
    const pos = ensure(tx.currency);
    const dueMs = tx.dueDate ? new Date(tx.dueDate).getTime() : NaN;
    const isOverdue = !Number.isNaN(dueMs) && dueMs < todayStart;

    if (tx.type === "income") {
      pos.receivablesCents += amt;
      pos.receivablesCount += 1;
      if (isOverdue) {
        pos.overdueReceivablesCents += amt;
        pos.overdueReceivablesCount += 1;
      }
    } else if (tx.type === "expense") {
      pos.payablesCents += amt;
      pos.payablesCount += 1;
      if (isOverdue) {
        pos.overduePayablesCents += amt;
        pos.overduePayablesCount += 1;
      }
    }
  }

  // 4. Totales derivados por moneda
  for (const pos of Object.values(byCurrency)) {
    pos.totalDebtCents = pos.cardDebtCents + pos.loanDebtCents;
    pos.netWorthCents =
      pos.ownCashCents +
      pos.cardSurplusCents +
      pos.receivablesCents -
      pos.totalDebtCents -
      pos.payablesCents;
  }

  return {
    primaryCurrency,
    primary: byCurrency[primaryCurrency],
    byCurrency,
    currencies: Object.keys(byCurrency),
  };
}

/**
 * Calcula Estado de Resultados (P&L) y Flujo de Caja de un conjunto de transacciones
 * usando la clasificación única `classifyTransaction`, agrupados por moneda.
 */
export function computePeriodMetrics(
  transactions: ClassifiableTransaction[],
  accountsById: Map<string, AccountLike> | Record<string, AccountLike>,
  defaultCurrency: string = "DOP"
): PeriodMetrics {
  const primaryCurrency = (defaultCurrency || "DOP").toUpperCase();
  const byCurrency: Record<string, PeriodSummary> = {
    [primaryCurrency]: emptyPeriodSummary(primaryCurrency),
  };

  const ensure = (code?: string | null): PeriodSummary => {
    const c = (code || primaryCurrency).toUpperCase();
    if (!byCurrency[c]) byCurrency[c] = emptyPeriodSummary(c);
    return byCurrency[c];
  };

  for (const tx of transactions) {
    if (tx.status === "pending") continue;
    const summary = ensure(tx.currency);
    const cls = classifyTransaction(tx, accountsById);

    summary.pnlIncomeCents += cls.pnlIncomeCents;
    summary.pnlExpenseCents += cls.pnlExpenseCents;
    summary.cashInCents += cls.cashInCents;
    summary.cashOutCents += cls.cashOutCents;

    if (cls.nature === "income") {
      summary.incomeCount += 1;
    } else if (cls.nature === "expense") {
      summary.expenseCount += 1;
    } else if (cls.nature === "debt_payment") {
      summary.debtPaymentCount += 1;
      summary.debtPaymentsCents += cls.principalPaidCents;
      if ((tx.conceptType || "") === "loan_payment") {
        summary.loanPrincipalPaidCents += cls.principalPaidCents;
        summary.loanInterestPaidCents += cls.interestPaidCents;
      } else {
        summary.cardPaymentsCents += cls.principalPaidCents;
      }
    }
  }

  for (const s of Object.values(byCurrency)) {
    s.pnlNetCents = s.pnlIncomeCents - s.pnlExpenseCents;
    s.netCashFlowCents = s.cashInCents - s.cashOutCents;
  }

  return {
    primaryCurrency,
    primary: byCurrency[primaryCurrency],
    byCurrency,
  };
}

/**
 * Calcula Fondos por Negocio y Cuentas entre Negocios (Intercompany) usando EXCLUSIVAMENTE
 * businessId y fundingBusinessId (sin coincidencia por nombre, corrige D10).
 *
 * Regla de trazabilidad:
 * - Si un negocio (ej. B) registra un gasto pagado con fondos de otro (ej. Copias via fundingBusinessId):
 *   - El P&L del gasto afecta a B (dueño del gasto).
 *   - El fondo disponible baja en Copias (quien puso el dinero).
 *   - Se registra deuda entre negocios: "B le debe a Copias".
 * - Una liquidación `intercompany` con fundingBusinessId = deudor (B) y businessId = acreedor (Copias)
 *   baja el fondo de B, sube el fondo de Copias y salda la deuda entre ambos.
 */
export function computeBusinessFunds(
  businesses: BusinessLike[],
  transactions: ClassifiableTransaction[],
  accountsById: Map<string, AccountLike> | Record<string, AccountLike>
): {
  byBusinessId: Record<string, BusinessFundSummary>;
  intercompanyDebts: IntercompanyDebt[];
} {
  const byBusinessId: Record<string, BusinessFundSummary> = {};
  const bizNameMap = new Map<string, string>();

  for (const b of businesses) {
    bizNameMap.set(b.id, b.name);
    byBusinessId[b.id] = {
      businessId: b.id,
      name: b.name,
      currency: (b.currency || "DOP").toUpperCase(),
      pnlIncomeCents: 0,
      pnlExpenseCents: 0,
      pnlNetCents: 0,
      pendingIncomeCents: 0,
      pendingExpenseCents: 0,
      fundedInCents: 0,
      fundedOutCents: 0,
      availableFundCents: 0,
      intercompanyNetCents: 0,
      intercompanyCounterparties: [],
    };
  }

  const getAcc = (id?: string | null): AccountLike | undefined => {
    if (!id) return undefined;
    return accountsById instanceof Map ? accountsById.get(id) : accountsById[id];
  };

  // pairKey: "debtorId::creditorId::currency" -> net cents debtor owes creditor
  const pairLedger = new Map<string, number>();
  const addDebt = (debtorId: string, creditorId: string, currency: string, amountCents: number) => {
    if (debtorId === creditorId || amountCents <= 0) return;
    if (!byBusinessId[debtorId] || !byBusinessId[creditorId]) return;
    const [a, b] = debtorId < creditorId ? [debtorId, creditorId] : [creditorId, debtorId];
    const sign = debtorId === a ? 1 : -1; // positive means `a` owes `b`
    const key = `${a}::${b}::${currency.toUpperCase()}`;
    pairLedger.set(key, (pairLedger.get(key) || 0) + sign * amountCents);
  };

  for (const tx of transactions) {
    const ownerBizId = tx.businessId || null;
    const fromAcc = getAcc(tx.accountId);
    const effectiveFundingBizId = tx.fundingBusinessId || fromAcc?.businessId || ownerBizId;
    const amtCents = Math.abs(toCents(tx.amount));
    const curr = (tx.currency || "DOP").toUpperCase();

    if (!ownerBizId && !effectiveFundingBizId) continue;

    const cls = classifyTransaction(tx, accountsById);

    // 1. Pendientes (por cobrar / por pagar) atribuidos al dueño del negocio
    if (cls.isPending) {
      if (ownerBizId && byBusinessId[ownerBizId]) {
        if (tx.type === "income") {
          byBusinessId[ownerBizId].pendingIncomeCents += amtCents;
        } else if (tx.type === "expense") {
          byBusinessId[ownerBizId].pendingExpenseCents += amtCents;
        }
      }
      continue;
    }

    // 2. Liquidación entre negocios: fundingBusinessId (quien paga/salda) -> businessId (quien recibe)
    if (cls.nature === "intercompany") {
      if (ownerBizId && effectiveFundingBizId && ownerBizId !== effectiveFundingBizId) {
        if (byBusinessId[effectiveFundingBizId]) {
          byBusinessId[effectiveFundingBizId].fundedOutCents += amtCents;
        }
        if (byBusinessId[ownerBizId]) {
          byBusinessId[ownerBizId].fundedInCents += amtCents;
        }
        // Reduce la deuda de effectiveFundingBizId hacia ownerBizId (equivale a sumar deuda inversa)
        addDebt(ownerBizId, effectiveFundingBizId, curr, amtCents);
      }
      continue;
    }

    // 3. P&L del negocio dueño (no depende de qué negocio puso el efectivo)
    if (ownerBizId && byBusinessId[ownerBizId]) {
      byBusinessId[ownerBizId].pnlIncomeCents += cls.pnlIncomeCents;
      byBusinessId[ownerBizId].pnlExpenseCents += cls.pnlExpenseCents;
    }

    // 4. Movimiento del fondo de caja real
    if (cls.nature === "income") {
      if (ownerBizId && byBusinessId[ownerBizId]) {
        byBusinessId[ownerBizId].fundedInCents += amtCents;
      }
    } else if (
      cls.nature === "expense" ||
      (cls.nature === "debt_payment" && (tx.type === "expense" || tx.type === "transfer"))
    ) {
      if (effectiveFundingBizId && byBusinessId[effectiveFundingBizId]) {
        byBusinessId[effectiveFundingBizId].fundedOutCents += amtCents;
      }
      // Trazabilidad entre negocios: el gasto pertenece a `ownerBizId`, pero lo pagó `effectiveFundingBizId`
      if (ownerBizId && effectiveFundingBizId && ownerBizId !== effectiveFundingBizId) {
        addDebt(ownerBizId, effectiveFundingBizId, curr, amtCents);
      }
    }
  }

  // 5. Consolidar deudas netas entre negocios
  const intercompanyDebts: IntercompanyDebt[] = [];
  for (const [key, net] of pairLedger.entries()) {
    if (net === 0) continue;
    const [a, b, currency] = key.split("::");
    const fromId = net > 0 ? a : b;
    const toId = net > 0 ? b : a;
    const amountCents = Math.abs(net);

    intercompanyDebts.push({
      fromBusinessId: fromId,
      fromName: bizNameMap.get(fromId) || fromId,
      toBusinessId: toId,
      toName: bizNameMap.get(toId) || toId,
      currency,
      amountCents,
    });

    if (byBusinessId[fromId]) {
      byBusinessId[fromId].intercompanyNetCents -= amountCents;
      byBusinessId[fromId].intercompanyCounterparties.push({
        businessId: toId,
        name: bizNameMap.get(toId) || toId,
        netCents: -amountCents,
      });
    }
    if (byBusinessId[toId]) {
      byBusinessId[toId].intercompanyNetCents += amountCents;
      byBusinessId[toId].intercompanyCounterparties.push({
        businessId: fromId,
        name: bizNameMap.get(fromId) || fromId,
        netCents: amountCents,
      });
    }
  }

  for (const s of Object.values(byBusinessId)) {
    s.pnlNetCents = s.pnlIncomeCents - s.pnlExpenseCents;
    s.availableFundCents = s.fundedInCents - s.fundedOutCents;
  }

  return { byBusinessId, intercompanyDebts };
}
