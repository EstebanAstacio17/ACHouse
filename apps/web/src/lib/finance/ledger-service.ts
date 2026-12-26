import "server-only";
import { db } from "@achouse/db";
import {
  accounts,
  businesses,
  categories,
  householdMembers,
  loanPayments,
  loans,
  transactions,
} from "@achouse/db/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { createId } from "@paralleldrive/cuid2";
import type { TenantContext } from "@/lib/tenant";
import { buildAuditEntry, buildBalanceAdjustment } from "@/lib/ledger";
import { calculateAccountDeltas } from "./classify";
import { fromCents, isCreditAccountType, toCents } from "./money";
import { buildAccountsMap, computeBusinessFunds } from "./metrics";
import {
  assertAccountHasAvailableForOutflow,
  assertEditable,
  assertPositiveAmount,
  assertSameCurrency,
  assertValidTransferAccounts,
  checkBusinessFundWarning,
  FinanceRuleError,
  translatePostgresFinanceError,
  validateCardPayment,
  type FinanceWarning,
} from "./rules";

export type PostTxInput = {
  id?: string;
  accountId: string;
  toAccountId?: string | null;
  categoryId?: string | null;
  memberId?: string | null;
  businessId?: string | null;
  fundingBusinessId?: string | null;
  projectId?: string | null;
  type: "income" | "expense" | "transfer";
  amount: string | number;
  currency?: string | null;
  exchangeRate?: string | number | null;
  description: string;
  date: string | Date;
  dueDate?: string | Date | null;
  counterparty?: string | null;
  referenceNo?: string | null;
  attachmentUrl?: string | null;
  isRecurring?: boolean;
  recurringConfig?: any;
  status?: "pending" | "cleared" | "reconciled";
  conceptType?: string | null;
  costBreakdown?: Record<string, any> | null;
  quoteId?: string | null;
  loanId?: string | null;
  relatedTransactionId?: string | null;
  /** Permite saltar validación de fondos SOLO en ajustes/saldos iniciales internos del sistema. */
  skipFundsCheck?: boolean;
};

export type LedgerResult<T = any> =
  | { success: true; transaction: T; warnings: FinanceWarning[] }
  | { success: false; code: string; error: string; meta?: Record<string, string | number> };

function toErrorResult(err: unknown): {
  success: false;
  code: string;
  error: string;
  meta?: Record<string, string | number>;
} {
  if (err instanceof FinanceRuleError) {
    return {
      success: false,
      code: err.code,
      error: err.message,
      meta: err.meta,
    };
  }
  const pgTranslated = translatePostgresFinanceError(err);
  if (pgTranslated) {
    return {
      success: false,
      code: pgTranslated.code,
      error: pgTranslated.message,
      meta: pgTranslated.meta,
    };
  }
  console.error("[ledger-service]", err);
  return {
    success: false,
    code: "INTERNAL_ERROR",
    error: (err as any)?.message || "Error contable al procesar la transacción.",
  };
}

/**
 * Calcula advertencias de fondos de negocio (P3 - NO bloqueante).
 */
