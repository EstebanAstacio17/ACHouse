import type { Metadata } from "next";
import {
  TrendingUp, TrendingDown, Wallet, ArrowUpDown,
  AlertCircle, CheckCircle2, ArrowRight,
  Plus, UserPlus, CreditCard, Zap, Clock,
  ChevronLeft, ChevronRight, Calendar,
} from "lucide-react";
import Link from "next/link";
import { MonthlyCashflowChart } from "@/components/charts/MonthlyCashflowChart";
import { CategoryDonutChart }  from "@/components/charts/CategoryDonutChart";
import { getAccounts } from "@/lib/actions/entities";
import { getTransactions } from "@/lib/actions/transactions";
import { getLoans } from "@/lib/actions/businesses-projects-loans";
import { getActiveHousehold } from "@/lib/household";
import { formatMoney } from "@/lib/geo";
import {
  buildAccountsMap,
  computeHouseholdPosition,
  computePeriodMetrics,
} from "@/lib/finance/metrics";
import { classifyTransaction } from "@/lib/finance/classify";
import { centsToNumber } from "@/lib/finance/money";

export const metadata: Metadata = {
  title: "Dashboard",
  description: "Panel principal de finanzas familiares ACHouse",
};

const quickActions = [
  { label: "Nueva Transacción",  icon: Plus,     href: "/dashboard/transactions",  color: "var(--accent)",        bg: "var(--accent-subtle)" },
  { label: "Añadir Cuenta",     icon: CreditCard, href: "/dashboard/accounts",     color: "var(--color-income)", bg: "var(--color-income-dim)" },
  { label: "Invitar Miembro",   icon: UserPlus,  href: "/dashboard/members",      color: "var(--color-warning)",bg: "var(--color-warning-dim)" },
  { label: "Ver Reportes",      icon: Zap,       href: "/dashboard/reports",      color: "var(--color-expense)",bg: "var(--color-expense-dim)" },
];

/* ═══════════════════════════════════════════════════════════════════════════ */
const CATEGORY_PALETTE = [
  "var(--accent)",
  "var(--color-expense)",
  "var(--color-warning)",
  "var(--color-income)",
  "#8b5cf6",
  "#06b6d4",
  "#f43f5e",
  "#eab308",
  "#64748b",
];

const MONTH_SHORT = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
const MONTH_FULL = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"
];

