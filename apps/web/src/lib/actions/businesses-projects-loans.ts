"use server";

import { auth } from "@clerk/nextjs/server";
import { db } from "@achouse/db";
import {
  businesses,
  businessTransactions,
  businessQuotes,
  projects,
  projectTransactions,
  loans,
  loanPayments,
  transactions,
  categories,
  householdMembers,
  memberIncomeSources,
} from "@achouse/db/schema";
import { eq, and, isNull, desc } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getActiveHouseholdId } from "@/lib/household";
import { createId } from "@paralleldrive/cuid2";
import { getTenantContext, requireWriter } from "@/lib/tenant";
import { accounts } from "@achouse/db/schema";
import { postTransaction } from "@/lib/finance/ledger-service";
import { classifyTransaction } from "@/lib/finance/classify";
import { buildAccountsMap, computeBusinessFunds } from "@/lib/finance/metrics";
import { centsToNumber, fromCents, toCents } from "@/lib/finance/money";
import { validateLoanPaymentSplit } from "@/lib/finance/rules";
import { buildAuditEntry } from "@/lib/ledger";

async function getAuthContext(requireWrite = false) {
  const ctx = requireWrite ? await requireWriter() : await getTenantContext();
  return { userId: ctx.userId, householdId: ctx.householdId, currentMember: ctx.member, role: ctx.role };
}

// ── Businesses ────────────────────────────────────────────────────────────────

export async function getBusinessList() {
  const { householdId } = await getAuthContext();
  return db.query.businesses.findMany({
    where: and(eq(businesses.householdId, householdId), isNull(businesses.deletedAt)),
    columns: { id: true, name: true, type: true },
    orderBy: (b, { asc }) => [asc(b.name)],
  });
}

