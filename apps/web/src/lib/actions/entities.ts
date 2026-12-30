"use server";

import { auth, currentUser, clerkClient } from "@clerk/nextjs/server";
import { db } from "@achouse/db";
import { categories, accounts, householdMembers, householdInvitations, businesses, memberIncomeSources, transactions, reconciliationEntries, auditLog } from "@achouse/db/schema";
import { eq, and, isNull, desc } from "drizzle-orm";
import { createId } from "@paralleldrive/cuid2";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { getActiveHouseholdId } from "@/lib/household";
import { getTenantContext, requireWriter } from "@/lib/tenant";
import { postTransaction } from "@/lib/finance/ledger-service";
import { classifyTransaction } from "@/lib/finance/classify";
import { centsToNumber, fromCents, getCreditCardState, isCreditAccountType, toCents } from "@/lib/finance/money";
import { buildAccountsMap } from "@/lib/finance/metrics";
import { buildAuditEntry } from "@/lib/ledger";

async function resolveBaseUrl(): Promise<string> {
  // 1. Check request headers from incoming request
  try {
    const headersList = await headers();
    const host = headersList.get("x-forwarded-host") || headersList.get("host");
    const proto = headersList.get("x-forwarded-proto") || "https";
    if (host && !host.includes("localhost")) {
      return `${proto}://${host}`;
    }
  } catch {
    // ignore
  }

  // 2. Check Vercel production deployment URLs
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }

  // 3. Check NEXT_PUBLIC_APP_URL
  const envUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (envUrl && !envUrl.includes("localhost")) {
    return envUrl;
  }

  return envUrl || "http://localhost:3000";
}

async function getAuthContext(requireWrite = false) {
  const ctx = requireWrite ? await requireWriter() : await getTenantContext();
  return { userId: ctx.userId, householdId: ctx.householdId, currentMember: ctx.member, role: ctx.role };
}

// ── Categories ───────────────────────────────────────────────────────────────

const categorySchema = z.object({
  name: z.string().min(1).max(60),
  type: z.enum(["income", "expense"]),
  color: z.string().default("#6366f1"),
  icon: z.string().default("tag"),
  parentId: z.string().nullable().optional(),
});

export async function syncBusinessCategories(householdId: string) {
  try {
    const [bizList, existingCats] = await Promise.all([
      db.query.businesses.findMany({
        where: and(eq(businesses.householdId, householdId), isNull(businesses.deletedAt), eq(businesses.isActive, true)),
      }),
      db.query.categories.findMany({
        where: eq(categories.householdId, householdId),
      }),
    ]);

    for (const biz of bizList) {
      const cleanName = biz.name.trim();

      // 1. Check/create/restore Income category for business
      const existingIncome = existingCats.find(
        c => c.name.toLowerCase().trim() === cleanName.toLowerCase() && c.type === "income"
      );
      if (existingIncome) {
        if (existingIncome.deletedAt || !existingIncome.isActive || existingIncome.name !== cleanName) {
          await db
            .update(categories)
            .set({ deletedAt: null, isActive: true, name: cleanName, color: "#10b981", icon: "building-2" })
            .where(eq(categories.id, existingIncome.id));
        }
      } else {
        await db.insert(categories).values({
          id: createId(),
          householdId,
          name: cleanName,
          type: "income",
          color: "#10b981",
          icon: "building-2",
          isActive: true,
        });
      }

      // 2. Check/create/restore Expense category for business
      const existingExpense = existingCats.find(
        c => c.name.toLowerCase().trim() === cleanName.toLowerCase() && c.type === "expense"
      );
      if (existingExpense) {
        if (existingExpense.deletedAt || !existingExpense.isActive || existingExpense.name !== cleanName) {
          await db
            .update(categories)
            .set({ deletedAt: null, isActive: true, name: cleanName, color: "#6366f1", icon: "building-2" })
            .where(eq(categories.id, existingExpense.id));
        }
      } else {
        await db.insert(categories).values({
          id: createId(),
          householdId,
          name: cleanName,
          type: "expense",
          color: "#6366f1",
          icon: "building-2",
          isActive: true,
        });
      }
    }
  } catch (err) {
    console.error("Error in syncBusinessCategories:", err);
  }
}

export async function getCategories() {
  const { householdId } = await getAuthContext();
  await syncBusinessCategories(householdId);
  return db.query.categories.findMany({
    where: and(eq(categories.householdId, householdId), isNull(categories.deletedAt), eq(categories.isActive, true)),
    orderBy: (c, { asc }) => [asc(c.type), asc(c.name)],
  });
}

export async function createCategory(data: z.infer<typeof categorySchema>) {
  const { householdId, role } = await getAuthContext();
  if (role === "viewer") {
    throw new Error("Los usuarios con rol lector no pueden crear categorías");
  }
  const parsed = categorySchema.parse(data);
  const [cat] = await db.insert(categories).values({ ...parsed, householdId, parentId: parsed.parentId ?? null }).returning();
  revalidatePath("/dashboard/categories");
  return { success: true, category: cat };
}