export default async function DashboardPage({
  searchParams,
}: {
  searchParams?: Promise<{ month?: string; year?: string }>;
}) {
  const params = searchParams ? await searchParams : {};
  const now = new Date();
  const currentMonth = now.getMonth();
  const currentYear = now.getFullYear();

  // Selected month and year (default to current month)
  const selectedMonth = params?.month !== undefined ? parseInt(params.month, 10) : currentMonth;
  const selectedYear = params?.year !== undefined ? parseInt(params.year, 10) : currentYear;
  const isCurrentMonth = selectedMonth === currentMonth && selectedYear === currentYear;

  // Navigation targets
  const prevDate = new Date(selectedYear, selectedMonth - 1, 1);
  const prevMonth = prevDate.getMonth();
  const prevYear = prevDate.getFullYear();

  const nextDate = new Date(selectedYear, selectedMonth + 1, 1);
  const nextMonth = nextDate.getMonth();
  const nextYear = nextDate.getFullYear();

  let accountsList: any[] = [];
  let txList: any[] = [];
  let loansList: any[] = [];
  let household: any = null;

  try {
    const [accs, txs, lns, h] = await Promise.all([
      getAccounts(),
      getTransactions({ perPage: 0 }),
      getLoans().catch(() => []),
      getActiveHousehold(),
    ]);
    accountsList = accs || [];
    txList = txs || [];
    loansList = lns || [];
    household = h;
  } catch {
    // If not onboarded yet
  }

  const defaultCurrency = household?.defaultCurrency || "DOP";
  const accMap = buildAccountsMap(accountsList);
  const position = computeHouseholdPosition(accountsList, loansList, txList, defaultCurrency, now);

  // Dinero propio disponible (cuentas activo; límite de tarjeta cuenta como 0)
  const totalBalance = centsToNumber(position.primary.ownCashCents);
  const cardDebt = centsToNumber(position.primary.cardDebtCents);
  const cardSurplus = centsToNumber(position.primary.cardSurplusCents);
  const loanDebt = centsToNumber(position.primary.loanDebtCents);
  const totalDebt = centsToNumber(position.primary.totalDebtCents);
  const availableCredit = centsToNumber(position.primary.availableCreditCents);
  const pendingIncomeTotal = centsToNumber(position.primary.receivablesCents);
  const pendingIncomeCount = position.primary.receivablesCount;
  const pendingPayablesTotal = centsToNumber(position.primary.payablesCents);
  const pendingPayablesCount = position.primary.payablesCount;
  const netWorth = centsToNumber(position.primary.netWorthCents);

  // Transacciones del mes seleccionado
  const thisMonthTxs = txList.filter(t => {
    const d = new Date(t.date);
    return d.getMonth() === selectedMonth && d.getFullYear() === selectedYear;
  });

  const monthMetrics = computePeriodMetrics(thisMonthTxs, accMap, defaultCurrency);
  const monthIncome = centsToNumber(monthMetrics.primary.pnlIncomeCents);
  const monthExpense = centsToNumber(monthMetrics.primary.pnlExpenseCents);
  const monthDebtPayments = centsToNumber(monthMetrics.primary.debtPaymentsCents);
  const netFlow = centsToNumber(monthMetrics.primary.netCashFlowCents);

  // Compute 6 months of historical cashflow usando clasificador único
  const monthlyCashflowData = Array.from({ length: 6 }).map((_, idx) => {
    const d = new Date(selectedYear, selectedMonth - (5 - idx), 1);
    const m = d.getMonth();
    const y = d.getFullYear();
    const label = `${MONTH_SHORT[m]} ${y.toString().slice(-2)}`;

    const slice = txList.filter(t => {
      const td = new Date(t.date);
      return td.getMonth() === m && td.getFullYear() === y;
    });
    const met = computePeriodMetrics(slice, accMap, defaultCurrency);

    return {
      month: label,
      ingresos: centsToNumber(met.primary.pnlIncomeCents),
      egresos: centsToNumber(met.primary.pnlExpenseCents),
      flujo: centsToNumber(met.primary.netCashFlowCents),
    };
  });

  // Compute category expense breakdown (P&L real, sin pagos de tarjeta duplicados)
  const categoryTotals: Record<string, number> = {};
  thisMonthTxs
    .filter(t => t.status !== "pending")
    .forEach(t => {
      const cls = classifyTransaction(t, accMap);
      if (cls.pnlExpenseCents <= 0) return;
      const catName = t.category?.name || (cls.nature === "debt_payment" ? "Intereses Préstamo" : "Otros");
      categoryTotals[catName] = (categoryTotals[catName] || 0) + centsToNumber(cls.pnlExpenseCents);
    });

  const categoryExpenseData = Object.entries(categoryTotals)
    .sort((a, b) => b[1] - a[1])
    .map(([name, value], idx) => ({
      name,
      value,
      color: CATEGORY_PALETTE[idx % CATEGORY_PALETTE.length],
    }));

  // Dynamic Financial Health Score
  let healthScore = 100;
  let healthLabel = "Excelente";
  let healthDesc = "Listo para registrar tus primeros datos";

  if (monthIncome > 0 || monthExpense > 0) {
    if (monthIncome > 0) {
      const savingsRate = netFlow / monthIncome;
      if (savingsRate >= 0.3) {
        healthScore = Math.min(100, Math.round(85 + savingsRate * 15));
        healthLabel = "Excelente";
        healthDesc = `Ahorro del ${(savingsRate * 100).toFixed(0)}% de tus ingresos`;
      } else if (savingsRate >= 0.1) {
        healthScore = Math.round(70 + (savingsRate - 0.1) * 75);
        healthLabel = "Saludable";
        healthDesc = `Ahorro del ${(savingsRate * 100).toFixed(0)}% este mes`;
      } else if (savingsRate >= 0) {
        healthScore = Math.round(60 + savingsRate * 100);
        healthLabel = "Aceptable";
        healthDesc = "Gastos equilibrados con ingresos";
      } else {
        healthScore = Math.max(25, Math.round(60 + savingsRate * 40));
        healthLabel = "Déficit";
        healthDesc = "Los egresos superan los ingresos este mes";
      }
    } else {
      healthScore = 40;
      healthLabel = "Atención";
      healthDesc = "Egresos registrados sin ingresos este mes";
    }
  }

  const CIRCUMFERENCE = 2 * Math.PI * 44;
  const dash = (healthScore / 100) * CIRCUMFERENCE;

  const fmtCurrency = (n: number | string, curr = defaultCurrency) => {
    return formatMoney(n, curr);
  };

  const kpis = [
    {
      label: "Dinero Disponible (Propio)",
      value: fmtCurrency(totalBalance),
      change: totalDebt > 0 ? `Deuda: ${fmtCurrency(totalDebt)}` : (cardSurplus > 0 ? `A favor TC: ${fmtCurrency(cardSurplus)}` : "Sin deudas"),
      positive: totalBalance >= 0,
      icon: Wallet,
      color: "var(--accent)",
      bg: "var(--accent-subtle)",
      border: "var(--accent-glow)",
      sub: availableCredit > 0 ? `Patrimonio: ${fmtCurrency(netWorth)} · Disp. banco: ${fmtCurrency(availableCredit)}` : `Patrimonio neto: ${fmtCurrency(netWorth)}`,
    },
    {
      label: isCurrentMonth ? "Ingresos del Mes" : `Ingresos (${MONTH_SHORT[selectedMonth]})`,
      value: fmtCurrency(monthIncome),
      change: `${monthMetrics.primary.incomeCount} ingresos`,
      positive: true,
      icon: TrendingUp,
      color: "var(--color-income)",
      bg: "var(--color-income-dim)",
      border: "var(--color-income-dim)",
      sub: pendingIncomeCount > 0 ? `Por cobrar: ${fmtCurrency(pendingIncomeTotal)} (${pendingIncomeCount})` : (isCurrentMonth ? "Mes en curso" : `${MONTH_SHORT[selectedMonth]} ${selectedYear}`),
    },
    {
      label: isCurrentMonth ? "Gastos del Mes (P&L)" : `Gastos (${MONTH_SHORT[selectedMonth]})`,
      value: fmtCurrency(monthExpense),
      change: monthDebtPayments > 0 ? `Pagos deuda: ${fmtCurrency(monthDebtPayments)}` : `${monthMetrics.primary.expenseCount} gastos`,
      positive: false,
      icon: TrendingDown,
      color: "var(--color-expense)",
      bg: "var(--color-expense-dim)",
      border: "var(--color-expense-dim)",
      sub: pendingPayablesCount > 0 ? `Por pagar: ${fmtCurrency(pendingPayablesTotal)} (${pendingPayablesCount})` : "Sin duplicar pagos de tarjeta",
    },
    {
      label: isCurrentMonth ? "Flujo Neto de Caja" : `Flujo Caja (${MONTH_SHORT[selectedMonth]})`,
      value: fmtCurrency(netFlow),
      change: netFlow >= 0 ? "Superávit" : "Déficit",
      positive: netFlow >= 0,
      icon: ArrowUpDown,
      color: netFlow >= 0 ? "var(--color-income)" : "var(--color-warning)",
      bg: netFlow >= 0 ? "var(--color-income-dim)" : "var(--color-warning-dim)",
      border: netFlow >= 0 ? "var(--color-income-dim)" : "var(--color-warning-dim)",
      sub: "Entradas − Salidas de efectivo",
    },
  ];

  const monthDisplayTxs = thisMonthTxs.length > 0 ? thisMonthTxs : txList;
  const recentTransactions = monthDisplayTxs.slice(0, 8).map(t => ({
    id: t.id,
    description: t.description,
    category: t.category?.name || "General",
    amount: parseFloat(t.amount || "0"),
    date: new Date(t.date).toLocaleDateString("es-ES", { day: "2-digit", month: "short" }),
    member: t.member?.displayName || "Hogar",
    type: t.type as "income" | "expense",
    status: t.status as "cleared" | "pending" | "reconciled",
  }));

  const upcomingAlerts: Array<{ label: string; date: string; days: number; type: "warning" | "info" }> = accountsList
    .filter(a => a.type === "credit" && a.paymentDueDay)
    .map(a => ({
      label: `Pago Tarjeta: ${a.name}`,
      date: `Día ${a.paymentDueDay} de cada mes`,
      days: Math.max(1, (a.paymentDueDay! - now.getDate() + 30) % 30),
      type: "warning" as const,
    }));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>

      {/* ── Page header ───────────────────────────────────────────────── */}
      <div
        style={{
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "1rem",
        }}
      >
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.625rem", flexWrap: "wrap" }}>
            <h1 className="page-title" style={{ margin: 0 }}>Dashboard</h1>

            {/* Selector de Mes */}
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.25rem",
                background: "var(--bg-card)",
                padding: "0.2rem 0.4rem",
                borderRadius: "var(--radius-lg)",
                border: "1px solid var(--border-default)",
              }}
            >
              <Link
                href={`/dashboard?month=${prevMonth}&year=${prevYear}`}
                className="btn btn-ghost btn-icon btn-sm"
                title={`Mes anterior (${MONTH_FULL[prevMonth]} ${prevYear})`}
                style={{ width: 28, height: 28 }}
              >
                <ChevronLeft size={16} />
              </Link>
              <span style={{ fontSize: "0.875rem", fontWeight: 700, padding: "0 0.25rem", color: "var(--text-primary)" }}>
                {MONTH_FULL[selectedMonth]} {selectedYear}
              </span>
              <Link
                href={`/dashboard?month=${nextMonth}&year=${nextYear}`}
                className="btn btn-ghost btn-icon btn-sm"
                title={`Mes siguiente (${MONTH_FULL[nextMonth]} ${nextYear})`}
                style={{ width: 28, height: 28 }}
              >
                <ChevronRight size={16} />
              </Link>
            </div>

            {isCurrentMonth ? (
              <span
                style={{
                  fontSize: "0.72rem",
                  fontWeight: 700,
                  background: "var(--accent-subtle)",
                  color: "var(--accent)",
                  padding: "0.2rem 0.6rem",
                  borderRadius: "var(--radius-full)",
                  border: "1px solid var(--accent-glow)",
                }}
              >
                Mes en curso
              </span>
            ) : (
              <Link
                href="/dashboard"
                className="btn btn-ghost btn-sm"
                style={{ fontSize: "0.75rem", color: "var(--accent)", textDecoration: "underline", padding: "0.2rem 0.5rem" }}
              >
                Volver al mes en curso
              </Link>
            )}
          </div>
          <p className="page-subtitle" style={{ marginTop: "0.25rem" }}>
            {MONTH_FULL[selectedMonth]} {selectedYear} · {household?.name || "Mi Hogar"}
          </p>
        </div>

        {/* Quick Actions */}
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          {quickActions.map((qa) => (
            <Link
              key={qa.href}
              href={qa.href}
              className="btn btn-secondary"
              style={{ fontSize: "0.8125rem", gap: "0.4rem", borderRadius: "var(--radius-md)" }}
            >
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 6,
                  background: qa.bg,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <qa.icon size={12} color={qa.color} strokeWidth={2.5} />
              </span>
              {qa.label}
            </Link>
          ))}
        </div>
      </div>

      {/* ── KPI Grid ──────────────────────────────────────────────────── */}
      <div className="grid-kpi">
        {kpis.map((kpi, i) => (
          <div
            key={kpi.label}
            className="kpi-card animate-fade-in-up"
            style={{ animationDelay: `${i * 70}ms` }}
          >
            {/* Top row: label + icon */}
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: "1.125rem" }}>
              <p style={{ fontSize: "0.78rem", color: "var(--text-secondary)", fontWeight: 600, letterSpacing: "0.01em", textTransform: "uppercase" }}>
                {kpi.label}
              </p>
              <div
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 10,
                  background: kpi.bg,
                  border: `1px solid ${kpi.border}`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <kpi.icon size={17} color={kpi.color} strokeWidth={2} />
              </div>
            </div>

            {/* Value */}
            <p style={{
              fontSize: "1.875rem",
              fontWeight: 800,
              color: "var(--text-primary)",
              lineHeight: 1,
              letterSpacing: "-0.04em",
              marginBottom: "0.75rem",
              fontVariantNumeric: "tabular-nums",
            }}>
              {kpi.value}
            </p>

            {/* Change badge */}
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <span style={{
                fontSize: "0.73rem",
                fontWeight: 700,
                color: kpi.positive ? "var(--color-income)" : "var(--color-expense)",
                background: kpi.positive ? "var(--color-income-dim)" : "var(--color-expense-dim)",
                padding: "0.125rem 0.5rem",
                borderRadius: "var(--radius-full)",
              }}>
                {kpi.change}
              </span>
              <span style={{ fontSize: "0.73rem", color: "var(--text-tertiary)" }}>{kpi.sub}</span>
            </div>

            {/* Bottom accent line */}
            <div style={{
              position: "absolute",
              bottom: 0,
              left: 0,
              right: 0,
              height: 2,
              borderRadius: "0 0 var(--radius-xl) var(--radius-xl)",
              background: `linear-gradient(90deg, ${kpi.color}40, ${kpi.color}00)`,
            }} />
          </div>
        ))}
      </div>

      {/* ── Pending Receivables Banner ─────────────────────────────────── */}
      {pendingIncomeTotal > 0 && (
        <div
          className="animate-fade-in-up"
          style={{
            background: "var(--color-warning-dim)",
            border: "1px solid rgba(245, 158, 11, 0.35)",
            borderRadius: "var(--radius-lg)",
            padding: "1rem 1.25rem",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "1rem",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "0.875rem" }}>
            <div
              style={{
                width: 42,
                height: 42,
                borderRadius: 12,
                background: "var(--color-warning)",
                color: "#fff",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
                boxShadow: "0 4px 10px rgba(245, 158, 11, 0.3)",
              }}
            >
              <Clock size={22} />
            </div>
            <div>
              <p style={{ fontWeight: 800, fontSize: "0.95rem", margin: 0, color: "var(--text-primary)" }}>
                Tienes {pendingIncomeCount} cobro{pendingIncomeCount === 1 ? "" : "s"} pendiente{pendingIncomeCount === 1 ? "" : "s"} por entrar ({fmtCurrency(pendingIncomeTotal)})
              </p>
              <p style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", margin: "0.15rem 0 0" }}>
                Dinero adeudado por clientes o negocios. <strong>Se mantiene pendiente</strong> sin importar el mes hasta que se registre como cobrado.
              </p>
            </div>
          </div>
          <Link
            href="/dashboard/transactions?status=pending"
            className="btn btn-primary btn-sm"
            style={{
              background: "var(--color-warning)",
              borderColor: "var(--color-warning)",
              color: "#fff",
              fontWeight: 700,
              textDecoration: "none",
              display: "inline-flex",
              alignItems: "center",
              gap: "0.375rem",
              padding: "0.5rem 1rem",
              borderRadius: "var(--radius-md)",
            }}
          >
            Ver y Confirmar Cobros ({pendingIncomeCount}) <ArrowRight size={14} />
          </Link>
        </div>
      )}

      {/* ── Charts Row + Health Score ──────────────────────────────── */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 240px", gap: "1rem", alignItems: "stretch" }}>
        <MonthlyCashflowChart data={monthlyCashflowData} currency={defaultCurrency} />
        <CategoryDonutChart data={categoryExpenseData} currency={defaultCurrency} />

        {/* Financial Health Score */}
        <div
          className="card animate-fade-in-up"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            textAlign: "center",
            gap: "0.75rem",
            animationDelay: "200ms",
          }}
        >
          <p style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
            Salud Financiera
          </p>

          {/* SVG Arc ring */}
          <div style={{ position: "relative", width: 110, height: 110 }}>
            <svg width="110" height="110" style={{ transform: "rotate(-90deg)" }}>
              {/* Track */}
              <circle
                cx="55" cy="55" r="44"
                fill="none"
                stroke="var(--bg-hover)"
                strokeWidth="8"
              />
              {/* Progress */}
              <circle
                cx="55" cy="55" r="44"
                fill="none"
                stroke="url(#healthGrad)"
                strokeWidth="8"
                strokeLinecap="round"
                strokeDasharray={`${dash} ${CIRCUMFERENCE}`}
                style={{ transition: "stroke-dasharray 1.2s var(--ease-apple)" }}
              />
              <defs>
                <linearGradient id="healthGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor={healthScore >= 70 ? "var(--color-income)" : healthScore >= 50 ? "var(--color-warning)" : "var(--color-expense)"} />
                  <stop offset="100%" stopColor="var(--accent)" />
                </linearGradient>
              </defs>
            </svg>
            {/* Center label */}
            <div style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
            }}>
              <span style={{ fontSize: "1.625rem", fontWeight: 800, letterSpacing: "-0.04em", lineHeight: 1 }}>
                {healthScore}
              </span>
              <span style={{ fontSize: "0.65rem", color: "var(--text-tertiary)", marginTop: 2 }}>/ 100</span>
            </div>
          </div>

          <div>
            <p style={{
              fontWeight: 700,
              fontSize: "0.875rem",
              color: healthScore >= 70 ? "var(--color-income)" : healthScore >= 50 ? "var(--color-warning)" : "var(--color-expense)",
              letterSpacing: "-0.015em"
            }}>
              {healthLabel}
            </p>
            <p style={{ fontSize: "0.73rem", color: "var(--text-tertiary)", marginTop: 2, lineHeight: 1.4 }}>
              {healthDesc}
            </p>
          </div>
        </div>
      </div>

      {/* ── Main Content Grid ──────────────────────────────────────── */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 300px", gap: "1rem", alignItems: "start" }}>

        {/* Recent Transactions */}
        <div className="card animate-fade-in-up" style={{ padding: 0, animationDelay: "120ms" }}>
          <div style={{
            padding: "1.125rem 1.5rem",
            borderBottom: "1px solid var(--border-hair)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}>
            <h2 style={{ fontWeight: 700, fontSize: "0.9375rem", letterSpacing: "-0.02em" }}>
              Transacciones Recientes
            </h2>
            <Link href="/dashboard/transactions" className="btn btn-ghost btn-sm" style={{ gap: "0.25rem", fontSize: "0.78rem" }}>
              Ver todas <ArrowRight size={13} />
            </Link>
          </div>
          <div className="table-container" style={{ border: "none", borderRadius: 0 }}>
            <table>
              <thead>
                <tr>
                  <th>Descripción</th>
                  <th>Categoría</th>
                  <th>Miembro</th>
                  <th>Fecha</th>
                  <th style={{ textAlign: "right" }}>Monto</th>
                </tr>
              </thead>
              <tbody>
                {recentTransactions.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: "center", padding: "2.5rem 1rem", color: "var(--text-secondary)" }}>
                      No hay transacciones registradas aún.
                    </td>
                  </tr>
                ) : (
                  recentTransactions.map((tx) => (
                    <tr key={tx.id}>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                          <span style={{ fontWeight: 600, fontSize: "0.875rem" }}>{tx.description}</span>
                          {tx.status === "pending" && (
                            <span style={{
                              fontSize: "0.6875rem",
                              fontWeight: 700,
                              background: "var(--color-warning-dim)",
                              color: "var(--color-warning)",
                              border: "1px solid var(--border-subtle)",
                              padding: "0.1rem 0.4rem",
                              borderRadius: 4,
                            }}>
                              ⏳ Por Cobrar
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <span className="chip">{tx.category}</span>
                      </td>
                      <td style={{ color: "var(--text-secondary)", fontSize: "0.8125rem" }}>
                        {tx.member}
                      </td>
                      <td style={{ color: "var(--text-tertiary)", fontSize: "0.78rem", whiteSpace: "nowrap" }}>
                        {tx.date}
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <span className={tx.status === "pending" ? "" : (tx.type === "income" ? "amount-income" : "amount-expense")} style={{ color: tx.status === "pending" ? "var(--color-warning)" : undefined, fontWeight: 700 }}>
                          {tx.type === "income" ? "+" : "-"}
                          {fmtCurrency(Math.abs(tx.amount))}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Right: Upcoming Alerts */}
        <div className="card animate-fade-in-up" style={{ animationDelay: "180ms" }}>
          <h2 style={{ fontWeight: 700, fontSize: "0.9375rem", letterSpacing: "-0.02em", marginBottom: "1rem" }}>
            Próximos Vencimientos
          </h2>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.625rem" }}>
            {upcomingAlerts.length === 0 ? (
              <div style={{ padding: "1.5rem 1rem", textAlign: "center", color: "var(--text-secondary)", fontSize: "0.8125rem" }}>
                <CheckCircle2 size={24} style={{ margin: "0 auto 0.5rem", opacity: 0.3 }} />
                <p style={{ fontWeight: 600 }}>Sin vencimientos pendientes</p>
                <p style={{ fontSize: "0.72rem", color: "var(--text-tertiary)", marginTop: 2 }}>No hay pagos programados próximos.</p>
              </div>
            ) : (
              upcomingAlerts.map((alert) => (
                <div
                  key={alert.label}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "0.75rem",
                    background: "var(--bg-hover)",
                    borderRadius: "var(--radius-lg)",
                    border: `1px solid ${alert.type === "warning" ? "rgba(251,146,60,0.25)" : "var(--border-hair)"}`,
                    gap: "0.75rem",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", minWidth: 0 }}>
                    {alert.type === "warning"
                      ? <AlertCircle size={14} color="var(--color-warning)" strokeWidth={2} style={{ flexShrink: 0 }} />
                      : <CheckCircle2 size={14} color="var(--accent)" strokeWidth={2} style={{ flexShrink: 0 }} />
                    }
                    <div style={{ minWidth: 0 }}>
                      <p style={{ fontSize: "0.8125rem", fontWeight: 500, letterSpacing: "-0.01em", lineHeight: 1.3 }} className="truncate">
                        {alert.label}
                      </p>
                      <p style={{ fontSize: "0.7rem", color: "var(--text-tertiary)", marginTop: 2 }}>
                        {alert.date}
                      </p>
                    </div>
                  </div>
                  <span style={{
                    fontSize: "0.7rem",
                    fontWeight: 700,
                    color: alert.type === "warning" ? "var(--color-warning)" : "var(--text-tertiary)",
                    background: alert.type === "warning" ? "rgba(251,146,60,0.12)" : "var(--bg-active)",
                    padding: "0.2rem 0.5rem",
                    borderRadius: "var(--radius-full)",
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}>
                    {alert.days}d
                  </span>
                </div>
              ))
            )}
          </div>

          {/* Link to full calendar */}
          <Link
            href="/dashboard/reports"
            className="btn btn-ghost btn-sm"
            style={{ width: "100%", marginTop: "0.75rem", fontSize: "0.78rem", justifyContent: "center" }}
          >
            Ver todos los vencimientos
          </Link>
        </div>
      </div>
    </div>
  );
}