export async function getBusinesses() {
  const { householdId } = await getAuthContext();

  const [bizList, txs, accList, membersList, allQuotes] = await Promise.all([
    db.query.businesses.findMany({
      where: and(eq(businesses.householdId, householdId), isNull(businesses.deletedAt)),
      orderBy: (b, { asc }) => [asc(b.name)],
    }),
    db.query.transactions.findMany({
      where: and(
        eq(transactions.householdId, householdId),
        isNull(transactions.deletedAt)
      ),
      with: { category: true, account: true, business: true, fundingBusiness: true },
    }),
    db.query.accounts.findMany({
      where: and(
        eq(accounts.householdId, householdId),
        isNull(accounts.deletedAt)
      ),
    }),
    db.query.householdMembers.findMany({
      where: and(
        eq(householdMembers.householdId, householdId),
        eq(householdMembers.isActive, true)
      ),
      with: { incomeSources: true },
    }),
    db.query.businessQuotes.findMany({
      where: and(
        eq(businessQuotes.householdId, householdId),
        isNull(businessQuotes.deletedAt)
      ),
      orderBy: (q, { desc }) => [desc(q.createdAt)],
    }),
  ]);

  const accMap = buildAccountsMap(accList);
  // D10 + P3: Atribución estricta por businessId y cálculo de fondos + deudas entre negocios
  const { byBusinessId } = computeBusinessFunds(bizList, txs, accMap);
  const monthNames = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

  return bizList.map((b) => {
    const bizNameClean = b.name.toLowerCase().trim();
    const fundSummary = byBusinessId[b.id];

    // Find all household members assigned to this business via incomeSources
    const assignedMembers = membersList.filter((m) =>
      (m.incomeSources || []).some(
        (s: any) => s.isActive !== false && s.name.toLowerCase().trim() === bizNameClean
      )
    );

    // D10: Atribución estricta por businessId (sin coincidencia por nombre de categoría)
    const bTxs = txs.filter((t) => t.businessId === b.id);
    // Movimientos donde este negocio fue financiador (para trazabilidad completa)
    const traceTxs = txs
      .filter((t) => t.businessId === b.id || t.fundingBusinessId === b.id)
      .sort((a, c) => new Date(c.date).getTime() - new Date(a.date).getTime());

    const income = centsToNumber(fundSummary?.pnlIncomeCents ?? 0);
    const expenses = centsToNumber(fundSummary?.pnlExpenseCents ?? 0);
    const pendingIncome = centsToNumber(fundSummary?.pendingIncomeCents ?? 0);
    const pendingExpenses = centsToNumber(fundSummary?.pendingExpenseCents ?? 0);
    const net = income - expenses;
    const projectedNet = (income + pendingIncome) - (expenses + pendingExpenses);
    const availableFund = centsToNumber(fundSummary?.availableFundCents ?? 0);
    const fundedIn = centsToNumber(fundSummary?.fundedInCents ?? 0);
    const fundedOut = centsToNumber(fundSummary?.fundedOutCents ?? 0);
    const intercompanyNet = centsToNumber(fundSummary?.intercompanyNetCents ?? 0);
    const intercompanyCounterparties = (fundSummary?.intercompanyCounterparties ?? []).map((cp) => ({
      businessId: cp.businessId,
      name: cp.name,
      net: centsToNumber(cp.netCents),
    }));

    const pendingList = bTxs
      .filter((t) => t.status === "pending")
      .map((t) => ({
        id: t.id,
        description: t.description,
        type: t.type,
        amount: String(t.amount),
        currency: t.currency,
        date: t.date instanceof Date ? t.date.toISOString() : String(t.date),
        dueDate: t.dueDate ? (t.dueDate instanceof Date ? t.dueDate.toISOString() : String(t.dueDate)) : null,
        counterparty: t.counterparty ?? null,
        accountId: t.accountId,
        categoryId: t.categoryId,
        memberId: t.memberId,
        businessId: t.businessId,
        fundingBusinessId: t.fundingBusinessId ?? null,
        status: t.status,
      }));

    const monthlyMap = new Map<string, { month: string; income: number; expenses: number; pendingIncome: number }>();
    bTxs.forEach((t) => {
      const d = new Date(t.date);
      const mKey = `${monthNames[d.getMonth()]} ${d.getFullYear().toString().slice(-2)}`;
      const cur = monthlyMap.get(mKey) ?? { month: mKey, income: 0, expenses: 0, pendingIncome: 0 };
      const cls = classifyTransaction(t, accMap);
      if (t.status === "pending" && t.type === "income") {
        cur.pendingIncome += centsToNumber(toCents(t.amount));
      } else {
        cur.income += centsToNumber(cls.pnlIncomeCents);
        cur.expenses += centsToNumber(cls.pnlExpenseCents);
      }
      monthlyMap.set(mKey, cur);
    });

    // Calculate Concept Pockets from transactions and quote breakdowns
    const pockets = {
      material: 0,
      energy: 0,
      wearRisk: 0,
      labor: 0,
      profitDraw: 0,
      overhead: 0,
    };

    bTxs.forEach((t) => {
      const amt = parseFloat(t.amount || "0");
      if (t.status === "pending") return;

      if (t.costBreakdown && typeof t.costBreakdown === "object") {
        const cb = t.costBreakdown as Record<string, number>;
        if (cb.material) pockets.material += Number(cb.material);
        if (cb.energy) pockets.energy += Number(cb.energy);
        if (cb.wearRisk) pockets.wearRisk += Number(cb.wearRisk);
        if (cb.labor) pockets.labor += Number(cb.labor);
        if (cb.profit) pockets.profitDraw += Number(cb.profit);
        if (cb.overhead) pockets.overhead += Number(cb.overhead);
      } else if (t.conceptType === "material") {
        pockets.material += amt;
      } else if (t.conceptType === "energy") {
        pockets.energy += amt;
      } else if (t.conceptType === "wear_equipment") {
        pockets.wearRisk += amt;
      } else if (t.conceptType === "labor" || t.conceptType === "labor_salary") {
        pockets.labor += amt;
      } else if (t.conceptType === "profit_draw" || t.conceptType === "transfer_draw") {
        pockets.profitDraw += amt;
      }
    });

    // Member Contribution Breakdown (usando classifyTransaction - D7)
    const memberMap = new Map<string, { memberId: string; name: string; avatarUrl?: string | null; income: number; expenses: number; net: number; count: number }>();
    bTxs.forEach((t) => {
      const memId = t.memberId || "unassigned";
      const memObj = membersList.find((m) => m.id === memId);
      const memName = memObj?.displayName || "Sin Asignar";
      const cur = memberMap.get(memId) ?? {
        memberId: memId,
        name: memName,
        avatarUrl: memObj?.avatarUrl,
        income: 0,
        expenses: 0,
        net: 0,
        count: 0,
      };
      const cls = classifyTransaction(t, accMap);
      const inc = centsToNumber(cls.pnlIncomeCents);
      const exp = centsToNumber(cls.pnlExpenseCents);
      cur.income += inc;
      cur.expenses += exp;
      cur.net += inc - exp;
      cur.count += 1;
      memberMap.set(memId, cur);
    });

    // Quotes Stats for this business
    const bQuotes = allQuotes.filter((q) => q.businessId === b.id);
    const quotesStats = {
      totalCount: bQuotes.length,
      quoteCount: bQuotes.filter((q) => q.paymentStatus === "quote").length,
      pendingCount: bQuotes.filter((q) => q.paymentStatus === "pending").length,
      partialCount: bQuotes.filter((q) => q.paymentStatus === "partial").length,
      paidCount: bQuotes.filter((q) => q.paymentStatus === "paid").length,
      totalQuoted: bQuotes.reduce((sum, q) => sum + parseFloat(q.totalAmount || "0"), 0),
      totalPaid: bQuotes.reduce((sum, q) => sum + parseFloat(q.paidAmount || "0"), 0),
      totalRemaining: bQuotes.reduce((sum, q) => sum + parseFloat(q.remainingAmount || "0"), 0),
    };

    const recentTraceability = traceTxs.slice(0, 15).map((t) => {
      const cls = classifyTransaction(t, accMap);
      return {
        id: t.id,
        date: t.date instanceof Date ? t.date.toISOString() : String(t.date),
        description: t.description,
        type: t.type,
        nature: cls.nature,
        natureLabel: cls.label,
        amount: String(t.amount),
        currency: t.currency,
        status: t.status,
        accountName: t.account?.name || "Cuenta",
        ownerBusinessId: t.businessId,
        ownerBusinessName: t.business?.name || null,
        fundingBusinessId: t.fundingBusinessId,
        fundingBusinessName: t.fundingBusiness?.name || null,
        isCrossBusiness: Boolean(t.businessId && t.fundingBusinessId && t.businessId !== t.fundingBusinessId),
      };
    });

    return {
      ...b,
      income,
      expenses,
      pendingIncome,
      pendingExpenses,
      net,
      projectedNet,
      availableFund,
      fundedIn,
      fundedOut,
      intercompanyNet,
      intercompanyCounterparties,
      recentTraceability,
      pockets,
      memberBreakdown: Array.from(memberMap.values()),
      quotesStats,
      quotes: bQuotes.slice(0, 5),
      transactions: bTxs.length,
      pendingCount: pendingList.length,
      pendingTransactions: pendingList,
      monthlyData: Array.from(monthlyMap.values()),
      members: assignedMembers.map((m) => ({
        id: m.id,
        displayName: m.displayName,
        role: m.role,
        avatarUrl: m.avatarUrl,
      })),
      memberIds: assignedMembers.map((m) => m.id),
    };
  });
}