export async function updateCategory(id: string, data: Partial<z.infer<typeof categorySchema>>) {
  const { householdId, role } = await getAuthContext();
  if (role === "viewer") {
    throw new Error("Los usuarios con rol lector no pueden modificar categorías");
  }
  const [updated] = await db
    .update(categories)
    .set(data)
    .where(and(eq(categories.id, id), eq(categories.householdId, householdId)))
    .returning();

  if (data.type && updated && !updated.parentId) {
    await db
      .update(categories)
      .set({ type: data.type })
      .where(and(eq(categories.parentId, id), eq(categories.householdId, householdId)));
  }

  revalidatePath("/dashboard/categories");
  return { success: true, category: updated };
}

export async function deleteCategory(id: string) {
  const { householdId, role } = await getAuthContext();
  if (role === "viewer") {
    throw new Error("Los usuarios con rol lector no pueden eliminar categorías");
  }
  await db
    .update(categories)
    .set({ deletedAt: new Date(), isActive: false })
    .where(and(eq(categories.id, id), eq(categories.householdId, householdId)));

  await db
    .update(categories)
    .set({ deletedAt: new Date(), isActive: false })
    .where(and(eq(categories.parentId, id), eq(categories.householdId, householdId)));

  revalidatePath("/dashboard/categories");
  return { success: true };
}

// ── Accounts ─────────────────────────────────────────────────────────────────

const accountSchema = z.object({
  name: z.string().min(1).max(80),
  type: z.enum(["checking", "savings", "credit", "cash"]),
  balance: z.coerce.number().default(0),
  currency: z.string().length(3).default("DOP"),
  ownerMemberId: z.string().nullable().optional(),
  businessId: z.string().nullable().optional(),
  creditLimit: z.coerce.number().min(0).optional(),
  statementDay: z.coerce.number().min(1).max(31).optional(),
  paymentDueDay: z.coerce.number().min(1).max(31).optional(),
  minimumPayment: z.coerce.number().min(0).optional(),
  /** Solo para tarjetas al crear: deuda inicial (>= 0). Se guarda como balance = -deuda vía opening_balance. */
  initialDebt: z.coerce.number().min(0).optional(),
});

export async function getAccounts() {
  const { householdId } = await getAuthContext();
  return db.query.accounts.findMany({
    where: and(eq(accounts.householdId, householdId), eq(accounts.isActive, true), isNull(accounts.deletedAt)),
    with: {
      ownerMember: true,
      business: true,
    },
    orderBy: (a, { asc }) => [asc(a.type), asc(a.name)],
  });
}

export interface AccountAuditRow {
  accountId: string;
  accountName: string;
  accountType: string;
  currency: string;
  storedBalance: number;
  computedBalance: number;
  difference: number;
  txCount: number;
  isReconciled: boolean;
  availMismatch: boolean;
}

/**
 * Calcula en vivo el cuadre contable (saldo guardado vs suma histórica de transacciones)
 * para cada cuenta activa del hogar, sin modificar datos.
 */
export async function getAccountsAuditSummary(): Promise<AccountAuditRow[]> {
  const { householdId } = await getAuthContext();
  const [accList, txList] = await Promise.all([
    db.query.accounts.findMany({
      where: and(eq(accounts.householdId, householdId), eq(accounts.isActive, true), isNull(accounts.deletedAt)),
      orderBy: (a, { asc }) => [asc(a.type), asc(a.name)],
    }),
    db.query.transactions.findMany({
      where: and(eq(transactions.householdId, householdId), isNull(transactions.deletedAt)),
      columns: {
        id: true,
        accountId: true,
        toAccountId: true,
        type: true,
        amount: true,
        status: true,
        conceptType: true,
      },
    }),
  ]);

  const computedMap = new Map<string, { cents: number; count: number }>();
  for (const acc of accList) {
    computedMap.set(acc.id, { cents: 0, count: 0 });
  }

  for (const tx of txList) {
    if (tx.status === "pending") continue;
    // Liquidaciones intercompañía lógicas (sin transferencia entre dos cuentas) no mueven saldo bancario
    if (tx.conceptType === "intercompany" && (tx.type !== "transfer" || !tx.toAccountId)) continue;
    const amtCents = Math.abs(toCents(tx.amount));

    const fromEntry = computedMap.get(tx.accountId);
    if (fromEntry) {
      if (tx.type === "income") {
        fromEntry.cents += amtCents;
        fromEntry.count += 1;
      } else if (tx.type === "expense" || tx.type === "transfer") {
        fromEntry.cents -= amtCents;
        fromEntry.count += 1;
      }
    }

    if (tx.type === "transfer" && tx.toAccountId) {
      const toEntry = computedMap.get(tx.toAccountId);
      if (toEntry) {
        toEntry.cents += amtCents;
        toEntry.count += 1;
      }
    }
  }

  return accList.map((acc) => {
    const storedCents = toCents(acc.balance);
    const entry = computedMap.get(acc.id) || { cents: 0, count: 0 };
    const diffCents = storedCents - entry.cents;
    const isCredit = isCreditAccountType(acc.type);
    const limitCents = Math.max(0, toCents(acc.creditLimit));
    const expectedAvailCents = isCredit ? limitCents + storedCents : null;
    const storedAvailCents = isCredit ? toCents(acc.availableCredit) : null;
    const availMismatch = Boolean(
      isCredit && expectedAvailCents !== null && storedAvailCents !== null && expectedAvailCents !== storedAvailCents
    );

    return {
      accountId: acc.id,
      accountName: acc.name,
      accountType: acc.type,
      currency: acc.currency || "DOP",
      storedBalance: centsToNumber(storedCents),
      computedBalance: centsToNumber(entry.cents),
      difference: centsToNumber(diffCents),
      txCount: entry.count,
      isReconciled: diffCents === 0 && !availMismatch,
      availMismatch,
    };
  });
}

