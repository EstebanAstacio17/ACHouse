"use client";

import { useState, useMemo, useEffect } from "react";
import {
  FileSpreadsheet, FileText, Download, Calendar, DollarSign,
  TrendingUp, TrendingDown, ArrowUpDown, PiggyBank, Check, AlertCircle,
  RefreshCw, CheckCircle2, Building2, User, Filter
} from "lucide-react";
import {
  ResponsiveContainer, AreaChart, Area, BarChart, Bar,
  XAxis, YAxis, Tooltip, Legend, CartesianGrid
} from "recharts";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import { useToast } from "@/components/ui/ToastContext";
import { getTransactions } from "@/lib/actions/transactions";
import {
  getAccounts,
  getAccountsAuditSummary,
  getReconciliationHistory,
  submitBankReconciliation,
  type AccountAuditRow,
} from "@/lib/actions/entities";
import { getLoans } from "@/lib/actions/businesses-projects-loans";
import { formatMoney } from "@/lib/geo";
import { buildAccountsMap, computeHouseholdPosition, computePeriodMetrics } from "@/lib/finance/metrics";
import { classifyTransaction } from "@/lib/finance/classify";
import { centsToNumber, isCreditAccountType } from "@/lib/finance/money";

interface ReconHistoryItem {
  id: string;
  accountName: string;
  currency: string;
  date: Date;
  expected: number;
  actual: number;
  diff: number;
  notes?: string | null;
  status: string;
}