export async function getIntercompanyDebts() {
  const { householdId } = await getAuthContext();
  const [bizList, txs, accList] = await Promise.all([
    db.query.businesses.findMany({
      where: and(eq(businesses.householdId, householdId), isNull(businesses.deletedAt)),
    }),
    db.query.transactions.findMany({
      where: and(eq(transactions.householdId, householdId), isNull(transactions.deletedAt)),
    }),
    db.query.accounts.findMany({
      where: and(eq(accounts.householdId, householdId), isNull(accounts.deletedAt)),
    }),
  ]);
  const { intercompanyDebts } = computeBusinessFunds(bizList, txs, buildAccountsMap(accList));
  return intercompanyDebts.map((d) => ({
    ...d,
    amount: centsToNumber(d.amountCents),
  }));
}

/**
 * Liquida una deuda entre negocios (ej. "Empresa B le paga a Copias").
 * Registra una transacción `intercompany` neutra en P&L y flujo consolidado del hogar,
 * que rebaja el fondo de `fromBusinessId`, sube el de `toBusinessId` y reduce la deuda neta.
 */
export async function settleIntercompanyDebt(data: {
  fromBusinessId: string;
  toBusinessId: string;
  amount: number | string;
  accountId: string;
  toAccountId?: string | null;
  date?: string;
  notes?: string;
}) {
  const ctx = await requireWriter();
  const { householdId } = ctx;

  if (data.fromBusinessId === data.toBusinessId) {
    return { success: false, error: "Los negocios de origen y destino deben ser distintos." };
  }

  const [fromBiz, toBiz] = await Promise.all([
    db.query.businesses.findFirst({
      where: and(eq(businesses.id, data.fromBusinessId), eq(businesses.householdId, householdId)),
    }),
    db.query.businesses.findFirst({
      where: and(eq(businesses.id, data.toBusinessId), eq(businesses.householdId, householdId)),
    }),
  ]);
  if (!fromBiz || !toBiz) {
    return { success: false, error: "Negocio no encontrado." };
  }

  const amountCents = toCents(data.amount);
  if (amountCents <= 0) {
    return { success: false, error: "El monto debe ser mayor a 0." };
  }

  const hasDifferentToAccount = Boolean(data.toAccountId && data.toAccountId !== data.accountId);
  const desc = `Liquidación entre negocios: ${fromBiz.name} → ${toBiz.name}${data.notes ? ` (${data.notes})` : ""}`;

  // Si hay cuenta destino distinta, mueve dinero real entre cuentas (validando disponible).
  // Si es en la misma cuenta real, solo reclasifica el fondo lógico entre negocios sin alterar el saldo bancario.
  const res = await postTransaction(ctx, {
    accountId: data.accountId,
    toAccountId: hasDifferentToAccount ? data.toAccountId : null,
    businessId: toBiz.id, // quien recibe el reembolso
    fundingBusinessId: fromBiz.id, // quien paga la deuda
    type: hasDifferentToAccount ? "transfer" : "expense",
    amount: fromCents(amountCents),
    description: desc,
    date: data.date || new Date().toISOString().split("T")[0],
    status: "cleared",
    conceptType: "intercompany",
    skipFundsCheck: !hasDifferentToAccount,
  });

  if (!res.success) return res;

  revalidatePath("/dashboard/businesses");
  revalidatePath("/dashboard/transactions");
  revalidatePath("/dashboard");
  return res;
}