export async function getReconciliationHistory() {
  const { householdId } = await getAuthContext();
  return db.query.reconciliationEntries.findMany({
    where: eq(reconciliationEntries.householdId, householdId),
    with: {
      account: {
        columns: { id: true, name: true, type: true, currency: true },
      },
    },
    orderBy: [desc(reconciliationEntries.reconciledAt)],
    limit: 50,
  });
}

/**
 * Registra una conciliación bancaria real en PostgreSQL (reconciliation_entries + audit_log).
 * Si `applyAdjustment` es true y existe diferencia entre el extracto y el sistema,
 * genera automáticamente una transacción `balance_adjustment` auditada para preservar
 * la invariante contable balance === suma(transacciones).
 */
export async function submitBankReconciliation(data: {
  accountId: string;
  statementBalance: number | string;
  date: string;
  notes?: string;
  applyAdjustment?: boolean;
}) {
  const ctx = await requireWriter();
  const acc = await db.query.accounts.findFirst({
    where: and(
      eq(accounts.id, data.accountId),
      eq(accounts.householdId, ctx.householdId),
      isNull(accounts.deletedAt)
    ),
  });

  if (!acc) {
    return { success: false, error: "Cuenta no encontrada en este hogar." };
  }

  const expectedCents = toCents(acc.balance);
  const actualCents = toCents(data.statementBalance);
  const diffCents = actualCents - expectedCents;
  const isCredit = isCreditAccountType(acc.type);

  if (data.applyAdjustment && diffCents !== 0) {
    if (!isCredit && actualCents < 0) {
      return {
        success: false,
        error: "Una cuenta de efectivo, corriente o ahorros no puede conciliarse con balance negativo.",
      };
    }
    if (isCredit) {
      const limitCents = Math.max(0, toCents(acc.creditLimit));
      if (limitCents + actualCents < 0) {
        return {
          success: false,
          error: `La deuda de la tarjeta supera el límite de crédito configurado (${fromCents(limitCents)}).`,
        };
      }
    }

    const adjRes = await postTransaction(ctx, {
      accountId: acc.id,
      businessId: acc.businessId,
      type: diffCents > 0 ? "income" : "expense",
      amount: fromCents(Math.abs(diffCents)),
      currency: acc.currency,
      description: `Ajuste por conciliación bancaria (${acc.name})${data.notes?.trim() ? `: ${data.notes.trim()}` : ""}`,
      date: data.date ? new Date(`${data.date}T12:00:00`) : new Date(),
      status: "cleared",
      conceptType: "balance_adjustment",
      skipFundsCheck: true,
    });
    if (!adjRes.success) {
      return adjRes;
    }
  }

  const reconId = createId();
  const [entry] = await db
    .insert(reconciliationEntries)
    .values({
      id: reconId,
      householdId: ctx.householdId,
      accountId: acc.id,
      date: data.date ? new Date(`${data.date}T12:00:00`) : new Date(),
      expectedBalance: fromCents(expectedCents),
      actualBalance: fromCents(actualCents),
      difference: fromCents(diffCents),
      notes: data.notes?.trim() || (diffCents === 0 ? "Saldo cuadrado con extracto bancario" : data.applyAdjustment ? "Ajuste contable aplicado por conciliación" : "Diferencia documentada sin ajuste"),
      reconciledBy: ctx.userId,
    })
    .returning();

  await db.insert(auditLog).values({
    id: createId(),
    householdId: ctx.householdId,
    memberId: ctx.member?.id ?? null,
    action: "reconcile",
    entityType: "reconciliation",
    entityId: reconId,
    oldValues: { accountId: acc.id, expectedBalance: fromCents(expectedCents) },
    newValues: {
      accountId: acc.id,
      actualBalance: fromCents(actualCents),
      difference: fromCents(diffCents),
      appliedAdjustment: Boolean(data.applyAdjustment && diffCents !== 0),
    },
  });

  revalidatePath("/dashboard/reports");
  revalidatePath("/dashboard/accounts");
  revalidatePath("/dashboard/transactions");
  revalidatePath("/dashboard/loans");
  revalidatePath("/dashboard");

  return { success: true, entry };
}

