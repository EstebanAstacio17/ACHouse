"use server";

import { db } from "@achouse/db";
import {
  transactions,
  accounts,
  loans,
  households,
} from "@achouse/db/schema";
import { eq, and, desc, gte, lte, ilike, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { transactionSchema } from "@achouse/types";
import { getTenantContext, requireAdmin, requireWriter } from "@/lib/tenant";
import {
  amendTransaction,
  postTransaction,
  reverseTransaction,
  settlePending,
  unreconcileTransactionByAdmin,
} from "@/lib/finance/ledger-service";
import {
  buildAccountsMap,
  computeHouseholdPosition,
  computePeriodMetrics,
} from "@/lib/finance/metrics";
import { centsToNumber } from "@/lib/finance/money";

// ── Helpers ─────────────────────────────────────────────────────────────────

function serializeTx(t: any) {
  return {
    id: t.id,
    description: t.description,
    type: t.type,
    amount: String(t.amount),
    currency: t.currency,
    date: t.date instanceof Date ? t.date.toISOString() : String(t.date),
    dueDate: t.dueDate ? (t.dueDate instanceof Date ? t.dueDate.toISOString() : String(t.dueDate)) : null,
    counterparty: t.counterparty ?? null,
    status: t.status,
    isRecurring: t.isRecurring,
    accountId: t.accountId,
    categoryId: t.categoryId,
    memberId: t.memberId,
    businessId: t.businessId,
    fundingBusinessId: t.fundingBusinessId ?? null,
    toAccountId: t.toAccountId,
    conceptType: t.conceptType ?? null,
    costBreakdown: t.costBreakdown ?? null,
    loanId: t.loanId ?? null,
    relatedTransactionId: t.relatedTransactionId ?? null,
  };
}

function revalidateFinancePaths() {
  try {
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/transactions");
    revalidatePath("/dashboard/accounts");
    revalidatePath("/dashboard/loans");
    revalidatePath("/dashboard/businesses");
    revalidatePath("/dashboard/members");
    revalidatePath("/dashboard/reports");
  } catch (revErr) {
    console.warn("revalidatePath warning:", revErr);
  }
}

// ── CRUD Operations ──────────────────────────────────────────────────────────

export async function getTransactions(filters?: {
  startDate?: string;
  endDate?: string;
  type?: string;
  status?: string;
  categoryId?: string;
  memberId?: string;
  accountId?: string;
  businessId?: string;
  fundingBusinessId?: string;
  conceptType?: string;
  search?: string;
  page?: number;
  perPage?: number;
}) {
  let householdId: string;
  try {
    const ctx = await getTenantContext();
    householdId = ctx.householdId;
  } catch {
    return [];
  }

  const isAll = filters?.perPage === 0 || filters?.perPage === -1;
  const page = filters?.page ?? 1;
  const perPage = isAll ? 5000 : (filters?.perPage ?? 50);
  const offset = isAll ? 0 : (page - 1) * perPage;

  const conditions = [
    eq(transactions.householdId, householdId),
    isNull(transactions.deletedAt),
  ];

  if (filters?.startDate) {
    conditions.push(gte(transactions.date, new Date(filters.startDate)));
  }
  if (filters?.endDate) {
    conditions.push(lte(transactions.date, new Date(filters.endDate)));
  }
  if (filters?.type) {
    conditions.push(eq(transactions.type, filters.type as any));
  }
  if (filters?.status) {
    conditions.push(eq(transactions.status, filters.status as any));
  }
  if (filters?.categoryId) {
    conditions.push(eq(transactions.categoryId, filters.categoryId));
  }
  if (filters?.memberId) {
    conditions.push(eq(transactions.memberId, filters.memberId));
  }
  if (filters?.accountId) {
    conditions.push(eq(transactions.accountId, filters.accountId));
  }
  if (filters?.businessId) {
    conditions.push(eq(transactions.businessId, filters.businessId));
  }
  if (filters?.fundingBusinessId) {
    conditions.push(eq(transactions.fundingBusinessId, filters.fundingBusinessId));
  }
  if (filters?.conceptType) {
    conditions.push(eq(transactions.conceptType, filters.conceptType));
  }
  if (filters?.search) {
    conditions.push(ilike(transactions.description, `%${filters.search}%`));
  }

  const rows = await db.query.transactions.findMany({
    where: and(...conditions),
    orderBy: [desc(transactions.date), desc(transactions.createdAt)],
    limit: perPage,
    offset,
    with: {
      category: true,
      account: true,
      toAccount: true,
      member: true,
      business: true,
      fundingBusiness: true,
      loan: true,
    },
  });

  return rows;
}

export async function createTransaction(data: z.input<typeof transactionSchema>) {
  try {
    const ctx = await requireWriter();

    const parsedResult = transactionSchema.safeParse(data);
    if (!parsedResult.success) {
      const errorMsg = parsedResult.error.issues[0]?.message || "Datos de transacción inválidos";
      return { success: false, code: "VALIDATION_ERROR", error: errorMsg };
    }
    const parsed = parsedResult.data;

    const result = await postTransaction(ctx, {
      accountId: parsed.accountId,
      toAccountId: parsed.toAccountId ?? null,
      categoryId: parsed.categoryId ?? null,
      memberId: parsed.memberId ?? null,
      businessId: parsed.businessId ?? null,
      fundingBusinessId: parsed.fundingBusinessId ?? null,
      projectId: parsed.projectId ?? null,
      type: parsed.type,
      amount: parsed.amount,
      currency: data.currency || parsed.currency,
      exchangeRate: parsed.exchangeRate ?? null,
      description: parsed.description,
      date: parsed.date,
      dueDate: parsed.dueDate ?? null,
      counterparty: parsed.counterparty ?? null,
      referenceNo: parsed.referenceNo ?? null,
      status: parsed.status,
      isRecurring: parsed.isRecurring,
      conceptType: parsed.conceptType ?? null,
      costBreakdown: parsed.costBreakdown ?? null,
      quoteId: parsed.quoteId ?? null,
      loanId: parsed.loanId ?? null,
      relatedTransactionId: parsed.relatedTransactionId ?? null,
    });

    if (!result.success) {
      return result;
    }

    revalidateFinancePaths();
    return {
      success: true,
      transaction: serializeTx(result.transaction),
      warnings: result.warnings,
    };
  } catch (err: any) {
    console.error("Error in createTransaction:", err);
    return {
      success: false,
      code: "INTERNAL_ERROR",
      error: err?.message || "Error al registrar la transacción",
    };
  }
}

export async function confirmPendingTransaction(
  id: string,
  options?: {
    accountId?: string;
    amount?: number | string;
    depositDate?: string;
    fundingBusinessId?: string | null;
    notes?: string;
  }
) {
  try {
    const ctx = await requireWriter();
    const result = await settlePending(ctx, id, {
      accountId: options?.accountId,
      amount: options?.amount,
      date: options?.depositDate,
      fundingBusinessId: options?.fundingBusinessId,
      notes: options?.notes,
    });

    if (!result.success) {
      return result;
    }

    revalidateFinancePaths();
    return {
      success: true,
      transaction: result.transaction ? serializeTx(result.transaction) : null,
      warnings: result.warnings,
    };
  } catch (err: any) {
    console.error("Error in confirmPendingTransaction:", err);
    return {
      success: false,
      code: "INTERNAL_ERROR",
      error: err?.message || "Error al confirmar la transacción pendiente",
    };
  }
}

export async function updateTransaction(
  id: string,
  data: Partial<z.input<typeof transactionSchema>>
) {
  try {
    const ctx = await requireWriter();
    const result = await amendTransaction(ctx, id, {
      accountId: data.accountId,
      toAccountId: data.toAccountId,
      categoryId: data.categoryId,
      businessId: data.businessId,
      fundingBusinessId: data.fundingBusinessId,
      memberId: data.memberId,
      type: data.type,
      amount: data.amount as any,
      currency: data.currency,
      exchangeRate: data.exchangeRate as any,
      description: data.description,
      date: data.date,
      dueDate: data.dueDate,
      counterparty: data.counterparty,
      referenceNo: data.referenceNo,
      status: data.status,
      isRecurring: data.isRecurring,
      conceptType: data.conceptType,
    });

    if (!result.success) {
      return result;
    }

    revalidateFinancePaths();
    return {
      success: true,
      transaction: result.transaction ? serializeTx(result.transaction) : null,
      warnings: result.warnings,
    };
  } catch (err: any) {
    console.error("Error in updateTransaction:", err);
    return {
      success: false,
      code: "INTERNAL_ERROR",
      error: err?.message || "Error al actualizar la transacción",
    };
  }
}

export async function deleteTransaction(id: string) {
  try {
    const ctx = await requireWriter();
    const result = await reverseTransaction(ctx, id, "Eliminación desde interfaz");
    if (!result.success) {
      return result;
    }
    revalidateFinancePaths();
    return { success: true };
  } catch (err: any) {
    console.error("Error in deleteTransaction:", err);
    return {
      success: false,
      code: "INTERNAL_ERROR",
      error: err?.message || "Error al eliminar la transacción",
    };
  }
}

export async function unreconcileTransaction(id: string, reason: string = "Reapertura para corrección") {
  try {
    const ctx = await requireAdmin();
    const result = await unreconcileTransactionByAdmin(ctx, id, reason);
    if (!result.success) {
      return result;
    }
    revalidateFinancePaths();
    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      code: "FORBIDDEN",
      error: err?.message || "Solo los administradores pueden des-reconciliar transacciones.",
    };
  }
}