export async function createBusiness(data: {
  name: string;
  description?: string;
  type?: string;
  currency?: string;
  memberIds?: string[];
  expectedMonthlyAmount?: string;
}) {
  const { userId, householdId } = await getAuthContext(true);
  const cleanName = data.name.trim();

  const [biz] = await db
    .insert(businesses)
    .values({
      id: createId(),
      householdId,
      name: cleanName,
      description: data.description,
      type: data.type,
      currency: data.currency ?? "DOP",
      isActive: true,
    })
    .returning();

  // Create both income and expense categories automatically
  try {
    await db.insert(categories).values([
      {
        id: createId(),
        householdId,
        name: cleanName,
        type: "income",
        color: "#10b981",
        icon: "building-2",
        isActive: true,
      },
      {
        id: createId(),
        householdId,
        name: cleanName,
        type: "expense",
        color: "#6366f1",
        icon: "building-2",
        isActive: true,
      },
    ]);
  } catch (catErr) {
    console.warn("Could not auto-create categories for business:", catErr);
  }

  // Determine target member IDs (if none provided, find current user's member ID)
  let targetMemberIds = data.memberIds || [];
  if (targetMemberIds.length === 0) {
    const currentMember = await db.query.householdMembers.findFirst({
      where: and(
        eq(householdMembers.householdId, householdId),
        eq(householdMembers.clerkUserId, userId)
      ),
    });
    if (currentMember) {
      targetMemberIds = [currentMember.id];
    }
  }

  // Create or activate memberIncomeSources for each assigned member
  for (const mId of targetMemberIds) {
    try {
      const existing = await db.query.memberIncomeSources.findFirst({
        where: and(
          eq(memberIncomeSources.memberId, mId),
          eq(memberIncomeSources.name, cleanName)
        ),
      });

      if (existing) {
        await db
          .update(memberIncomeSources)
          .set({
            isActive: true,
            type: "business",
            currency: data.currency || "DOP",
            expectedMonthlyAmount: data.expectedMonthlyAmount || existing.expectedMonthlyAmount,
          })
          .where(eq(memberIncomeSources.id, existing.id));
      } else {
        await db.insert(memberIncomeSources).values({
          id: createId(),
          memberId: mId,
          name: cleanName,
          type: "business",
          expectedMonthlyAmount: data.expectedMonthlyAmount || "0",
          currency: data.currency || "DOP",
          isActive: true,
        });
      }
    } catch (mErr) {
      console.warn("Error linking member to business:", mErr);
    }
  }

  try {
    revalidatePath("/dashboard/businesses");
    revalidatePath("/dashboard/categories");
    revalidatePath("/dashboard/members");
    revalidatePath("/dashboard/transactions");
    revalidatePath("/dashboard");
  } catch { }

  return { success: true, business: biz };
}

