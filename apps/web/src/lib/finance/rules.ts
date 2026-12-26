import {
  formatCents,
  getCreditCardState,
  isAssetAccountType,
  isCreditAccountType,
  toCents,
  type AccountLike,
} from "./money";

export type FinanceErrorCode =
  | "INSUFFICIENT_FUNDS"
  | "CREDIT_LIMIT_EXCEEDED"
  | "CURRENCY_MISMATCH"
  | "RECONCILED_LOCKED"
  | "INVALID_AMOUNT"
  | "INVALID_ACCOUNT"
  | "SAME_ACCOUNT_TRANSFER"
  | "INVALID_CARD_PAYMENT"
  | "INVALID_LOAN_PAYMENT"
  | "FORBIDDEN";

export interface FinanceWarning {
  code: "BUSINESS_FUND_LOW" | "CARD_OVERPAYMENT_SURPLUS";
  message: string;
  meta?: Record<string, string | number>;
}

export class FinanceRuleError extends Error {
  code: FinanceErrorCode;
  meta?: Record<string, string | number>;

  constructor(code: FinanceErrorCode, message: string, meta?: Record<string, string | number>) {
    super(message);
    this.name = "FinanceRuleError";
    this.code = code;
    this.meta = meta;
  }
}

export function assertPositiveAmount(amountCents: number): void {
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    throw new FinanceRuleError("INVALID_AMOUNT", "El monto debe ser un valor mayor a 0.");
  }
}

/**
 * Valida que una cuenta activo (checking/savings/cash) tenga fondos suficientes.
 * Bloqueo estricto: no se permiten sobregiros sin registrar primero el ingreso o transferencia.
 */
export function assertSufficientFunds(account: AccountLike, amountCents: number): void {
  assertPositiveAmount(amountCents);
  const availableCents = toCents(account.balance);
  const currency = account.currency || "DOP";

  if (amountCents > availableCents) {
    throw new FinanceRuleError(
      "INSUFFICIENT_FUNDS",
      `La cuenta "${account.name}" no posee balance suficiente para este registro (disponible ${formatCents(availableCents, currency)}, requerido ${formatCents(amountCents, currency)}). Registre primero el ingreso o la transferencia hacia esta cuenta.`,
      {
        accountId: account.id,
        accountName: account.name,
        availableCents,
        requiredCents: amountCents,
        shortfallCents: amountCents - availableCents,
      }
    );
  }
}

/**
 * Valida que una tarjeta de crédito tenga disponible suficiente (P2).
 * Disponible = creditLimit + balance (incluye saldo a favor si existe).
 * Si disponible = 3,000 y se intenta registrar un gasto/giro de 5,000 => BLOQUEADO.
 */
export function assertCreditAvailable(card: AccountLike, amountCents: number): void {
  assertPositiveAmount(amountCents);
  const state = getCreditCardState(card);
  const currency = card.currency || "DOP";

  if (amountCents > state.availableCents) {
    throw new FinanceRuleError(
      "CREDIT_LIMIT_EXCEEDED",
      `La tarjeta "${card.name}" no posee balance disponible suficiente para este registro (disponible ${formatCents(state.availableCents, currency)}, requerido ${formatCents(amountCents, currency)}).`,
      {
        accountId: card.id,
        accountName: card.name,
        availableCents: state.availableCents,
        requiredCents: amountCents,
        shortfallCents: amountCents - state.availableCents,
      }
    );
  }
}

/**
 * Valida disponible para cualquier salida de dinero (gasto o cuenta origen de transferencia).
 * - Si es cuenta activo => assertSufficientFunds
 * - Si es tarjeta crédito => assertCreditAvailable (P2)
 */
export function assertAccountHasAvailableForOutflow(account: AccountLike, amountCents: number): void {
  if (isCreditAccountType(account.type)) {
    assertCreditAvailable(account, amountCents);
  } else {
    assertSufficientFunds(account, amountCents);
  }
}

/**
 * Valida que una transferencia no sea hacia la misma cuenta.
 */
export function assertValidTransferAccounts(from: AccountLike, to: AccountLike): void {
  if (from.id === to.id) {
    throw new FinanceRuleError(
      "SAME_ACCOUNT_TRANSFER",
      "La cuenta de origen y la cuenta de destino no pueden ser la misma."
    );
  }
}

/**
 * Valida un pago a tarjeta de crédito (P1 + P2).
 * Permite sobrepagar (no bloquea si monto > deuda): si hay excedente, retorna un warning informativo.
 */