export async function createAccount(data: z.infer<typeof accountSchema>) {
  const ctx = await requireWriter();
  const { householdId } = ctx;
  const parsed = accountSchema.parse(data);
  const isCredit = parsed.type === "credit";
  const creditLimitCents = isCredit ? Math.max(0, toCents(parsed.creditLimit ?? 0)) : 0;

  // Para cuentas se inicia en 0.00 y cualquier saldo/deuda inicial se registra
  // como una transacción `opening_balance` real para que conciliar NUNCA borre saldos iniciales (D5).
  const [acc] = await db
    .insert(accounts)
    .values({
      householdId,
      name: parsed.name.trim(),
      type: parsed.type,
      balance: "0.00",
      currency: parsed.currency.toUpperCase(),
      ownerMemberId: parsed.ownerMemberId || null,
      businessId: parsed.businessId || null,
      creditLimit: isCredit ? fromCents(creditLimitCents) : null,
      availableCredit: isCredit ? fromCents(creditLimitCents) : null,
      statementDay: isCredit ? parsed.statementDay ?? null : null,
      paymentDueDay: isCredit ? parsed.paymentDueDay ?? null : null,
      minimumPayment: isCredit ? (parsed.minimumPayment !== undefined ? fromCents(toCents(parsed.minimumPayment)) : null) : null,
      currentStatementBalance: "0.00",
    })
    .returning();

  // Registrar saldo inicial o deuda inicial vía motor contable
  if (isCredit) {
    // D2: deuda inicial siempre es negativa en contabilidad.
    // Acepta initialDebt explícito (>=0) o balance (si el usuario ingresó deuda positiva en UI legacy o negativo contable).
    const rawDebtCents =
      parsed.initialDebt !== undefined
        ? Math.max(0, toCents(parsed.initialDebt))
        : Math.abs(toCents(parsed.balance));

    if (rawDebtCents > 0) {
      await postTransaction(ctx, {
        accountId: acc.id,
        businessId: acc.businessId,
        type: "expense",
        amount: fromCents(rawDebtCents),
        currency: acc.currency,
        description: `Deuda inicial de tarjeta: ${acc.name}`,
        date: new Date(),
        status: "cleared",
        conceptType: "opening_balance",
        skipFundsCheck: true,
      });
    }
  } else {
    const initialCents = toCents(parsed.balance);
    if (initialCents < 0) {
      throw new Error("El saldo inicial de una cuenta de efectivo, corriente o ahorros no puede ser negativo.");
    }
    if (initialCents > 0) {
      await postTransaction(ctx, {
        accountId: acc.id,
        businessId: acc.businessId,
        type: "income",
        amount: fromCents(initialCents),
        currency: acc.currency,
        description: `Saldo inicial de cuenta: ${acc.name}`,
        date: new Date(),
        status: "cleared",
        conceptType: "opening_balance",
        skipFundsCheck: true,
      });
    }
  }

  const refreshed = await db.query.accounts.findFirst({
    where: and(eq(accounts.id, acc.id), eq(accounts.householdId, householdId)),
  });

  revalidatePath("/dashboard/accounts");
  revalidatePath("/dashboard/loans");
  revalidatePath("/dashboard/transactions");
  revalidatePath("/dashboard");
  return { success: true, account: refreshed || acc };
}

export async function updateAccount(id: string, data: Partial<z.infer<typeof accountSchema>>) {
  const ctx = await requireWriter();
  const { householdId } = ctx;

  const current = await db.query.accounts.findFirst({
    where: and(eq(accounts.id, id), eq(accounts.householdId, householdId), isNull(accounts.deletedAt)),
  });
  if (!current) {
    throw new Error("Cuenta no encontrada en este hogar.");
  }

  const nextType = data.type ?? current.type;
  const isCredit = nextType === "credit";
  const nextCreditLimit =
    data.creditLimit !== undefined
      ? fromCents(Math.max(0, toCents(data.creditLimit)))
      : current.creditLimit;

  const nextAvailableCredit = isCredit
    ? fromCents(Math.max(0, toCents(nextCreditLimit)) + toCents(current.balance))
    : null;

  // D6: No se sobrescribe `balance` directamente aquí; usar `adjustAccountBalance()` con motivo obligatorio.
  await db
    .update(accounts)
    .set({
      name: data.name !== undefined ? data.name.trim() : current.name,
      type: nextType as any,
      currency: data.currency !== undefined ? data.currency.toUpperCase() : current.currency,
      ownerMemberId: data.ownerMemberId !== undefined ? (data.ownerMemberId || null) : current.ownerMemberId,
      businessId: data.businessId !== undefined ? (data.businessId || null) : current.businessId,
      creditLimit: isCredit ? nextCreditLimit : null,
      availableCredit: isCredit ? nextAvailableCredit : null,
      statementDay: isCredit ? (data.statementDay !== undefined ? data.statementDay : current.statementDay) : null,
      paymentDueDay: isCredit ? (data.paymentDueDay !== undefined ? data.paymentDueDay : current.paymentDueDay) : null,
      minimumPayment: isCredit
        ? data.minimumPayment !== undefined
          ? fromCents(Math.max(0, toCents(data.minimumPayment)))
          : current.minimumPayment
        : null,
      updatedAt: new Date(),
    })
    .where(and(eq(accounts.id, id), eq(accounts.householdId, householdId)));

  revalidatePath("/dashboard/accounts");
  revalidatePath("/dashboard/loans");
  revalidatePath("/dashboard");
  return { success: true };
}