export async function updateBusiness(
  id: string,
  data: Partial<{
    name: string;
    description: string;
    type: string;
    currency: string;
    isActive: boolean;
    memberIds: string[];
    expectedMonthlyAmount: string;
  }>
) {
  const { householdId } = await getAuthContext(true);

  const current = await db.query.businesses.findFirst({
    where: and(eq(businesses.id, id), eq(businesses.householdId, householdId)),
  });

  if (!current) throw new Error("Negocio no encontrado");

  const newName = data.name ? data.name.trim() : current.name;

  if (data.name && data.name.trim() !== current.name) {
    try {
      await db
        .update(categories)
        .set({ name: newName })
        .where(and(eq(categories.householdId, householdId), eq(categories.name, current.name)));

      // Update existing income sources name
      const allMembers = await db.query.householdMembers.findMany({
        where: eq(householdMembers.householdId, householdId),
        with: { incomeSources: true },
      });

      for (const m of allMembers) {
        for (const s of m.incomeSources || []) {
          if (s.name.toLowerCase().trim() === current.name.toLowerCase().trim()) {
            await db
              .update(memberIncomeSources)
              .set({ name: newName })
              .where(eq(memberIncomeSources.id, s.id));
          }
        }
      }
    } catch (renameErr) {
      console.warn("Could not rename categories/sources for business:", renameErr);
    }
  }

  // Update member associations if memberIds is provided
  if (data.memberIds !== undefined) {
    const selectedSet = new Set(data.memberIds);
    const allMembers = await db.query.householdMembers.findMany({
      where: eq(householdMembers.householdId, householdId),
      with: { incomeSources: true },
    });

    for (const m of allMembers) {
      const existingSource = (m.incomeSources || []).find(
        (s: any) =>
          s.name.toLowerCase().trim() === current.name.toLowerCase().trim() ||
          s.name.toLowerCase().trim() === newName.toLowerCase().trim()
      );

      if (selectedSet.has(m.id)) {
        if (existingSource) {
          if (!existingSource.isActive || existingSource.name !== newName) {
            await db
              .update(memberIncomeSources)
              .set({ isActive: true, name: newName, currency: data.currency || current.currency || "DOP" })
              .where(eq(memberIncomeSources.id, existingSource.id));
          }
        } else {
          await db.insert(memberIncomeSources).values({
            id: createId(),
            memberId: m.id,
            name: newName,
            type: "business",
            expectedMonthlyAmount: data.expectedMonthlyAmount || "0",
            currency: data.currency || current.currency || "DOP",
            isActive: true,
          });
        }
      } else {
        if (existingSource && existingSource.isActive) {
          await db
            .update(memberIncomeSources)
            .set({ isActive: false })
            .where(eq(memberIncomeSources.id, existingSource.id));
        }
      }
    }
  }

  const { memberIds, expectedMonthlyAmount, ...bizUpdateData } = data;
  await db
    .update(businesses)
    .set({ ...bizUpdateData, name: newName })
    .where(and(eq(businesses.id, id), eq(businesses.householdId, householdId)));

  try {
    revalidatePath("/dashboard/businesses");
    revalidatePath("/dashboard/categories");
    revalidatePath("/dashboard/members");
    revalidatePath("/dashboard/transactions");
    revalidatePath("/dashboard");
  } catch { }

  return { success: true };
}

export async function deleteBusiness(id: string) {
  const { householdId } = await getAuthContext(true);

  const current = await db.query.businesses.findFirst({
    where: and(eq(businesses.id, id), eq(businesses.householdId, householdId)),
  });

  if (current) {
    try {
      await db
        .update(categories)
        .set({ deletedAt: new Date(), isActive: false })
        .where(and(eq(categories.householdId, householdId), eq(categories.name, current.name)));

      const allMembers = await db.query.householdMembers.findMany({
        where: eq(householdMembers.householdId, householdId),
        with: { incomeSources: true },
      });

      for (const m of allMembers) {
        for (const s of m.incomeSources || []) {
          if (s.name.toLowerCase().trim() === current.name.toLowerCase().trim()) {
            await db
              .update(memberIncomeSources)
              .set({ isActive: false })
              .where(eq(memberIncomeSources.id, s.id));
          }
        }
      }
    } catch (err) {
      console.warn("Error cleaning up business relations:", err);
    }
  }

  await db
    .update(businesses)
    .set({ deletedAt: new Date(), isActive: false })
    .where(and(eq(businesses.id, id), eq(businesses.householdId, householdId)));

  try {
    revalidatePath("/dashboard/businesses");
    revalidatePath("/dashboard/categories");
    revalidatePath("/dashboard/members");
    revalidatePath("/dashboard/transactions");
    revalidatePath("/dashboard");
  } catch { }

  return { success: true };
}