async function evaluateBusinessFundWarnings(
  householdId: string,
  input: {
    type: "income" | "expense" | "transfer";
    status: string;
    amountCents: number;
    currency: string;
    ownerBusinessId: string | null;
    fundingBusinessId: string | null;
    conceptType: string | null;
  }
): Promise<FinanceWarning[]> {
  if (input.status === "pending") return [];
  if (!input.fundingBusinessId) return [];
  const shouldCheck =
    input.type === "expense" ||
    input.conceptType === "card_payment" ||
    input.conceptType === "loan_payment" ||
    input.conceptType === "intercompany";
  if (!shouldCheck) return [];

  try {
    const [bizList, allAccs, allTxs] = await Promise.all([
      db.query.businesses.findMany({
        where: and(eq(businesses.householdId, householdId), isNull(businesses.deletedAt)),
      }),
      db.query.accounts.findMany({
        where: and(eq(accounts.householdId, householdId), isNull(accounts.deletedAt)),
      }),
      db.query.transactions.findMany({
        where: and(eq(transactions.householdId, householdId), isNull(transactions.deletedAt)),
      }),
    ]);

    const accMap = buildAccountsMap(allAccs);
    const { byBusinessId } = computeBusinessFunds(bizList, allTxs, accMap);
    const fundingSummary = byBusinessId[input.fundingBusinessId];
    if (!fundingSummary) return [];

    const targetBiz = input.ownerBusinessId ? byBusinessId[input.ownerBusinessId] : null;
    const isIntercompany =
      input.ownerBusinessId && input.ownerBusinessId !== input.fundingBusinessId;

    const warning = checkBusinessFundWarning(
      fundingSummary.name,
      fundingSummary.availableFundCents,
      input.amountCents,
      input.currency,
      isIntercompany ? targetBiz?.name || null : null
    );
    return warning ? [warning] : [];
  } catch (err) {
    console.warn("[ledger-service] Warning checking business fund:", err);
    return [];
  }
}

/**
 * Normaliza y valida referencias de negocio/categoría/miembro dentro del hogar.
 * No realiza fallback silencioso de cuenta (corrige D14).
 */
async function resolveScopedEntities(
  householdId: string,
  input: PostTxInput,
  defaultMemberId: string | null
) {
  const fromAcc = await db.query.accounts.findFirst({
    where: and(
      eq(accounts.id, input.accountId),
      eq(accounts.householdId, householdId),
      isNull(accounts.deletedAt)
    ),
  });

  if (!fromAcc) {
    throw new FinanceRuleError(
      "INVALID_ACCOUNT",
      "La cuenta seleccionada no existe o no pertenece a este hogar."
    );
  }

  let toAcc: typeof fromAcc | null = null;
  if (input.type === "transfer") {
    if (!input.toAccountId) {
      throw new FinanceRuleError(
        "INVALID_ACCOUNT",
        "Debes seleccionar una cuenta de destino para la transferencia."
      );
    }
    toAcc =
      (await db.query.accounts.findFirst({
        where: and(
          eq(accounts.id, input.toAccountId),
          eq(accounts.householdId, householdId),
          isNull(accounts.deletedAt)
        ),
      })) || null;
    if (!toAcc) {
      throw new FinanceRuleError(
        "INVALID_ACCOUNT",
        "La cuenta de destino no existe o no pertenece a este hogar."
      );
    }
  }

  // Categoría (validada por hogar)
  let categoryId: string | null = input.categoryId || null;
  if (categoryId) {
    const cat = await db.query.categories.findFirst({
      where: and(
        eq(categories.id, categoryId),
        eq(categories.householdId, householdId),
        isNull(categories.deletedAt)
      ),
    });
    if (!cat) categoryId = null;
  }

  // Negocio dueño (validado por hogar)
  let businessId: string | null = input.businessId || null;
  if (businessId) {
    const biz = await db.query.businesses.findFirst({
      where: and(
        eq(businesses.id, businessId),
        eq(businesses.householdId, householdId),
        isNull(businesses.deletedAt)
      ),
    });
    if (!biz) businessId = null;
  }

  // Negocio financiador (si no se especifica, hereda de la cuenta dedicada si existe, o del negocio dueño)
  let fundingBusinessId: string | null = input.fundingBusinessId || null;
  if (fundingBusinessId) {
    const fBiz = await db.query.businesses.findFirst({
      where: and(
        eq(businesses.id, fundingBusinessId),
        eq(businesses.householdId, householdId),
        isNull(businesses.deletedAt)
      ),
    });
    if (!fBiz) fundingBusinessId = null;
  } else if (fromAcc.businessId) {
    fundingBusinessId = fromAcc.businessId;
  } else if (businessId) {
    fundingBusinessId = businessId;
  }

  // Integrante
  let memberId: string | null = input.memberId || defaultMemberId || null;
  if (memberId) {
    const mem = await db.query.householdMembers.findFirst({
      where: and(
        eq(householdMembers.id, memberId),
        eq(householdMembers.householdId, householdId)
      ),
    });
    if (!mem) memberId = defaultMemberId || null;
  }

  return { fromAcc, toAcc, categoryId, businessId, fundingBusinessId, memberId };
}