/**
 * Ajusta el saldo real de una cuenta (o la deuda de una tarjeta) generando una
 * transacción `balance_adjustment` auditada con motivo obligatorio (corrige D6).
 */
export async function adjustAccountBalance(data: {
  accountId: string;
  targetBalance: number | string;
  reason: string;
}) {
  const ctx = await requireWriter();
  const reason = (data.reason || "").trim();
  if (reason.length < 3) {
    return { success: false, error: "Debes indicar un motivo claro para el ajuste contable." };
  }

  const acc = await db.query.accounts.findFirst({
    where: and(
      eq(accounts.id, data.accountId),
      eq(accounts.householdId, ctx.householdId),
      isNull(accounts.deletedAt)
    ),
  });
  if (!acc) {
    return { success: false, error: "Cuenta no encontrada en este hogar." };
  }

  const currentCents = toCents(acc.balance);
  const targetCents = toCents(data.targetBalance);

  if (!isCreditAccountType(acc.type) && targetCents < 0) {
    return { success: false, error: "El balance de una cuenta activo no puede ajustarse a un valor negativo." };
  }
  if (isCreditAccountType(acc.type)) {
    const limitCents = Math.max(0, toCents(acc.creditLimit));
    if (limitCents + targetCents < 0) {
      return {
        success: false,
        error: `La deuda no puede superar el límite de crédito (${fromCents(limitCents)}).`,
      };
    }
  }

  const diffCents = targetCents - currentCents;
  if (diffCents === 0) {
    return { success: true, message: "El saldo ya coincide; no se requirió ajuste." };
  }

  const res = await postTransaction(ctx, {
    accountId: acc.id,
    businessId: acc.businessId,
    type: diffCents > 0 ? "income" : "expense",
    amount: fromCents(Math.abs(diffCents)),
    currency: acc.currency,
    description: `Ajuste contable (${acc.name}): ${reason}`,
    date: new Date(),
    status: "cleared",
    conceptType: "balance_adjustment",
    skipFundsCheck: true,
  });

  if (!res.success) {
    return res;
  }

  revalidatePath("/dashboard/accounts");
  revalidatePath("/dashboard/loans");
  revalidatePath("/dashboard/transactions");
  revalidatePath("/dashboard");
  return { success: true, transaction: res.transaction };
}

export async function reconcileAllAccountBalances(options?: { applyFix?: boolean }) {
  const ctx = await requireWriter();
  const { householdId, userId } = ctx;

  const [accList, txList] = await Promise.all([
    db.query.accounts.findMany({
      where: and(eq(accounts.householdId, householdId), isNull(accounts.deletedAt)),
    }),
    db.query.transactions.findMany({
      where: and(
        eq(transactions.householdId, householdId),
        isNull(transactions.deletedAt)
      ),
    }),
  ]);

  const report = [];

  for (const acc of accList) {
    const storedCents = toCents(acc.balance);
    let computedCents = 0;

    for (const tx of txList) {
      if (tx.status === "pending") continue;
      if (tx.conceptType === "intercompany" && (tx.type !== "transfer" || !tx.toAccountId)) continue;
      const amtCents = Math.abs(toCents(tx.amount));

      if (tx.accountId === acc.id) {
        if (tx.type === "income") {
          computedCents += amtCents;
        } else if (tx.type === "expense" || tx.type === "transfer") {
          computedCents -= amtCents;
        }
      }

      if (tx.type === "transfer" && tx.toAccountId === acc.id) {
        computedCents += amtCents;
      }
    }

    const diffCents = computedCents - storedCents;
    const isCredit = isCreditAccountType(acc.type);
    const limitCents = Math.max(0, toCents(acc.creditLimit));
    const expectedAvailCents = isCredit ? limitCents + computedCents : null;
    const storedAvailCents = isCredit ? toCents(acc.availableCredit) : null;
    const availMismatch =
      isCredit && expectedAvailCents !== null && storedAvailCents !== null && expectedAvailCents !== storedAvailCents;

    report.push({
      accountId: acc.id,
      accountName: acc.name,
      accountType: acc.type,
      storedBalance: centsToNumber(storedCents),
      computedBalance: centsToNumber(computedCents),
      difference: centsToNumber(diffCents),
      isReconciled: diffCents === 0 && !availMismatch,
    });

    if (options?.applyFix && (diffCents !== 0 || availMismatch)) {
      await db.batch([
        db
          .update(accounts)
          .set({
            balance: fromCents(computedCents),
            availableCredit: isCredit ? fromCents(limitCents + computedCents) : acc.availableCredit,
            updatedAt: new Date(),
          })
          .where(and(eq(accounts.id, acc.id), eq(accounts.householdId, householdId))),
        db.insert(reconciliationEntries).values({
          id: createId(),
          householdId,
          accountId: acc.id,
          date: new Date(),
          expectedBalance: fromCents(storedCents),
          actualBalance: fromCents(computedCents),
          difference: fromCents(diffCents),
          notes: "Recálculo contable automático basado en transacciones históricas (incluye saldos iniciales y ajustes)",
          reconciledBy: userId,
        }),
        buildAuditEntry({
          householdId,
          memberId: ctx.member?.id,
          action: "reconcile",
          entityType: "account",
          entityId: acc.id,
          oldValues: { balance: fromCents(storedCents), availableCredit: acc.availableCredit },
          newValues: {
            balance: fromCents(computedCents),
            availableCredit: isCredit ? fromCents(limitCents + computedCents) : null,
          },
        }),
      ] as any);
    }
  }

  if (options?.applyFix) {
    revalidatePath("/dashboard/accounts");
    revalidatePath("/dashboard/loans");
    revalidatePath("/dashboard");
  }
  return { success: true, report };
}