export async function getBusinessPL(businessId: string) {
  const { householdId } = await getAuthContext();

  const [txs, accList] = await Promise.all([
    db.query.transactions.findMany({
      where: and(
        eq(transactions.householdId, householdId),
        eq(transactions.businessId, businessId),
        isNull(transactions.deletedAt)
      ),
      orderBy: [desc(transactions.date)],
      with: { category: true, member: true, account: true, fundingBusiness: true },
    }),
    db.query.accounts.findMany({
      where: and(eq(accounts.householdId, householdId), isNull(accounts.deletedAt)),
    }),
  ]);

  const accMap = buildAccountsMap(accList);
  let incomeCents = 0;
  let expensesCents = 0;
  for (const t of txs) {
    const cls = classifyTransaction(t, accMap);
    incomeCents += cls.pnlIncomeCents;
    expensesCents += cls.pnlExpenseCents;
  }

  return {
    income: centsToNumber(incomeCents),
    expenses: centsToNumber(expensesCents),
    net: centsToNumber(incomeCents - expensesCents),
    transactions: txs,
  };
}

// ── Projects ──────────────────────────────────────────────────────────────────

export async function getProjects() {
  const { householdId } = await getAuthContext();
  return db.query.projects.findMany({
    where: and(eq(projects.householdId, householdId), isNull(projects.deletedAt)),
    orderBy: (p, { desc }) => [desc(p.createdAt)],
    with: { member: true, business: true },
  });
}

export async function createProject(data: {
  name: string; description?: string; budget?: number; currency?: string;
  startDate: string; endDate?: string; memberId?: string; businessId?: string;
}) {
  const { householdId } = await getAuthContext(true);
  const [proj] = await db.insert(projects).values({
    householdId,
    name: data.name,
    description: data.description ?? null,
    budget: data.budget?.toString() ?? null,
    currency: data.currency ?? "DOP",
    startDate: new Date(data.startDate),
    endDate: data.endDate ? new Date(data.endDate) : null,
    memberId: data.memberId ?? null,
    businessId: data.businessId ?? null,
    status: "active",
  }).returning();
  revalidatePath("/dashboard/projects");
  return { success: true, project: proj };
}

export async function updateProject(id: string, data: Partial<{
  name: string; description: string; budget: number; status: "active" | "paused" | "completed" | "cancelled"; endDate: string;
}>) {
  const { householdId } = await getAuthContext(true);
  await db.update(projects).set({
    ...data,
    budget: data.budget?.toString(),
    endDate: data.endDate ? new Date(data.endDate) : undefined,
    completedAt: data.status === "completed" ? new Date() : undefined,
  }).where(and(eq(projects.id, id), eq(projects.householdId, householdId)));
  revalidatePath("/dashboard/projects");
  return { success: true };
}

export async function deleteProject(id: string) {
  const { householdId } = await getAuthContext(true);
  await db.update(projects).set({ deletedAt: new Date() }).where(and(eq(projects.id, id), eq(projects.householdId, householdId)));
  revalidatePath("/dashboard/projects");
  return { success: true };
}

// ── Loans ─────────────────────────────────────────────────────────────────────

export async function getLoans() {
  const { householdId } = await getAuthContext();
  return db.query.loans.findMany({
    where: and(eq(loans.householdId, householdId), isNull(loans.deletedAt)),
    orderBy: (l, { desc }) => [desc(l.createdAt)],
    with: { payments: true, lenderMember: true, borrowerMember: true },
  });
}