/**
 * Puerta ÚNICA para registrar transacciones contables de forma atómica.
 * Valida balances (P2), clasifica pagos de tarjeta (P1), advierte sobre fondos de negocio (P3)
 * y actualiza saldos + availableCredit + auditoría en un único db.batch().
 */
export async function postTransaction(
  ctx: TenantContext,
  input: PostTxInput,
  extraBatchStatements: any[] = []
): Promise<LedgerResult> {
  try {
    const amountCents = toCents(input.amount);
    assertPositiveAmount(amountCents);
    const status = input.status || "cleared";

    const { fromAcc, toAcc, categoryId, businessId, fundingBusinessId, memberId } =
      await resolveScopedEntities(ctx.householdId, input, ctx.member?.id || null);

    let conceptType = input.conceptType || null;
    const warnings: FinanceWarning[] = [];

    // Validaciones de cuentas y disponible (solo cuando afecta saldos reales, no pending)
    if (input.type === "transfer" && toAcc) {
      assertValidTransferAccounts(fromAcc, toAcc);
      assertSameCurrency(fromAcc, toAcc, input.exchangeRate);

      // Auto-clasificar transferencia hacia tarjeta como card_payment (P1)
      if (!isCreditAccountType(fromAcc.type) && isCreditAccountType(toAcc.type)) {
        conceptType = conceptType || "card_payment";
        if (status !== "pending" && !input.skipFundsCheck) {
          warnings.push(...validateCardPayment(fromAcc, toAcc, amountCents));
        }
      } else if (isCreditAccountType(fromAcc.type) && !isCreditAccountType(toAcc.type)) {
        // Avance de efectivo desde tarjeta -> valida crédito disponible (P2)
        conceptType = conceptType || "cash_advance";
        if (status !== "pending" && !input.skipFundsCheck) {
          assertAccountHasAvailableForOutflow(fromAcc, amountCents);
        }
      } else {
        if (status !== "pending" && !input.skipFundsCheck) {
          assertAccountHasAvailableForOutflow(fromAcc, amountCents);
        }
      }
    } else if (input.type === "expense") {
      if (status !== "pending" && !input.skipFundsCheck) {
        assertAccountHasAvailableForOutflow(fromAcc, amountCents);
      }
    }

    const currency = (fromAcc.currency || input.currency || "DOP").toUpperCase();

    // P3: advertencias no bloqueantes sobre fondo de negocio
    const bizWarnings = await evaluateBusinessFundWarnings(ctx.householdId, {
      type: input.type,
      status,
      amountCents,
      currency,
      ownerBusinessId: businessId,
      fundingBusinessId,
      conceptType,
    });
    warnings.push(...bizWarnings);

    const newTxId = input.id || createId();
    const amountStr = fromCents(amountCents);
    const txDate = input.date instanceof Date ? input.date : new Date(input.date);
    const txDueDate = input.dueDate
      ? input.dueDate instanceof Date
        ? input.dueDate
        : new Date(input.dueDate)
      : null;

    const batchStatements: any[] = [
      db
        .insert(transactions)
        .values({
          id: newTxId,
          householdId: ctx.householdId,
          accountId: fromAcc.id,
          toAccountId: input.type === "transfer" && toAcc ? toAcc.id : null,
          categoryId,
          memberId,
          businessId,
          fundingBusinessId,
          projectId: input.projectId || null,
          type: input.type,
          amount: amountStr,
          currency,
          exchangeRate: input.exchangeRate ? String(input.exchangeRate) : null,
          description: input.description.trim(),
          date: txDate,
          dueDate: txDueDate,
          counterparty: input.counterparty?.trim() || null,
          referenceNo: input.referenceNo || null,
          attachmentUrl: input.attachmentUrl || null,
          isRecurring: Boolean(input.isRecurring),
          recurringConfig: input.recurringConfig || null,
          status,
          conceptType,
          costBreakdown: input.costBreakdown || null,
          quoteId: input.quoteId || null,
          loanId: input.loanId || null,
          relatedTransactionId: input.relatedTransactionId || null,
          createdBy: ctx.userId,
        })
        .returning(),
    ];

    if (status !== "pending") {
      // Liquidaciones intercompañía sin cuenta destino distinta NO alteran el saldo bancario real
      const isLogicalIntercompany =
        conceptType === "intercompany" && (input.type !== "transfer" || !toAcc);
      if (!isLogicalIntercompany) {
        const deltas = calculateAccountDeltas({
          type: input.type,
          amount: amountStr,
          accountId: fromAcc.id,
          toAccountId: input.type === "transfer" && toAcc ? toAcc.id : null,
        });
        for (const d of deltas) {
          batchStatements.push(
            buildBalanceAdjustment(ctx.householdId, d.accountId, fromCents(d.deltaCents))
          );
        }
      }
    }

    batchStatements.push(...extraBatchStatements);

    batchStatements.push(
      buildAuditEntry({
        householdId: ctx.householdId,
        memberId,
        action: "create",
        entityType: "transaction",
        entityId: newTxId,
        newValues: {
          type: input.type,
          amount: amountStr,
          currency,
          status,
          conceptType,
          accountId: fromAcc.id,
          toAccountId: toAcc?.id || null,
          businessId,
          fundingBusinessId,
          description: input.description.trim(),
        },
      })
    );

    const [insertedRows] = await db.batch(batchStatements as any);
    const insertedTx = (insertedRows as any)?.[0];

    return { success: true, transaction: insertedTx, warnings };
  } catch (err) {
    return toErrorResult(err);
  }
}