export async function getDashboardKPIs() {
  let householdId: string;
  try {
    const ctx = await getTenantContext();
    householdId = ctx.householdId;
  } catch {
    return {
      totalBalance: 0,
      ownCash: 0,
      cardSurplus: 0,
      cardDebt: 0,
      loanDebt: 0,
      availableCredit: 0,
      netWorth: 0,
      monthlyIncome: 0,
      monthlyExpenses: 0,
      debtPayments: 0,
      cashIn: 0,
      cashOut: 0,
      pendingIncome: 0,
      pendingCount: 0,
      pendingExpenses: 0,
      pendingExpensesCount: 0,
      netCashFlow: 0,
      topCategories: [],
      recentTransactions: [],
    };
  }

  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

  const [hh, accList, loanList, allTxs] = await Promise.all([
    db.query.households.findFirst({ where: eq(households.id, householdId) }),
    db.query.accounts.findMany({
      where: and(
        eq(accounts.householdId, householdId),
        eq(accounts.isActive, true),
        isNull(accounts.deletedAt)
      ),
    }),
    db.query.loans.findMany({
      where: and(eq(loans.householdId, householdId), isNull(loans.deletedAt)),
    }),
    db.query.transactions.findMany({
      where: and(eq(transactions.householdId, householdId), isNull(transactions.deletedAt)),
      with: { category: true },
      orderBy: (t, { desc }) => [desc(t.date)],
    }),
  ]);

  const defaultCurrency = hh?.defaultCurrency || "DOP";
  const accMap = buildAccountsMap(accList);
  const position = computeHouseholdPosition(accList, loanList, allTxs, defaultCurrency, now);

  const monthlyTxs = allTxs.filter((t) => {
    const d = new Date(t.date);
    return d >= startOfMonth && d <= endOfMonth;
  });
  const period = computePeriodMetrics(monthlyTxs, accMap, defaultCurrency);

  // Top categories by realized P&L expense
  const catMap = new Map<string, { name: string; amount: number; color: string }>();
  monthlyTxs
    .filter((t) => t.type === "expense" && t.status !== "pending" && t.category)
    .forEach((t) => {
      const cat = t.category!;
      const existing = catMap.get(cat.id) ?? { name: cat.name, amount: 0, color: cat.color };
      catMap.set(cat.id, { ...existing, amount: existing.amount + parseFloat(t.amount || "0") });
    });
  const topCategories = [...catMap.values()].sort((a, b) => b.amount - a.amount).slice(0, 5);

  return {
    totalBalance: centsToNumber(position.primary.ownCashCents),
    ownCash: centsToNumber(position.primary.ownCashCents),
    cardSurplus: centsToNumber(position.primary.cardSurplusCents),
    cardDebt: centsToNumber(position.primary.cardDebtCents),
    loanDebt: centsToNumber(position.primary.loanDebtCents),
    availableCredit: centsToNumber(position.primary.availableCreditCents),
    netWorth: centsToNumber(position.primary.netWorthCents),
    monthlyIncome: centsToNumber(period.primary.pnlIncomeCents),
    monthlyExpenses: centsToNumber(period.primary.pnlExpenseCents),
    debtPayments: centsToNumber(period.primary.debtPaymentsCents),
    cashIn: centsToNumber(period.primary.cashInCents),
    cashOut: centsToNumber(period.primary.cashOutCents),
    pendingIncome: centsToNumber(position.primary.receivablesCents),
    pendingCount: position.primary.receivablesCount,
    pendingExpenses: centsToNumber(position.primary.payablesCents),
    pendingExpensesCount: position.primary.payablesCount,
    netCashFlow: centsToNumber(period.primary.netCashFlowCents),
    topCategories,
    recentTransactions: monthlyTxs.slice(0, 5),
  };
}