export async function createLoan(data: {
  name: string; lenderType: "bank" | "person" | "internal_member"; lenderName?: string;
  lenderMemberId?: string; borrowerMemberId?: string; principalAmount: number;
  interestRate?: number; interestType?: "fixed" | "variable" | "none";
  monthlyPayment?: number; startDate: string; endDate?: string; currency?: string;
  accountId?: string; disburseToAccount?: boolean;
}) {
  const ctx = await requireWriter();
  const { householdId } = ctx;
  const principalCents = toCents(data.principalAmount);
  if (principalCents <= 0) {
    throw new Error("El monto principal del préstamo debe ser mayor a 0.");
  }

  const [loan] = await db
    .insert(loans)
    .values({
      householdId,
      name: data.name.trim(),
      lenderType: data.lenderType,
      lenderName: data.lenderName ?? null,
      lenderMemberId: data.lenderMemberId ?? null,
      borrowerMemberId: data.borrowerMemberId ?? null,
      principalAmount: fromCents(principalCents),
      remainingBalance: fromCents(principalCents),
      interestRate: (data.interestRate ?? 0).toString(),
      interestType: data.interestType ?? "fixed",
      monthlyPayment: data.monthlyPayment !== undefined ? fromCents(toCents(data.monthlyPayment)) : null,
      startDate: new Date(data.startDate),
      endDate: data.endDate ? new Date(data.endDate) : null,
      currency: (data.currency ?? "DOP").toUpperCase(),
      accountId: data.accountId ?? null,
    })
    .returning();

  // D9: Si se indicó cuenta de desembolso, registrar la entrada de efectivo como `loan_disbursement` (neutro en P&L)
  if (data.accountId && data.disburseToAccount !== false) {
    const disbRes = await postTransaction(ctx, {
      accountId: data.accountId,
      type: "income",
      amount: fromCents(principalCents),
      currency: loan.currency,
      description: `Desembolso Préstamo: ${loan.name}${loan.lenderName ? ` (${loan.lenderName})` : ""}`,
      date: data.startDate,
      status: "cleared",
      conceptType: "loan_disbursement",
      loanId: loan.id,
      memberId: data.borrowerMemberId || ctx.member?.id || null,
    });
    if (!disbRes.success) {
      // Revertir préstamo si falló el registro del desembolso
      await db.delete(loans).where(and(eq(loans.id, loan.id), eq(loans.householdId, householdId)));
      throw new Error(disbRes.error);
    }
  }

  revalidatePath("/dashboard/loans");
  revalidatePath("/dashboard/accounts");
  revalidatePath("/dashboard/transactions");
  revalidatePath("/dashboard");
  return { success: true, loan };
}

export async function registerLoanPayment(loanId: string, data: {
  amount: number;
  principalPaid: number;
  interestPaid: number;
  date: string;
  notes?: string;
  accountId: string;
  businessId?: string | null;
  fundingBusinessId?: string | null;
}) {
  const ctx = await requireWriter();
  const { householdId, currentMember } = {
    householdId: ctx.householdId,
    currentMember: ctx.member,
  };

  if (!data.accountId) {
    return {
      success: false,
      code: "INVALID_ACCOUNT",
      error: "Debes seleccionar la cuenta desde la cual se realizó el pago del préstamo.",
    };
  }

  const loan = await db.query.loans.findFirst({
    where: and(eq(loans.id, loanId), eq(loans.householdId, householdId), isNull(loans.deletedAt)),
  });
  if (!loan) {
    return { success: false, code: "NOT_FOUND", error: "Préstamo no encontrado en este hogar." };
  }

  const amountCents = toCents(data.amount);
  const interestCents = Math.max(0, toCents(data.interestPaid ?? 0));
  const principalCents =
    data.principalPaid !== undefined ? Math.max(0, toCents(data.principalPaid)) : amountCents - interestCents;

  try {
    validateLoanPaymentSplit(amountCents, principalCents, interestCents);
  } catch (err: any) {
    return { success: false, code: "INVALID_LOAN_PAYMENT", error: err.message };
  }

  const remainingCents = toCents(loan.remainingBalance);
  const newBalanceCents = Math.max(0, remainingCents - principalCents);
  const isSettled = newBalanceCents <= 1;

  const paymentId = createId();
  const txId = createId();
  const loanNameDesc = `${loan.name}${loan.lenderName ? ` (${loan.lenderName})` : ""}`;

  // Todo en un único db.batch() atómico: transacción + ajuste de cuenta/availableCredit +
  // actualización del préstamo + registro en loan_payments + auditoría.
  const loanUpdateStmt = db
    .update(loans)
    .set({
      remainingBalance: fromCents(newBalanceCents),
      isActive: !isSettled,
      updatedAt: new Date(),
    })
    .where(and(eq(loans.id, loanId), eq(loans.householdId, householdId)));

  const paymentInsertStmt = db.insert(loanPayments).values({
    id: paymentId,
    loanId,
    transactionId: txId,
    amount: fromCents(amountCents),
    principalPaid: fromCents(principalCents),
    interestPaid: fromCents(interestCents),
    date: new Date(data.date),
    notes: data.notes ?? null,
  });

  const paymentAuditStmt = buildAuditEntry({
    householdId,
    memberId: currentMember?.id,
    action: "create",
    entityType: "loan_payment",
    entityId: paymentId,
    newValues: {
      loanId,
      transactionId: txId,
      amount: fromCents(amountCents),
      principalPaid: fromCents(principalCents),
      interestPaid: fromCents(interestCents),
      newBalance: fromCents(newBalanceCents),
    },
  });

  const txRes = await postTransaction(
    ctx,
    {
      id: txId,
      accountId: data.accountId,
      businessId: data.businessId ?? null,
      fundingBusinessId: data.fundingBusinessId ?? null,
      memberId: currentMember?.id || null,
      type: "expense",
      amount: fromCents(amountCents),
      currency: loan.currency || "DOP",
      description: `Pago Préstamo: ${loanNameDesc}${data.notes ? ` — ${data.notes}` : ""}`,
      conceptType: "loan_payment",
      costBreakdown: {
        principal: centsToNumber(principalCents),
        interest: centsToNumber(interestCents),
      },
      loanId: loan.id,
      status: "cleared",
      date: data.date,
    },
    [loanUpdateStmt, paymentInsertStmt, paymentAuditStmt]
  );

  if (!txRes.success) {
    return txRes;
  }

  const payment = {
    id: paymentId,
    loanId,
    transactionId: txId,
    amount: fromCents(amountCents),
    principalPaid: fromCents(principalCents),
    interestPaid: fromCents(interestCents),
    date: new Date(data.date),
    notes: data.notes ?? null,
  };

  revalidatePath("/dashboard/loans");
  revalidatePath("/dashboard/accounts");
  revalidatePath("/dashboard/transactions");
  revalidatePath("/dashboard/reports");
  revalidatePath("/dashboard");
  return { success: true, payment, warnings: txRes.warnings };
}