/**
 * Liquida (total o parcialmente) una transacción pendiente por cobrar o por pagar.
 * Al confirmar valida el disponible real de la cuenta de pago (P2).
 */
export async function settlePending(
  ctx: TenantContext,
  txId: string,
  opts: {
    accountId?: string;
    amount?: string | number;
    date?: string | Date;
    fundingBusinessId?: string | null;
    notes?: string;
  }
): Promise<LedgerResult> {
  try {
    const existing = await db.query.transactions.findFirst({
      where: and(
        eq(transactions.id, txId),
        eq(transactions.householdId, ctx.householdId),
        isNull(transactions.deletedAt)
      ),
    });

    if (!existing) {
      return { success: false, code: "NOT_FOUND", error: "Transacción no encontrada." };
    }
    if (existing.status !== "pending") {
      return {
        success: false,
        code: "ALREADY_SETTLED",
        error: "La transacción ya fue confirmada anteriormente.",
      };
    }

    const totalCents = toCents(existing.amount);
    const settleCents = opts.amount !== undefined ? toCents(opts.amount) : totalCents;
    assertPositiveAmount(settleCents);

    if (settleCents > totalCents) {
      return {
        success: false,
        code: "INVALID_AMOUNT",
        error: "El abono no puede ser mayor que el monto pendiente.",
      };
    }

    const targetAccountId = opts.accountId || existing.accountId;
    const targetAccount = await db.query.accounts.findFirst({
      where: and(
        eq(accounts.id, targetAccountId),
        eq(accounts.householdId, ctx.householdId),
        isNull(accounts.deletedAt)
      ),
    });

    if (!targetAccount) {
      throw new FinanceRuleError(
        "INVALID_ACCOUNT",
        "La cuenta seleccionada no existe o no pertenece a este hogar."
      );
    }

    // Si es un gasto o transferencia por pagar, validar disponible al liquidar
    if (existing.type === "expense" || existing.type === "transfer") {
      assertAccountHasAvailableForOutflow(targetAccount, settleCents);
    }

    const settledDate = opts.date ? (opts.date instanceof Date ? opts.date : new Date(opts.date)) : new Date();
    const fundingBizId =
      opts.fundingBusinessId !== undefined
        ? opts.fundingBusinessId
        : existing.fundingBusinessId || targetAccount.businessId || existing.businessId;

    const warnings = await evaluateBusinessFundWarnings(ctx.householdId, {
      type: existing.type,
      status: "cleared",
      amountCents: settleCents,
      currency: targetAccount.currency || existing.currency || "DOP",
      ownerBusinessId: existing.businessId,
      fundingBusinessId: fundingBizId,
      conceptType: existing.conceptType,
    });

    const batchStatements: any[] = [];
    const isPartial = settleCents < totalCents;

    if (isPartial) {
      // Abono parcial: reducir monto pendiente y crear transacción liquidada vinculada
      const remainingCents = totalCents - settleCents;
      const paymentTxId = createId();

      batchStatements.push(
        db
          .insert(transactions)
          .values({
            id: paymentTxId,
            householdId: ctx.householdId,
            accountId: targetAccount.id,
            toAccountId: existing.toAccountId,
            categoryId: existing.categoryId,
            memberId: existing.memberId || ctx.member?.id || null,
            businessId: existing.businessId,
            fundingBusinessId: fundingBizId,
            projectId: existing.projectId,
            type: existing.type,
            amount: fromCents(settleCents),
            currency: targetAccount.currency || existing.currency || "DOP",
            description: `Abono: ${existing.description}${opts.notes ? ` (${opts.notes})` : ""}`,
            date: settledDate,
            counterparty: existing.counterparty,
            status: "cleared",
            conceptType: existing.conceptType,
            relatedTransactionId: existing.id,
            createdBy: ctx.userId,
          })
          .returning()
      );

      batchStatements.push(
        db
          .update(transactions)
          .set({
            amount: fromCents(remainingCents),
            updatedAt: new Date(),
          })
          .where(and(eq(transactions.id, existing.id), eq(transactions.householdId, ctx.householdId)))
      );

      const deltas = calculateAccountDeltas({
        type: existing.type,
        amount: fromCents(settleCents),
        accountId: targetAccount.id,
        toAccountId: existing.toAccountId,
      });
      for (const d of deltas) {
        batchStatements.push(
          buildBalanceAdjustment(ctx.householdId, d.accountId, fromCents(d.deltaCents))
        );
      }

      batchStatements.push(
        buildAuditEntry({
          householdId: ctx.householdId,
          memberId: ctx.member?.id,
          action: "create",
          entityType: "transaction_partial_settlement",
          entityId: paymentTxId,
          oldValues: { parentTxId: existing.id, previousPending: existing.amount },
          newValues: { paid: fromCents(settleCents), remaining: fromCents(remainingCents) },
        })
      );

      const [insertedRows] = await db.batch(batchStatements as any);
      return { success: true, transaction: (insertedRows as any)?.[0], warnings };
    }

    // Liquidación total
    batchStatements.push(
      db
        .update(transactions)
        .set({
          status: "cleared",
          accountId: targetAccount.id,
          fundingBusinessId: fundingBizId,
          date: settledDate,
          updatedAt: new Date(),
        })
        .where(and(eq(transactions.id, existing.id), eq(transactions.householdId, ctx.householdId)))
        .returning()
    );

    const deltas = calculateAccountDeltas({
      type: existing.type,
      amount: fromCents(settleCents),
      accountId: targetAccount.id,
      toAccountId: existing.toAccountId,
    });
    for (const d of deltas) {
      batchStatements.push(
        buildBalanceAdjustment(ctx.householdId, d.accountId, fromCents(d.deltaCents))
      );
    }

    batchStatements.push(
      buildAuditEntry({
        householdId: ctx.householdId,
        memberId: ctx.member?.id,
        action: "update",
        entityType: "transaction",
        entityId: existing.id,
        oldValues: { status: "pending", amount: existing.amount },
        newValues: { status: "cleared", accountId: targetAccount.id },
      })
    );

    const [updatedRows] = await db.batch(batchStatements as any);
    return { success: true, transaction: (updatedRows as any)?.[0], warnings };
  } catch (err) {
    return toErrorResult(err);
  }
}