export function validateCardPayment(
  fromAccount: AccountLike,
  cardAccount: AccountLike,
  amountCents: number
): FinanceWarning[] {
  assertValidTransferAccounts(fromAccount, cardAccount);

  if (!isAssetAccountType(fromAccount.type)) {
    throw new FinanceRuleError(
      "INVALID_CARD_PAYMENT",
      `La cuenta de origen "${fromAccount.name}" debe ser una cuenta de efectivo, corriente o ahorros.`
    );
  }

  if (!isCreditAccountType(cardAccount.type)) {
    throw new FinanceRuleError(
      "INVALID_CARD_PAYMENT",
      `La cuenta de destino "${cardAccount.name}" no es una tarjeta de crédito.`
    );
  }

  // Bloqueo estricto si la cuenta origen no tiene suficiente balance
  assertSufficientFunds(fromAccount, amountCents);

  // P2: Sobrepago PERMITIDO — solo se devuelve una nota informativa
  const warnings: FinanceWarning[] = [];
  const cardState = getCreditCardState(cardAccount);
  const currency = cardAccount.currency || fromAccount.currency || "DOP";

  if (amountCents > cardState.debtCents) {
    const resultingSurplusCents = cardState.surplusCents + (amountCents - cardState.debtCents);
    warnings.push({
      code: "CARD_OVERPAYMENT_SURPLUS",
      message: `El pago supera la deuda actual (${formatCents(cardState.debtCents, currency)}). Quedará un saldo a favor de ${formatCents(resultingSurplusCents, currency)} en "${cardAccount.name}".`,
      meta: {
        debtCents: cardState.debtCents,
        resultingSurplusCents,
      },
    });
  }

  return warnings;
}

/**
 * Valida que dos cuentas tengan la misma moneda (o se provea exchangeRate).
 */
export function assertSameCurrency(
  from: AccountLike,
  to: AccountLike,
  exchangeRate?: string | number | null
): void {
  const fromCurr = (from.currency || "DOP").toUpperCase();
  const toCurr = (to.currency || "DOP").toUpperCase();
  const rate = exchangeRate ? Number(exchangeRate) : 0;

  if (fromCurr !== toCurr && (!Number.isFinite(rate) || rate <= 0)) {
    throw new FinanceRuleError(
      "CURRENCY_MISMATCH",
      `Las cuentas tienen monedas distintas (${fromCurr} → ${toCurr}). Use cuentas en la misma moneda o especifique una tasa de cambio válida.`,
      { fromCurrency: fromCurr, toCurrency: toCurr }
    );
  }
}

/**
 * Impide modificar o eliminar transacciones reconciliadas (práctica bancaria de cierre).
 */
export function assertEditable(tx: { status?: string | null; description?: string | null }): void {
  if (tx.status === "reconciled") {
    throw new FinanceRuleError(
      "RECONCILED_LOCKED",
      `La transacción "${tx.description || ""}" está reconciliada y no puede modificarse ni eliminarse. Un administrador debe des-reconciliarla primero.`
    );
  }
}

/**
 * Advertencia NO bloqueante para fondos por negocio (P3).
 * Los fondos por negocio son etiquetas lógicas dentro de cuentas reales; si el fondo
 * del negocio origen no alcanza, se advierte al usuario y se registra la deuda intercompañía.
 */
export function checkBusinessFundWarning(
  businessName: string,
  availableFundCents: number,
  amountCents: number,
  currency: string = "DOP",
  targetBusinessName?: string | null
): FinanceWarning | null {
  if (amountCents > availableFundCents) {
    const shortfallCents = amountCents - availableFundCents;
    const extra = targetBusinessName
      ? ` Se registrará un saldo pendiente entre negocios (${targetBusinessName} debe a ${businessName}).`
      : "";
    return {
      code: "BUSINESS_FUND_LOW",
      message: `Aviso: el fondo disponible de "${businessName}" (${formatCents(availableFundCents, currency)}) es menor que este movimiento (${formatCents(amountCents, currency)}). Faltante estimado: ${formatCents(shortfallCents, currency)}.${extra}`,
      meta: {
        availableFundCents,
        requiredCents: amountCents,
        shortfallCents,
      },
    };
  }
  return null;
}

/**
 * Valida la división de capital + interés en un pago de préstamo.
 */
export function validateLoanPaymentSplit(
  amountCents: number,
  principalCents: number,
  interestCents: number
): void {
  assertPositiveAmount(amountCents);
  if (principalCents < 0 || interestCents < 0) {
    throw new FinanceRuleError(
      "INVALID_LOAN_PAYMENT",
      "Ni el capital ni el interés pueden ser valores negativos."
    );
  }
  if (Math.abs(principalCents + interestCents - amountCents) > 1) {
    throw new FinanceRuleError(
      "INVALID_LOAN_PAYMENT",
      "La suma de capital e interés debe coincidir con el monto total del pago."
    );
  }
}

/**
 * Traduce errores de CHECK constraint de PostgreSQL (código 23514) a FinanceRuleError legible.
 */
export function translatePostgresFinanceError(err: unknown): FinanceRuleError | null {
  const anyErr = err as any;
  const code = anyErr?.code || anyErr?.cause?.code;
  const msg = String(anyErr?.message || anyErr?.cause?.message || "");

  if (code === "23514" || msg.includes("chk_asset_non_negative") || msg.includes("chk_credit_within_limit")) {
    if (msg.includes("chk_credit_within_limit")) {
      return new FinanceRuleError(
        "CREDIT_LIMIT_EXCEEDED",
        "La tarjeta no posee balance disponible suficiente para completar este movimiento."
      );
    }
    return new FinanceRuleError(
      "INSUFFICIENT_FUNDS",
      "La cuenta no posee balance suficiente para completar este movimiento. Registre primero el ingreso o la transferencia."
    );
  }
  return null;
}