export function ReportsClient() {
  const toast = useToast();
  const [tab, setTab] = useState<"reports" | "reconciliation">("reports");
  const [timeframe, setTimeframe] = useState<"month" | "quarter" | "year" | "all">("all");
  const [transactions, setTransactions] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [loans, setLoans] = useState<any[]>([]);
  const [auditRows, setAuditRows] = useState<AccountAuditRow[]>([]);
  const [loading, setLoading] = useState(true);

  // Reconciliation State
  const [selectedAccId, setSelectedAccId] = useState("");
  const [statementBalance, setStatementBalance] = useState("0");
  const [reconDate, setReconDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [reconNotes, setReconNotes] = useState("");
  const [applyAdjustment, setApplyAdjustment] = useState(true);
  const [submittingRecon, setSubmittingRecon] = useState(false);
  const [reconciliations, setReconciliations] = useState<ReconHistoryItem[]>([]);
  const [reconSuccess, setReconSuccess] = useState(false);

  const loadData = async () => {
    try {
      setLoading(true);
      const [txs, accs, lns, audits, history] = await Promise.all([
        getTransactions({ perPage: 0 }),
        getAccounts(),
        getLoans().catch(() => []),
        getAccountsAuditSummary().catch(() => []),
        getReconciliationHistory().catch(() => []),
      ]);
      setTransactions(txs);
      setAccounts(accs);
      setLoans(lns || []);
      setAuditRows(audits || []);
      setReconciliations(
        (history || []).map((h: any) => {
          const diffNum = parseFloat(String(h.difference ?? "0"));
          return {
            id: h.id,
            accountName: h.account?.name || "Cuenta",
            currency: h.account?.currency || "DOP",
            date: new Date(h.date),
            expected: parseFloat(String(h.expectedBalance ?? "0")),
            actual: parseFloat(String(h.actualBalance ?? "0")),
            diff: diffNum,
            notes: h.notes,
            status: Math.abs(diffNum) < 0.01 ? "matched" : "adjusted",
          };
        })
      );
      if (accs.length > 0 && !selectedAccId) {
        setSelectedAccId(accs[0].id);
        setStatementBalance(String(parseFloat(accs[0].balance ?? "0")));
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const reconciliationAccounts = useMemo(() => {
    return accounts.map(a => ({
      id: a.id,
      name: a.name,
      type: a.type,
      expectedBalance: parseFloat(a.balance ?? "0"),
      currency: a.currency ?? "DOP",
      creditLimit: a.creditLimit ? parseFloat(a.creditLimit) : null,
    }));
  }, [accounts]);

  const activeReconAccount = reconciliationAccounts.find(a => a.id === selectedAccId) || reconciliationAccounts[0] || {
    id: "none",
    name: "Sin cuentas",
    type: "checking",
    expectedBalance: 0,
    currency: "DOP",
    creditLimit: null,
  };

  const reportCurrency = accounts[0]?.currency || "DOP";
  const reconDifference = parseFloat(statementBalance || "0") - activeReconAccount.expectedBalance;
  const isMatched = Math.abs(reconDifference) < 0.01;

  const fmt = (n: number | string, curr = reportCurrency) => {
    return formatMoney(n, curr);
  };

  const scopedTransactions = useMemo(() => {
    if (timeframe === "all") return transactions;
    const now = new Date();
    const start =
      timeframe === "month"
        ? new Date(now.getFullYear(), now.getMonth(), 1)
        : timeframe === "quarter"
          ? new Date(now.getFullYear(), now.getMonth() - 2, 1)
          : new Date(now.getFullYear(), 0, 1);
    return transactions.filter(t => new Date(t.date) >= start);
  }, [transactions, timeframe]);

  const accountsMap = useMemo(() => buildAccountsMap(accounts), [accounts]);
  const position = useMemo(
    () => computeHouseholdPosition(accounts, loans, transactions, reportCurrency),
    [accounts, loans, transactions, reportCurrency]
  );
  const periodMetrics = useMemo(
    () => computePeriodMetrics(scopedTransactions, accountsMap, reportCurrency),
    [scopedTransactions, accountsMap, reportCurrency]
  );

  const totalIncome = centsToNumber(periodMetrics.primary.pnlIncomeCents);
  const totalExpense = centsToNumber(periodMetrics.primary.pnlExpenseCents);
  const debtPayments = centsToNumber(periodMetrics.primary.debtPaymentsCents);
  const cashIn = centsToNumber(periodMetrics.primary.cashInCents);
  const cashOut = centsToNumber(periodMetrics.primary.cashOutCents);
  const netCashFlow = centsToNumber(periodMetrics.primary.netCashFlowCents);
  const netFlow = totalIncome - totalExpense;
  const savingsRate = totalIncome > 0 ? ((netFlow / totalIncome) * 100) : 0;

  const categoryBreakdown = useMemo(() => {
    const catMap = new Map<string, { amount: number; color: string }>();

    scopedTransactions.forEach(t => {
      if (t.status === "pending") return;
      const cls = classifyTransaction(t, accountsMap);
      if (cls.pnlExpenseCents <= 0) return;
      const name = t.category?.name || (cls.nature === "debt_payment" ? "Intereses Préstamo" : "Otros Gastos");
      const color = t.category?.color || "#64748b";
      const amt = centsToNumber(cls.pnlExpenseCents);
      const existing = catMap.get(name) || { amount: 0, color };
      catMap.set(name, { amount: existing.amount + amt, color });
    });

    const total = Array.from(catMap.values()).reduce((s, c) => s + c.amount, 0);

    return Array.from(catMap.entries()).map(([category, info]) => ({
      category,
      amount: info.amount,
      percentage: total > 0 ? Math.round((info.amount / total) * 100) : 0,
      color: info.color,
    })).sort((a, b) => b.amount - a.amount);
  }, [scopedTransactions, accountsMap]);

  const monthlySeries = useMemo(() => {
    const monthMap = new Map<string, { ingresos: number; egresos: number; flujoCaja: number }>();

    scopedTransactions.forEach(t => {
      if (t.status === "pending") return;
      const monthKey = format(new Date(t.date), "MMM yyyy", { locale: es });
      const current = monthMap.get(monthKey) || { ingresos: 0, egresos: 0, flujoCaja: 0 };
      const cls = classifyTransaction(t, accountsMap);
      current.ingresos += centsToNumber(cls.pnlIncomeCents);
      current.egresos += centsToNumber(cls.pnlExpenseCents);
      current.flujoCaja += centsToNumber(cls.cashInCents - cls.cashOutCents);
      monthMap.set(monthKey, current);
    });

    const currentNetWorth = centsToNumber(position.primary.netWorthCents);

    return Array.from(monthMap.entries()).map(([month, data]) => ({
      month,
      ingresos: data.ingresos,
      egresos: data.egresos,
      flujo: data.flujoCaja,
      patrimonio: currentNetWorth,
    }));
  }, [scopedTransactions, accountsMap, position]);

  // Export to Excel
  const exportExcel = async () => {
    try {
      const XLSX = await import("xlsx");
      const data = categoryBreakdown.map(c => ({
        Categoría: c.category,
        Monto: c.amount,
        Porcentaje: `${c.percentage}%`,
      }));

      const ws = XLSX.utils.json_to_sheet(data.length > 0 ? data : [{ Info: "Sin gastos registrados" }]);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Gastos por Categoría");
      XLSX.writeFile(wb, `Reporte_Financiero_ACHouse_${format(new Date(), "yyyyMMdd")}.xlsx`);
      toast.success("Reporte en Excel descargado exitosamente");
    } catch (err: any) {
      toast.error("Error al exportar a Excel: " + (err?.message || ""));
    }
  };

  // Export to PDF
  const exportPDF = async () => {
    try {
      const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
        import("jspdf"),
        import("jspdf-autotable"),
      ]);
      const doc = new jsPDF();
      doc.setFontSize(18);
      doc.text("ACHouse — Reporte Financiero Consolidado", 14, 20);

      doc.setFontSize(10);
      doc.text(`Fecha de emisión: ${format(new Date(), "dd 'de' MMMM 'de' yyyy", { locale: es })}`, 14, 28);
      doc.text(`Hogar: ACHouse · Moneda: ${reportCurrency}`, 14, 34);

      // Summary block
      doc.setFontSize(12);
      doc.text("Resumen General", 14, 46);
      doc.setFontSize(10);
      doc.text(`Total Ingresos: ${fmt(totalIncome)}`, 14, 54);
      doc.text(`Total Egresos: ${fmt(totalExpense)}`, 14, 60);
      doc.text(`Flujo Neto: ${netFlow >= 0 ? "+" : ""}${fmt(netFlow)}`, 14, 66);
      doc.text(`Tasa de Ahorro: ${savingsRate.toFixed(1)}%`, 14, 72);

      // Table
      autoTable(doc, {
        startY: 80,
        head: [["Categoría", `Monto (${reportCurrency})`, "Distribución %"]],
        body: categoryBreakdown.length > 0
          ? categoryBreakdown.map(c => [c.category, fmt(c.amount), `${c.percentage}%`])
          : [["Sin datos", "$0.00", "0%"]],
        theme: "striped",
        headStyles: { fillColor: [99, 102, 241] },
      });

      doc.save(`Reporte_ACHouse_${format(new Date(), "yyyyMMdd")}.pdf`);
      toast.success("Reporte en PDF generado exitosamente");
    } catch (err: any) {
      toast.error("Error al generar PDF: " + (err?.message || ""));
    }
  };

  const handleSaveReconciliation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeReconAccount || activeReconAccount.id === "none") return;
    const parsedBal = parseFloat(statementBalance);
    if (isNaN(parsedBal)) {
      toast.error("Ingresa un saldo válido del extracto");
      return;
    }
    setSubmittingRecon(true);
    try {
      const res = await submitBankReconciliation({
        accountId: activeReconAccount.id,
        statementBalance: parsedBal,
        date: reconDate,
        notes: reconNotes,
        applyAdjustment: !isMatched && applyAdjustment,
      });
      if (!res.success) {
        toast.error((res as any).error || "Error al guardar la conciliación");
        return;
      }
      setReconSuccess(true);
      toast.success(
        !isMatched && applyAdjustment
          ? "Conciliación guardada y ajuste contable aplicado en base de datos"
          : "Conciliación bancaria guardada en el historial"
      );
      setReconNotes("");
      await loadData();
      setTimeout(() => setReconSuccess(false), 3000);
    } catch (err: any) {
      toast.error(err?.message || "Error al guardar la conciliación");
    } finally {
      setSubmittingRecon(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", flexWrap: "wrap", gap: "1rem" }}>
        <div className="page-header" style={{ marginBottom: 0 }}>
          <h1 className="page-title">Reportes y Conciliación</h1>
          <p className="page-subtitle">P&L consolidado, conciliación bancaria y exportación en PDF/Excel</p>
        </div>
        <div style={{ display: "flex", gap: "0.5rem" }}>
          <button className="btn btn-secondary btn-sm" onClick={exportExcel}>
            <FileSpreadsheet size={15} color="#22c55e" /> Exportar Excel
          </button>
          <button className="btn btn-primary btn-sm" onClick={exportPDF}>
            <FileText size={15} /> Exportar PDF
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.75rem", borderBottom: "1px solid var(--border-subtle)", paddingBottom: "0.5rem" }}>
        <div style={{ display: "flex", gap: "0.5rem" }}>
          <button
            onClick={() => setTab("reports")}
            className={`btn ${tab === "reports" ? "btn-primary" : "btn-ghost"}`}
          >
            <TrendingUp size={16} /> Reportes Financieros
          </button>
          <button
            onClick={() => setTab("reconciliation")}
            className={`btn ${tab === "reconciliation" ? "btn-primary" : "btn-ghost"}`}
          >
            <CheckCircle2 size={16} /> Módulo de Conciliación Bancaria
          </button>
        </div>

        {tab === "reports" && (
          <div style={{ display: "flex", gap: "0.25rem", background: "var(--bg-active)", padding: "0.2rem", borderRadius: "var(--radius-md)" }}>
            {[
              { id: "month", label: "Este Mes" },
              { id: "quarter", label: "Trimestre" },
              { id: "year", label: "Año" },
              { id: "all", label: "Todo" },
            ].map(tf => (
              <button
                key={tf.id}
                type="button"
                onClick={() => setTimeframe(tf.id as any)}
                className={`btn btn-sm ${timeframe === tf.id ? "btn-primary" : "btn-ghost"}`}
                style={{ fontSize: "0.75rem", padding: "0.25rem 0.65rem" }}
              >
                {tf.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Tab 1: Financial Reports */}
      {tab === "reports" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
          {/* Summary KPIs */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "1rem" }}>
            <div className="card" style={{ padding: "1.25rem" }}>
              <p style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", marginBottom: "0.25rem" }}>Ingresos (P&L)</p>
              <p style={{ fontSize: "1.4rem", fontWeight: 800, color: "var(--color-income)" }}>{fmt(totalIncome)}</p>
              <p style={{ fontSize: "0.7rem", color: "var(--text-tertiary)", marginTop: 4 }}>Entradas caja: {fmt(cashIn)}</p>
            </div>
            <div className="card" style={{ padding: "1.25rem" }}>
              <p style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", marginBottom: "0.25rem" }}>Gastos (P&L)</p>
              <p style={{ fontSize: "1.4rem", fontWeight: 800, color: "var(--color-expense)" }}>{fmt(totalExpense)}</p>
              <p style={{ fontSize: "0.7rem", color: "var(--text-tertiary)", marginTop: 4 }}>Pagos deuda: {fmt(debtPayments)}</p>
            </div>
            <div className="card" style={{ padding: "1.25rem" }}>
              <p style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", marginBottom: "0.25rem" }}>Flujo Neto de Caja</p>
              <p style={{ fontSize: "1.4rem", fontWeight: 800, color: netCashFlow >= 0 ? "var(--color-income)" : "var(--color-expense)" }}>
                {netCashFlow >= 0 ? "+" : "-"}{fmt(Math.abs(netCashFlow))}
              </p>
              <p style={{ fontSize: "0.7rem", color: "var(--text-tertiary)", marginTop: 4 }}>Salidas caja: {fmt(cashOut)}</p>
            </div>
            <div className="card" style={{ padding: "1.25rem" }}>
              <p style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", marginBottom: "0.25rem" }}>Patrimonio Neto</p>
              <p style={{ fontSize: "1.4rem", fontWeight: 800, color: "var(--accent)" }}>
                {fmt(centsToNumber(position.primary.netWorthCents))}
              </p>
              <p style={{ fontSize: "0.7rem", color: "var(--text-tertiary)", marginTop: 4 }}>Ahorro: {savingsRate.toFixed(1)}% · Deuda: {fmt(centsToNumber(position.primary.totalDebtCents))}</p>
            </div>
          </div>

          {/* Area Chart: Net Worth Trend */}
          <div className="card" style={{ padding: "1.5rem" }}>
            <h3 style={{ fontSize: "1rem", fontWeight: 700, marginBottom: "0.25rem" }}>
              Evolución de Ingresos, Egresos y Patrimonio Neto
            </h3>
            <p style={{ fontSize: "0.8125rem", color: "var(--text-muted)", marginBottom: "1rem" }}>
              Histórico consolidado
            </p>
            <div style={{ width: "100%", height: 300 }}>
              {monthlySeries.length === 0 ? (
                <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", color: "var(--text-secondary)", gap: "0.5rem" }}>
                  <TrendingUp size={32} style={{ opacity: 0.3 }} />
                  <p style={{ fontSize: "0.875rem", fontWeight: 600 }}>Sin historial de movimientos suficiente</p>
                  <p style={{ fontSize: "0.75rem", color: "var(--text-tertiary)" }}>El gráfico se generará de forma automática al registrar transacciones.</p>
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={monthlySeries} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                    <defs>
                      <linearGradient id="colorIngresos" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="var(--color-income)" stopOpacity={0.4} />
                        <stop offset="95%" stopColor="var(--color-income)" stopOpacity={0.0} />
                      </linearGradient>
                      <linearGradient id="colorEgresos" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="var(--color-expense)" stopOpacity={0.4} />
                        <stop offset="95%" stopColor="var(--color-expense)" stopOpacity={0.0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hair)" vertical={false} />
                    <XAxis dataKey="month" tickLine={false} tick={{ fill: "var(--text-secondary)", fontSize: 12 }} />
                    <YAxis tickLine={false} tick={{ fill: "var(--text-secondary)", fontSize: 12 }} tickFormatter={v => `$${v / 1000}k`} />
                    <Tooltip
                      contentStyle={{ background: "var(--bg-card)", border: "1px solid var(--border-subtle)", borderRadius: 8, color: "var(--text-primary)" }}
                    />
                    <Legend verticalAlign="top" align="right" wrapperStyle={{ paddingBottom: 15 }} />
                    <Area type="monotone" dataKey="ingresos" name="Ingresos" stroke="var(--color-income)" fillOpacity={1} fill="url(#colorIngresos)" strokeWidth={2} />
                    <Area type="monotone" dataKey="egresos" name="Egresos" stroke="var(--color-expense)" fillOpacity={1} fill="url(#colorEgresos)" strokeWidth={2} />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          {/* Breakdown Table */}
          <div className="card" style={{ padding: 0 }}>
            <div style={{ padding: "1.25rem 1.5rem", borderBottom: "1px solid var(--border-subtle)" }}>
              <h3 style={{ fontSize: "1rem", fontWeight: 700 }}>Desglose de Gastos por Categoría</h3>
            </div>
            <div className="table-container" style={{ border: "none", borderRadius: 0 }}>
              <table>
                <thead>
                  <tr>
                    <th>Categoría</th>
                    <th>Participación</th>
                    <th style={{ textAlign: "right" }}>Gasto Total</th>
                  </tr>
                </thead>
                <tbody>
                  {categoryBreakdown.length === 0 ? (
                    <tr>
                      <td colSpan={3} style={{ textAlign: "center", padding: "2.5rem 1rem", color: "var(--text-secondary)" }}>
                        No hay gastos clasificados por categoría en este periodo.
                      </td>
                    </tr>
                  ) : (
                    categoryBreakdown.map(c => (
                      <tr key={c.category}>
                        <td>
                          <span style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem", fontWeight: 600 }}>
                            <span style={{ width: 10, height: 10, borderRadius: "50%", background: c.color }} />
                            {c.category}
                          </span>
                        </td>
                        <td style={{ width: "40%" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
                            <div className="progress-bar" style={{ flex: 1, height: 7 }}>
                              <div className="progress-fill" style={{ width: `${c.percentage}%`, background: c.color }} />
                            </div>
                            <span style={{ fontSize: "0.75rem", color: "var(--text-muted)", width: 45 }}>{c.percentage}%</span>
                          </div>
                        </td>
                        <td style={{ textAlign: "right", fontWeight: 700 }}>{fmt(c.amount)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Bank Reconciliation */}
      {tab === "reconciliation" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
          {/* Internal Audit Summary (Accounts vs Transactions) */}
          <div className="card" style={{ padding: "1.25rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.75rem", marginBottom: "1rem" }}>
              <div>
                <h3 style={{ fontSize: "1rem", fontWeight: 700, margin: 0 }}>Cuadre Interno: Saldos de Cuentas vs. Transacciones</h3>
                <p style={{ fontSize: "0.78rem", color: "var(--text-muted)", margin: "0.2rem 0 0" }}>
                  Verifica en tiempo real que cada cuenta coincida exactamente con la suma de sus movimientos registrados.
                </p>
              </div>
              <button className="btn btn-secondary btn-sm" onClick={loadData} disabled={loading}>
                <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Actualizar Auditoría
              </button>
            </div>
            <div className="table-container" style={{ border: "none", borderRadius: 0 }}>
              <table>
                <thead>
                  <tr>
                    <th>Cuenta</th>
                    <th>Tipo</th>
                    <th style={{ textAlign: "right" }}>Saldo Guardado</th>
                    <th style={{ textAlign: "right" }}>Calculado (Movs.)</th>
                    <th style={{ textAlign: "right" }}>Diferencia</th>
                    <th style={{ textAlign: "center" }}>Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {auditRows.map(r => (
                    <tr key={r.accountId}>
                      <td style={{ fontWeight: 600 }}>{r.accountName}</td>
                      <td style={{ fontSize: "0.78rem", color: "var(--text-secondary)" }}>
                        {isCreditAccountType(r.accountType) ? "Tarjeta de Crédito" : r.accountType === "cash" ? "Efectivo" : r.accountType === "savings" ? "Ahorros" : "Corriente"}
                      </td>
                      <td style={{ textAlign: "right", fontWeight: 700, color: r.storedBalance < 0 ? "var(--color-expense)" : "var(--text-primary)" }}>
                        {r.storedBalance < 0 ? `-${fmt(Math.abs(r.storedBalance), r.currency)}` : fmt(r.storedBalance, r.currency)}
                      </td>
                      <td style={{ textAlign: "right", color: "var(--text-secondary)" }}>
                        {r.computedBalance < 0 ? `-${fmt(Math.abs(r.computedBalance), r.currency)}` : fmt(r.computedBalance, r.currency)}
                      </td>
                      <td style={{ textAlign: "right", fontWeight: 700, color: r.isReconciled ? "var(--color-income)" : "var(--color-expense)" }}>
                        {r.difference === 0 ? fmt(0, r.currency) : `${r.difference > 0 ? "+" : "-"}${fmt(Math.abs(r.difference), r.currency)}`}
                      </td>
                      <td style={{ textAlign: "center" }}>
                        <span
                          style={{
                            fontSize: "0.72rem",
                            fontWeight: 700,
                            padding: "0.18rem 0.5rem",
                            borderRadius: 999,
                            color: r.isReconciled ? "var(--color-income)" : "var(--color-expense)",
                            background: r.isReconciled ? "var(--color-income-dim)" : "var(--color-expense-dim)",
                          }}
                        >
                          {r.isReconciled ? `✓ Cuadrada (${r.txCount})` : "⚠ Descuadrada"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: "1.5rem", alignItems: "start" }}>
          {/* Reconciliation Form */}
          <div className="card" style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
            <h3 style={{ fontSize: "1.0625rem", fontWeight: 700 }}>Nueva Conciliación Bancaria</h3>
            <p style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
              Compara el saldo del sistema con el extracto bancario oficial. En tarjetas de crédito usa <strong>0</strong> si está pagada totalmente o valor <strong>negativo</strong> (ej. -25983) si hay deuda.
            </p>

            <form onSubmit={handleSaveReconciliation} style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <div className="form-group">
                <label className="label">Cuenta a conciliar</label>
                <select
                  className="input"
                  value={selectedAccId}
                  onChange={e => {
                    setSelectedAccId(e.target.value);
                    const acc = reconciliationAccounts.find(a => a.id === e.target.value);
                    if (acc) setStatementBalance(String(acc.expectedBalance));
                  }}
                >
                  {reconciliationAccounts.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.expectedBalance < 0 ? `-${fmt(Math.abs(a.expectedBalance), a.currency)}` : fmt(a.expectedBalance, a.currency)})
                    </option>
                  ))}
                </select>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
                <div className="form-group">
                  <label className="label">Saldo en Sistema (Actual)</label>
                  <input
                    className="input"
                    disabled
                    value={activeReconAccount.expectedBalance < 0
                      ? `-${fmt(Math.abs(activeReconAccount.expectedBalance), activeReconAccount.currency || reportCurrency)}`
                      : fmt(activeReconAccount.expectedBalance, activeReconAccount.currency || reportCurrency)}
                    style={{ background: "var(--surface-3)", color: activeReconAccount.expectedBalance < 0 ? "var(--color-expense)" : "var(--text-muted)", fontWeight: 700 }}
                  />
                </div>
                <div className="form-group">
                  <label className="label">
                    {isCreditAccountType(activeReconAccount.type) ? "Balance Real Tarjeta (0 o negativo) *" : "Saldo Extracto Bancario *"}
                  </label>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    required
                    value={statementBalance}
                    onChange={e => setStatementBalance(e.target.value)}
                    style={{ fontWeight: 700 }}
                  />
                </div>
              </div>

              {isCreditAccountType(activeReconAccount.type) && (
                <div style={{ display: "flex", gap: "0.5rem" }}>
                  <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: "0.73rem" }} onClick={() => setStatementBalance("0")}>
                    Tarjeta pagada totalmente (0.00)
                  </button>
                </div>
              )}

              {/* Difference calculation badge */}
              <div
                style={{
                  padding: "1rem",
                  borderRadius: "var(--radius-md)",
                  background: isMatched ? "var(--color-income-dim)" : "var(--color-expense-dim)",
                  border: `1px solid ${isMatched ? "var(--color-income-dim)" : "var(--color-expense-dim)"}`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                  {isMatched ? <CheckCircle2 size={18} color="var(--color-income)" /> : <AlertCircle size={18} color="var(--color-expense)" />}
                  <span style={{ fontSize: "0.875rem", fontWeight: 600, color: isMatched ? "var(--color-income)" : "var(--color-expense)" }}>
                    {isMatched ? "Saldo Cuadrado Perfecto" : `Diferencia de Descuadre`}
                  </span>
                </div>
                <span style={{ fontSize: "1.125rem", fontWeight: 800, color: isMatched ? "var(--color-income)" : "var(--color-expense)" }}>
                  {isMatched ? fmt(0, activeReconAccount.currency) : `${reconDifference >= 0 ? "+" : "-"}${fmt(Math.abs(reconDifference), activeReconAccount.currency)}`}
                </span>
              </div>

              {!isMatched && (
                <label style={{ display: "flex", alignItems: "flex-start", gap: "0.5rem", fontSize: "0.78rem", color: "var(--text-secondary)", cursor: "pointer", background: "var(--bg-active)", padding: "0.65rem 0.75rem", borderRadius: "var(--radius-sm)" }}>
                  <input
                    type="checkbox"
                    checked={applyAdjustment}
                    onChange={e => setApplyAdjustment(e.target.checked)}
                    style={{ marginTop: 2 }}
                  />
                  <span>
                    <strong>Generar Ajuste Contable automático</strong> (transacción <code>balance_adjustment</code> auditada para que el saldo de la cuenta coincida con el extracto y sus movimientos).
                  </span>
                </label>
              )}

              <div className="form-group">
                <label className="label">Fecha del extracto</label>
                <input className="input" type="date" value={reconDate} onChange={e => setReconDate(e.target.value)} />
              </div>

              <div className="form-group">
                <label className="label">Notas / Observaciones</label>
                <textarea
                  className="input"
                  rows={2}
                  placeholder="Notas de conciliación mensual..."
                  value={reconNotes}
                  onChange={e => setReconNotes(e.target.value)}
                  style={{ resize: "vertical" }}
                />
              </div>

              <button type="submit" className="btn btn-primary" style={{ marginTop: "0.5rem" }} disabled={submittingRecon}>
                <Check size={16} /> {submittingRecon ? "Guardando..." : "Guardar Registro de Conciliación"}
              </button>

              {reconSuccess && (
                <p style={{ color: "var(--color-income)", fontSize: "0.8125rem", textAlign: "center" }}>
                  ¡Conciliación registrada en base de datos!
                </p>
              )}
            </form>
          </div>

          {/* Past Reconciliations History */}
          <div className="card" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            <h3 style={{ fontSize: "1.0625rem", fontWeight: 700 }}>Historial de Conciliaciones</h3>
            <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
              {reconciliations.length === 0 ? (
                <div style={{ padding: "2rem 1rem", textAlign: "center", color: "var(--text-secondary)", fontSize: "0.8125rem" }}>
                  <CheckCircle2 size={24} style={{ margin: "0 auto 0.5rem", opacity: 0.3 }} />
                  No hay conciliaciones registradas aún en el historial.
                </div>
              ) : (
                reconciliations.map(r => (
                  <div
                    key={r.id}
                    style={{
                      padding: "0.875rem",
                      background: "var(--bg-card-alt)",
                      borderRadius: "var(--radius-md)",
                      border: "1px solid var(--border-subtle)",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "0.75rem",
                    }}
                  >
                    <div>
                      <p style={{ fontWeight: 600, fontSize: "0.875rem", margin: 0 }}>{r.accountName}</p>
                      <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", margin: "0.15rem 0 0" }}>
                        {format(r.date, "dd MMMM yyyy", { locale: es })}
                      </p>
                      {r.notes && (
                        <p style={{ fontSize: "0.72rem", color: "var(--text-tertiary)", margin: "0.2rem 0 0" }}>
                          {r.notes}
                        </p>
                      )}
                    </div>
                    <div style={{ textAlign: "right", flexShrink: 0 }}>
                      <span
                        style={{
                          fontSize: "0.75rem",
                          fontWeight: 600,
                          color: r.status === "matched" ? "var(--color-income)" : "var(--color-warning)",
                          background: r.status === "matched" ? "var(--color-income-dim)" : "var(--color-warning-dim)",
                          padding: "0.2rem 0.5rem",
                          borderRadius: 999,
                        }}
                      >
                        {r.status === "matched" ? "Cuadrado" : `Ajustado (${r.diff >= 0 ? "+" : "-"}${fmt(Math.abs(r.diff), r.currency)})`}
                      </span>
                      <p style={{ fontSize: "0.8125rem", fontWeight: 700, marginTop: "0.25rem", marginBottom: 0 }}>
                        {r.actual < 0 ? `-${fmt(Math.abs(r.actual), r.currency)}` : fmt(r.actual, r.currency)}
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
        </div>
      )}
    </div>
  );
}