/**
 * Edita una transacción existente de forma atómica.
 * - Bloquea edición si está reconciliada (D17).
 * - Valida pertenencia de nuevas cuentas al hogar (D14).
 * - Revierte el efecto anterior y aplica el nuevo validando disponible.
 */
export async function amendTransaction(
  ctx: TenantContext,
  txId: string,
  patch: Partial<PostTxInput>
): Promise<LedgerResult> {
  try {
    const existing = await db.query.transactions.findFirst({
      where: and(
        eq(transactions.id, txId),
        eq(transactions.householdId, ctx.householdId),
        isNull(transactions.deletedAt)
      ),
    });

    if (!existing) {
      return { success: false, code: "NOT_FOUND", error: "Transacción no encontrada." };
    }

    assertEditable(existing);

    const nextType = (patch.type || existing.type) as "income" | "expense" | "transfer";
    const nextAmountCents =
      patch.amount !== undefined ? toCents(patch.amount) : toCents(existing.amount);
    assertPositiveAmount(nextAmountCents);
    const nextStatus = patch.status || existing.status;
    const nextAccountId = patch.accountId || existing.accountId;
    const nextToAccountId =
      nextType === "transfer"
        ? patch.toAccountId !== undefined
          ? patch.toAccountId
          : existing.toAccountId
        : null;

    const { fromAcc, toAcc, categoryId, businessId, fundingBusinessId, memberId } =
      await resolveScopedEntities(
        ctx.householdId,
        {
          accountId: nextAccountId,
          toAccountId: nextToAccountId,
          categoryId: patch.categoryId !== undefined ? patch.categoryId : existing.categoryId,
          businessId: patch.businessId !== undefined ? patch.businessId : existing.businessId,
          fundingBusinessId:
            patch.fundingBusinessId !== undefined
              ? patch.fundingBusinessId
              : existing.fundingBusinessId,
          memberId: patch.memberId !== undefined ? patch.memberId : existing.memberId,
          type: nextType,
          amount: fromCents(nextAmountCents),
          description: patch.description || existing.description,
          date: patch.date || existing.date,
        },
        ctx.member?.id || null
      );

    // Calcular saldo efectivo de cada cuenta TRAS revertir el movimiento anterior
    const wasActive = existing.status === "cleared" || existing.status === "reconciled";
    const willBeActive = nextStatus === "cleared" || nextStatus === "reconciled";

    const revertDeltas = wasActive
      ? calculateAccountDeltas({
          type: existing.type,
          amount: existing.amount,
          accountId: existing.accountId,
          toAccountId: existing.toAccountId,
        }).map((d) => ({ accountId: d.accountId, deltaCents: -d.deltaCents }))
      : [];

    const effectiveFromAccBalance =
      toCents(fromAcc.balance) +
      revertDeltas
        .filter((d) => d.accountId === fromAcc.id)
        .reduce((s, d) => s + d.deltaCents, 0);

    const effectiveFromAcc = {
      ...fromAcc,
      balance: fromCents(effectiveFromAccBalance),
    };

    const effectiveToAcc = toAcc
      ? {
          ...toAcc,
          balance: fromCents(
            toCents(toAcc.balance) +
              revertDeltas
                .filter((d) => d.accountId === toAcc.id)
                .reduce((s, d) => s + d.deltaCents, 0)
          ),
        }
      : null;

    let nextConcept =
      patch.conceptType !== undefined ? patch.conceptType : existing.conceptType;
    const warnings: FinanceWarning[] = [];

    if (nextType === "transfer" && effectiveToAcc) {
      assertValidTransferAccounts(effectiveFromAcc, effectiveToAcc);
      assertSameCurrency(effectiveFromAcc, effectiveToAcc, patch.exchangeRate ?? existing.exchangeRate);
      if (!isCreditAccountType(effectiveFromAcc.type) && isCreditAccountType(effectiveToAcc.type)) {
        nextConcept = nextConcept || "card_payment";
        if (willBeActive) {
          warnings.push(...validateCardPayment(effectiveFromAcc, effectiveToAcc, nextAmountCents));
        }
      } else if (willBeActive) {
        assertAccountHasAvailableForOutflow(effectiveFromAcc, nextAmountCents);
      }
    } else if (nextType === "expense" && willBeActive) {
      assertAccountHasAvailableForOutflow(effectiveFromAcc, nextAmountCents);
    }

    const batchStatements: any[] = [];

    // 1. Revertir efecto anterior
    for (const d of revertDeltas) {
      batchStatements.push(
        buildBalanceAdjustment(ctx.householdId, d.accountId, fromCents(d.deltaCents))
      );
    }

    // 2. Aplicar nuevo efecto
    if (willBeActive) {
      const newDeltas = calculateAccountDeltas({
        type: nextType,
        amount: fromCents(nextAmountCents),
        accountId: fromAcc.id,
        toAccountId: nextType === "transfer" && toAcc ? toAcc.id : null,
      });
      for (const d of newDeltas) {
        batchStatements.push(
          buildBalanceAdjustment(ctx.householdId, d.accountId, fromCents(d.deltaCents))
        );
      }
    }

    // 3. Actualizar transacción
    batchStatements.push(
      db
        .update(transactions)
        .set({
          type: nextType,
          accountId: fromAcc.id,
          toAccountId: nextType === "transfer" && toAcc ? toAcc.id : null,
          categoryId,
          businessId,
          fundingBusinessId,
          memberId,
          amount: fromCents(nextAmountCents),
          currency: fromAcc.currency || existing.currency,
          description: patch.description !== undefined ? patch.description.trim() : existing.description,
          date: patch.date ? (patch.date instanceof Date ? patch.date : new Date(patch.date)) : existing.date,
          dueDate:
            patch.dueDate !== undefined
              ? patch.dueDate
                ? patch.dueDate instanceof Date
                  ? patch.dueDate
                  : new Date(patch.dueDate)
                : null
              : existing.dueDate,
          counterparty: patch.counterparty !== undefined ? patch.counterparty?.trim() || null : existing.counterparty,
          referenceNo: patch.referenceNo !== undefined ? patch.referenceNo || null : existing.referenceNo,
          status: nextStatus,
          conceptType: nextConcept,
          isRecurring: patch.isRecurring !== undefined ? patch.isRecurring : existing.isRecurring,
          updatedAt: new Date(),
        })
        .where(and(eq(transactions.id, txId), eq(transactions.householdId, ctx.householdId)))
        .returning()
    );

    batchStatements.push(
      buildAuditEntry({
        householdId: ctx.householdId,
        memberId: ctx.member?.id,
        action: "update",
        entityType: "transaction",
        entityId: txId,
        oldValues: {
          amount: existing.amount,
          status: existing.status,
          accountId: existing.accountId,
          businessId: existing.businessId,
        },
        newValues: {
          amount: fromCents(nextAmountCents),
          status: nextStatus,
          accountId: fromAcc.id,
          businessId,
        },
      })
    );

    const results = await db.batch(batchStatements as any);
    const updatedIdx = revertDeltas.length + (willBeActive ? (nextType === "transfer" && toAcc ? 2 : 1) : 0);
    return {
      success: true,
      transaction: (results[updatedIdx] as any)?.[0] || existing,
      warnings,
    };
  } catch (err) {
    return toErrorResult(err);
  }
}