export async function updateLoan(id: string, data: Partial<{
  name: string;
  lenderType: "bank" | "person" | "internal_member";
  lenderName: string | null;
  lenderMemberId: string | null;
  borrowerMemberId: string | null;
  principalAmount: number;
  remainingBalance: number;
  interestRate: number;
  interestType: "fixed" | "variable" | "none";
  monthlyPayment: number | null;
  startDate: string;
  endDate: string | null;
  currency: string;
  accountId: string | null;
}>) {
  const { householdId } = await getAuthContext(true);

  const updateData: any = {
    updatedAt: new Date(),
  };

  if (data.name !== undefined) updateData.name = data.name;
  if (data.lenderType !== undefined) updateData.lenderType = data.lenderType;
  if (data.lenderName !== undefined) updateData.lenderName = data.lenderName;
  if (data.lenderMemberId !== undefined) updateData.lenderMemberId = data.lenderMemberId;
  if (data.borrowerMemberId !== undefined) updateData.borrowerMemberId = data.borrowerMemberId;
  if (data.principalAmount !== undefined) updateData.principalAmount = data.principalAmount.toString();
  if (data.remainingBalance !== undefined) updateData.remainingBalance = data.remainingBalance.toString();
  if (data.interestRate !== undefined) updateData.interestRate = data.interestRate.toString();
  if (data.interestType !== undefined) updateData.interestType = data.interestType;
  if (data.monthlyPayment !== undefined) updateData.monthlyPayment = data.monthlyPayment !== null ? data.monthlyPayment.toString() : null;
  if (data.startDate !== undefined) updateData.startDate = new Date(data.startDate);
  if (data.endDate !== undefined) updateData.endDate = data.endDate ? new Date(data.endDate) : null;
  if (data.currency !== undefined) updateData.currency = data.currency;
  if (data.accountId !== undefined) updateData.accountId = data.accountId;

  const [updated] = await db
    .update(loans)
    .set(updateData)
    .where(and(eq(loans.id, id), eq(loans.householdId, householdId)))
    .returning();

  revalidatePath("/dashboard/loans");
  revalidatePath("/dashboard");
  return { success: true, loan: updated };
}

export async function deleteLoan(id: string) {
  const { householdId } = await getAuthContext(true);
  await db.update(loans).set({ deletedAt: new Date(), isActive: false }).where(and(eq(loans.id, id), eq(loans.householdId, householdId)));
  revalidatePath("/dashboard/loans");
  revalidatePath("/dashboard");
  return { success: true };
}

export async function calculateAmortization(
  principal: number, annualRate: number, monthlyPayment: number, startDate: Date
) {
  const rows = [];
  let balance = principal;
  const monthlyRate = annualRate / 100 / 12;
  const date = new Date(startDate);
  let month = 1;

  while (balance > 0.01 && month <= 360) {
    const interest = balance * monthlyRate;
    const principalPaid = Math.min(monthlyPayment - interest, balance);
    balance = Math.max(0, balance - principalPaid);
    rows.push({
      month,
      date: new Date(date),
      payment: monthlyPayment,
      principal: principalPaid,
      interest,
      balance,
    });
    date.setMonth(date.getMonth() + 1);
    month++;
    if (balance <= 0) break;
  }
  return rows;
}