export async function deleteAccount(id: string) {
  const { householdId, role } = await getAuthContext();
  if (role === "viewer") {
    throw new Error("Los usuarios con rol lector no pueden eliminar cuentas");
  }
  await db.update(accounts).set({ isActive: false, deletedAt: new Date() }).where(and(eq(accounts.id, id), eq(accounts.householdId, householdId)));
  revalidatePath("/dashboard/accounts");
  return { success: true };
}

// ── Members ──────────────────────────────────────────────────────────────────

export async function getMembers() {
  const { userId, householdId } = await getAuthContext();

  const [members, invitations, txs, bizList, accList] = await Promise.all([
    db.query.householdMembers.findMany({
      where: and(eq(householdMembers.householdId, householdId), eq(householdMembers.isActive, true)),
      with: { incomeSources: true },
    }),
    db.query.householdInvitations.findMany({
      where: and(
        eq(householdInvitations.householdId, householdId),
        eq(householdInvitations.status, "pending")
      ),
    }),
    db.query.transactions.findMany({
      where: and(
        eq(transactions.householdId, householdId),
        isNull(transactions.deletedAt)
      ),
      with: { category: true, business: true },
    }),
    db.query.businesses.findMany({
      where: and(eq(businesses.householdId, householdId), isNull(businesses.deletedAt)),
    }),
    db.query.accounts.findMany({
      where: and(eq(accounts.householdId, householdId), isNull(accounts.deletedAt)),
    }),
  ]);
  const accMap = buildAccountsMap(accList);

  const isRoleOrGenericName = (name?: string | null) => {
    if (!name || !name.trim()) return true;
    const lower = name.trim().toLowerCase();
    return (
      lower === "administrador" ||
      lower === "admin" ||
      lower === "colaborador" ||
      lower === "contributor" ||
      lower === "lector" ||
      lower === "viewer" ||
      lower === "miembro" ||
      lower === "nuevo miembro"
    );
  };

  // 1. Auto-update current user if their name is currently a role or generic placeholder
  try {
    const user = await currentUser();
    if (user) {
      const realName =
        [user.firstName, user.lastName].filter(Boolean).join(" ").trim() ||
        user.username ||
        user.emailAddresses?.[0]?.emailAddress?.split("@")[0];

      if (realName) {
        const currentMember = members.find((m) => m.clerkUserId === userId);
        if (currentMember && isRoleOrGenericName(currentMember.displayName)) {
          await db
            .update(householdMembers)
            .set({ displayName: realName })
            .where(eq(householdMembers.id, currentMember.id));
          currentMember.displayName = realName;
        }
      }
    }
  } catch (err) {
    console.error("[getMembers] Error auto-updating current user name from Clerk:", err);
  }

  // 2. Enrich members with email, pending status, and calculated financial metrics
  let client: any = null;
  try {
    client = await clerkClient();
  } catch {
    // ignore
  }

  const enrichedMembers = await Promise.all(
    members.map(async (m) => {
      let email: string | undefined = undefined;
      let isPendingInvite = false;
      let inviteToken: string | undefined = undefined;

      if (m.clerkUserId && m.clerkUserId.startsWith("pending_")) {
        const token = m.clerkUserId.replace("pending_", "");
        const inv = invitations.find((i) => i.token === token);
        email = inv?.email || undefined;
        isPendingInvite = true;
        inviteToken = token;
      } else if (m.clerkUserId) {
        if (client) {
          try {
            const clerkUser = await client.users.getUser(m.clerkUserId);
            if (clerkUser) {
              email = clerkUser.emailAddresses?.[0]?.emailAddress;
              if (isRoleOrGenericName(m.displayName)) {
                const name =
                  [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ").trim() ||
                  clerkUser.username ||
                  email?.split("@")[0];
                if (name) {
                  await db
                    .update(householdMembers)
                    .set({ displayName: name })
                    .where(eq(householdMembers.id, m.id));
                  m.displayName = name;
                }
              }
            }
          } catch {
            // ignore individual fetch errors
          }
        }
      }

      // Filter active income sources for this member
      const activeSources = (m.incomeSources || []).filter((s: any) => s.isActive !== false);

      // Collect business names linked to this member
      const memberBizNames = new Set(
        activeSources.map((s: any) => s.name.toLowerCase().trim())
      );
      const memberBizIds = new Set(
        bizList.filter((b) => memberBizNames.has(b.name.toLowerCase().trim())).map((b) => b.id)
      );

      // Find all transactions directly belonging to member OR to businesses linked to this member
      const memberTxs = txs.filter((t) => {
        if (t.memberId === m.id) return true;
        if (t.businessId && memberBizIds.has(t.businessId)) return true;
        return false;
      });

      // D7: Usar el clasificador único (transferencias y pagos de tarjeta NO se cuentan como gasto P&L)
      let monthlyIncomeCents = 0;
      let monthlyExpensesCents = 0;
      for (const t of memberTxs) {
        const cls = classifyTransaction(t, accMap);
        monthlyIncomeCents += cls.pnlIncomeCents;
        monthlyExpensesCents += cls.pnlExpenseCents;
      }
      const monthlyIncome = centsToNumber(monthlyIncomeCents);
      const monthlyExpenses = centsToNumber(monthlyExpensesCents);

      // Enrich each income source with actual income and expenses from transactions (vía businessId + classifyTransaction)
      const enrichedSources = activeSources.map((src: any) => {
        const srcNameClean = src.name.toLowerCase().trim();
        const matchingBiz = bizList.find((b) => b.name.toLowerCase().trim() === srcNameClean);

        const srcTxs = txs.filter((t) => {
          if (matchingBiz && t.businessId === matchingBiz.id) return true;
          return false;
        });

        let actualIncomeCents = 0;
        let actualExpensesCents = 0;
        for (const t of srcTxs) {
          const cls = classifyTransaction(t, accMap);
          actualIncomeCents += cls.pnlIncomeCents;
          actualExpensesCents += cls.pnlExpenseCents;
        }
        const actualIncome = centsToNumber(actualIncomeCents);
        const actualExpenses = centsToNumber(actualExpensesCents);

        return {
          id: src.id,
          name: src.name,
          type: src.type,
          expectedMonthlyAmount: String(src.expectedMonthlyAmount || "0"),
          currency: src.currency || "DOP",
          actualIncome,
          actualExpenses,
          net: actualIncome - actualExpenses,
          transactionsCount: srcTxs.length,
        };
      });

      return {
        ...m,
        email,
        isPendingInvite,
        inviteToken,
        isCurrentUser: m.clerkUserId === userId,
        incomeSources: enrichedSources,
        monthlyIncome,
        monthlyExpenses,
        netBalance: monthlyIncome - monthlyExpenses,
      };
    })
  );

  return enrichedMembers;
}

export async function inviteMember(data: {
  email: string;
  role: "admin" | "contributor" | "viewer";
  name?: string;
}) {
  const { userId, householdId, role } = await getAuthContext();
  if (role !== "admin") {
    throw new Error("Solo los administradores pueden invitar nuevos integrantes");
  }
  const token = createId() + createId();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days
  const cleanEmail = data.email.trim().toLowerCase();
  const memberName = data.name?.trim() || cleanEmail.split("@")[0];

  // 1. Create invitation record
  const [invitation] = await db
    .insert(householdInvitations)
    .values({
      householdId,
      email: cleanEmail,
      role: data.role,
      token,
      invitedBy: userId,
      status: "pending",
      expiresAt,
    })
    .returning();

  // 2. Create pending member record so they exist immediately in the household and persist across reloads
  const [member] = await db
    .insert(householdMembers)
    .values({
      householdId,
      clerkUserId: `pending_${token}`,
      role: data.role,
      displayName: memberName,
      isActive: true,
    })
    .returning();

  // 3. Construct direct invitation URL (dynamically resolving production domain)
  const baseUrl = await resolveBaseUrl();
  const inviteUrl = `${baseUrl}/invite/${token}`;

  // 4. Try sending invitation email via Clerk Backend API if available
  let emailSent = false;
  try {
    const client = await clerkClient();
    if ((client as any).invitations?.createInvitation) {
      await (client as any).invitations.createInvitation({
        emailAddress: cleanEmail,
        redirectUrl: inviteUrl,
        ignoreExisting: true,
      });
      emailSent = true;
    }
  } catch (clerkErr) {
    console.warn("[inviteMember] Clerk invitation email could not be sent:", clerkErr);
  }

  revalidatePath("/dashboard/members");
  revalidatePath("/dashboard/transactions");

  return {
    success: true,
    invitation,
    member: {
      id: member.id,
      displayName: member.displayName,
      role: member.role,
      email: cleanEmail,
      avatarUrl: null,
      isActive: true,
      isPendingInvite: true,
      inviteToken: token,
      incomeSources: [],
      monthlyIncome: 0,
      monthlyExpenses: 0,
      netBalance: 0,
    },
    inviteUrl,
    token,
    emailSent,
  };
}

export async function removeMember(memberId: string) {
  const { householdId, role, currentMember } = await getAuthContext();
  if (role !== "admin") {
    throw new Error("Solo los administradores pueden eliminar integrantes");
  }
  if (currentMember.id === memberId) {
    throw new Error("No puedes eliminarte a ti mismo del hogar");
  }

  const member = await db.query.householdMembers.findFirst({
    where: and(eq(householdMembers.id, memberId), eq(householdMembers.householdId, householdId)),
  });

  if (!member) throw new Error("Integrante no encontrado");

  await db
    .update(householdMembers)
    .set({ isActive: false })
    .where(and(eq(householdMembers.id, memberId), eq(householdMembers.householdId, householdId)));

  if (member.clerkUserId && member.clerkUserId.startsWith("pending_")) {
    const token = member.clerkUserId.replace("pending_", "");
    await db
      .update(householdInvitations)
      .set({ status: "revoked" })
      .where(and(eq(householdInvitations.token, token), eq(householdInvitations.householdId, householdId)));
  }

  revalidatePath("/dashboard/members");
  revalidatePath("/dashboard/transactions");
  return { success: true };
}

export async function updateMemberRole(memberId: string, role: "admin" | "contributor" | "viewer") {
  const { householdId, role: callerRole } = await getAuthContext();
  if (callerRole !== "admin") {
    throw new Error("Solo los administradores pueden actualizar roles");
  }
  await db.update(householdMembers).set({ role }).where(and(eq(householdMembers.id, memberId), eq(householdMembers.householdId, householdId)));
  revalidatePath("/dashboard/members");
  return { success: true };
}

export async function updateMemberDisplayName(memberId: string, displayName: string) {
  const { householdId, role, currentMember } = await getAuthContext();
  if (role !== "admin" && currentMember.id !== memberId) {
    throw new Error("No tienes permisos para modificar el nombre de otro integrante");
  }
  await db
    .update(householdMembers)
    .set({ displayName: displayName.trim() })
    .where(and(eq(householdMembers.id, memberId), eq(householdMembers.householdId, householdId)));
  revalidatePath("/dashboard/members");
  revalidatePath("/dashboard/transactions");
  return { success: true };
}

export async function addMemberIncomeSource(data: {
  memberId: string;
  name: string;
  type: "job" | "business" | "project";
  expectedMonthlyAmount: string;
  currency: string;
  memberIds?: string[];
}) {
  const { householdId } = await getAuthContext();
  const cleanName = data.name.trim();
  const targetMemberIds = Array.from(
    new Set([data.memberId, ...(data.memberIds || [])])
  ).filter(Boolean);

  // 1. Add/reactivate income source for each selected member
  const createdSources = [];
  for (const mId of targetMemberIds) {
    const existing = await db.query.memberIncomeSources.findFirst({
      where: and(
        eq(memberIncomeSources.memberId, mId),
        eq(memberIncomeSources.name, cleanName)
      ),
    });

    if (existing) {
      const [updated] = await db
        .update(memberIncomeSources)
        .set({
          isActive: true,
          type: data.type,
          expectedMonthlyAmount: data.expectedMonthlyAmount,
          currency: data.currency || "DOP",
        })
        .where(eq(memberIncomeSources.id, existing.id))
        .returning();
      createdSources.push(updated);
    } else {
      const [inserted] = await db
        .insert(memberIncomeSources)
        .values({
          id: createId(),
          memberId: mId,
          name: cleanName,
          type: data.type,
          expectedMonthlyAmount: data.expectedMonthlyAmount,
          currency: data.currency || "DOP",
          isActive: true,
        })
        .returning();
      createdSources.push(inserted);
    }
  }

  // 2. Automatically create/sync Business entity in businesses table
  const existingBiz = await db.query.businesses.findFirst({
    where: and(
      eq(businesses.householdId, householdId),
      isNull(businesses.deletedAt),
      eq(businesses.name, cleanName)
    ),
  });

  if (!existingBiz) {
    const bizType =
      data.type === "job"
        ? "Empleo / Nómina"
        : data.type === "project"
          ? "Inversión / Proyecto"
          : "Comercio";

    await db.insert(businesses).values({
      id: createId(),
      householdId,
      name: cleanName,
      type: bizType,
      currency: data.currency || "DOP",
      isActive: true,
    });
  }

  // 3. Automatically create/sync Categories (both Income and Expense)
  await syncBusinessCategories(householdId);

  try {
    revalidatePath("/dashboard/members");
    revalidatePath("/dashboard/businesses");
    revalidatePath("/dashboard/categories");
    revalidatePath("/dashboard/transactions");
    revalidatePath("/dashboard");
  } catch { }

  return { success: true, sources: createdSources };
}

export async function deleteMemberIncomeSource(sourceId: string, memberId: string) {
  const { householdId } = await getAuthContext();
  await db
    .update(memberIncomeSources)
    .set({ isActive: false })
    .where(
      and(
        eq(memberIncomeSources.id, sourceId),
        eq(memberIncomeSources.memberId, memberId)
      )
    );

  try {
    revalidatePath("/dashboard/members");
    revalidatePath("/dashboard/businesses");
    revalidatePath("/dashboard/categories");
    revalidatePath("/dashboard/transactions");
    revalidatePath("/dashboard");
  } catch { }

  return { success: true };
}