/**
 * Elimina (soft delete) una transacción y revierte atómicamente:
 * - Saldos y availableCredit de las cuentas afectadas
 * - Si fue un pago de préstamo (loan_payment), restaura el saldo del préstamo y elimina el registro en loan_payments (corrige D8)
 * - Si fue un saldo reconciliado, bloquea (D17).
 */
export async function reverseTransaction(
  ctx: TenantContext,
  txId: string,
  reason: string = "Eliminación de transacción"
): Promise<LedgerResult> {
  try {
    const existing = await db.query.transactions.findFirst({
      where: and(
        eq(transactions.id, txId),
        eq(transactions.householdId, ctx.householdId),
        isNull(transactions.deletedAt)
      ),
    });

    if (!existing) {
      return { success: false, code: "NOT_FOUND", error: "Transacción no encontrada." };
    }

    assertEditable(existing);

    const batchStatements: any[] = [
      db
        .update(transactions)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(transactions.id, txId), eq(transactions.householdId, ctx.householdId))),
    ];

    // 1. Revertir efecto en saldos de cuenta (saltar intercompañía lógica)
    const wasLogicalIntercompany =
      existing.conceptType === "intercompany" &&
      (existing.type !== "transfer" || !existing.toAccountId);
    if (!wasLogicalIntercompany && (existing.status === "cleared" || existing.status === "reconciled")) {
      const deltas = calculateAccountDeltas({
        type: existing.type,
        amount: existing.amount,
        accountId: existing.accountId,
        toAccountId: existing.toAccountId,
      });
      for (const d of deltas) {
        batchStatements.push(
          buildBalanceAdjustment(ctx.householdId, d.accountId, fromCents(-d.deltaCents))
        );
      }
    }

    // 2. Revertir efecto en préstamo si fue un pago de préstamo (corrige D8)
    const linkedLoanPayments = await db.query.loanPayments.findMany({
      where: eq(loanPayments.transactionId, txId),
    });
    for (const lp of linkedLoanPayments) {
      const principalToRestore = Math.max(0, toCents(lp.principalPaid));
      if (principalToRestore > 0) {
        batchStatements.push(
          db
            .update(loans)
            .set({
              remainingBalance: sql`${loans.remainingBalance} + ${fromCents(principalToRestore)}::numeric`,
              isActive: true,
              updatedAt: new Date(),
            })
            .where(and(eq(loans.id, lp.loanId), eq(loans.householdId, ctx.householdId)))
        );
      }
      batchStatements.push(db.delete(loanPayments).where(eq(loanPayments.id, lp.id)));
    }

    batchStatements.push(
      buildAuditEntry({
        householdId: ctx.householdId,
        memberId: ctx.member?.id,
        action: "delete",
        entityType: "transaction",
        entityId: txId,
        oldValues: {
          description: existing.description,
          amount: existing.amount,
          type: existing.type,
          conceptType: existing.conceptType,
          reason,
        },
      })
    );

    await db.batch(batchStatements as any);
    return { success: true, transaction: existing, warnings: [] };
  } catch (err) {
    return toErrorResult(err);
  }
}

/**
 * Permite a un administrador des-reconciliar una transacción cerrada (con auditoría).
 */
export async function unreconcileTransactionByAdmin(
  ctx: TenantContext,
  txId: string,
  reason: string
): Promise<LedgerResult> {
  if (ctx.role !== "admin") {
    return {
      success: false,
      code: "FORBIDDEN",
      error: "Solo un administrador puede des-reconciliar una transacción verificada.",
    };
  }
  try {
    const existing = await db.query.transactions.findFirst({
      where: and(
        eq(transactions.id, txId),
        eq(transactions.householdId, ctx.householdId),
        isNull(transactions.deletedAt)
      ),
    });
    if (!existing) {
      return { success: false, code: "NOT_FOUND", error: "Transacción no encontrada." };
    }
    if (existing.status !== "reconciled") {
      return { success: true, transaction: existing, warnings: [] };
    }

    const [updatedRows] = await db.batch([
      db
        .update(transactions)
        .set({ status: "cleared", updatedAt: new Date() })
        .where(and(eq(transactions.id, txId), eq(transactions.householdId, ctx.householdId)))
        .returning(),
      buildAuditEntry({
        householdId: ctx.householdId,
        memberId: ctx.member?.id,
        action: "update",
        entityType: "transaction_unreconcile",
        entityId: txId,
        oldValues: { status: "reconciled" },
        newValues: { status: "cleared", reason },
      }),
    ] as any);

    return { success: true, transaction: (updatedRows as any)?.[0], warnings: [] };
  } catch (err) {
    return toErrorResult(err);
  }
}
