"use client";

import { useState, useMemo, useEffect } from "react";
import Link from "next/link";
import {
  Plus, CreditCard, Banknote, User, Building2, Calendar, DollarSign,
  CheckCircle2, AlertCircle, Clock, FileSpreadsheet, Check, X, Wallet, Trash2, Pencil
} from "lucide-react";
import { format, addMonths } from "date-fns";
import { es } from "date-fns/locale";
import { useToast } from "@/components/ui/ToastContext";
import { getLoans, createLoan, updateLoan, registerLoanPayment, deleteLoan } from "@/lib/actions/businesses-projects-loans";
import { payCreditCard } from "@/lib/actions/cards";
import { getAccounts, createAccount, deleteAccount, updateAccount, getMembers } from "@/lib/actions/entities";
import { formatMoney } from "@/lib/geo";
import { getCreditCardState } from "@/lib/finance/money";
import { useSafeBackdropClose } from "@/lib/useSafeBackdropClose";

// ─── Types ────────────────────────────────────────────────────────────────────
export interface LoanItem {
  id: string;
  name: string;
  lenderType: "bank" | "person" | "internal_member";
  lenderName?: string | null;
  borrowerName?: string | null;
  principalAmount: number;
  remainingBalance: number;
  interestRate: number;
  interestType: "fixed" | "variable" | "none";
  monthlyPayment: number;
  startDate: Date;
  endDate: Date;
  currency: string;
  isActive?: boolean;
  disburseAccountId?: string | null;
}

export interface CreditCardItem {
  id: string;
  name: string;
  /** Balance contable real: < 0 deuda, = 0 al día, > 0 saldo a favor (P2) */
  rawBalance: number;
  /** Deuda actual (>= 0) */
  balance: number;
  /** Saldo a favor por sobrepago (>= 0, P2) */
  surplus: number;
  creditLimit: number;
  /** Disponible real = creditLimit + rawBalance */
  availableCredit: number;
  statementDay: number;
  paymentDueDay: number;
  minimumPayment: number;
  currency: string;
}

function mapCreditCardAccount(c: any): CreditCardItem {
  const st = getCreditCardState({ balance: c.balance, creditLimit: c.creditLimit });
  return {
    id: c.id,
    name: c.name,
    rawBalance: st.balanceCents / 100,
    balance: st.debtCents / 100,
    surplus: st.surplusCents / 100,
    creditLimit: st.creditLimitCents / 100,
    availableCredit: st.availableCents / 100,
    statementDay: c.statementDay ?? 15,
    paymentDueDay: c.paymentDueDay ?? 25,
    minimumPayment: parseFloat(c.minimumPayment ?? "0"),
    currency: c.currency ?? "DOP",
  };
}

// ─── Modal: Nuevo / Editar Préstamo ───────────────────────────────────────────
function LoanModal({
  onClose,
  onSave,
  members = [],
  assetAccounts = [],
  defaultCurrency = "DOP",
  initialData,
}: {
  onClose: () => void;
  onSave: (loan: Partial<LoanItem>) => void;
  members?: Array<{ id: string; name: string }>;
  assetAccounts?: Array<{ id: string; name: string; balance: number; currency?: string }>;
  defaultCurrency?: string;
  initialData?: LoanItem | null;
}) {
  const backdropProps = useSafeBackdropClose(onClose);
  const [name, setName] = useState(initialData?.name ?? "");
  const [lenderType, setLenderType] = useState<"bank" | "person" | "internal_member">(initialData?.lenderType ?? "bank");
  const [lenderName, setLenderName] = useState(initialData?.lenderName ?? "");
  const [borrowerName, setBorrowerName] = useState(initialData?.borrowerName ?? "");
  const [principal, setPrincipal] = useState(initialData ? String(initialData.principalAmount) : "");
  const [remainingBalance, setRemainingBalance] = useState(initialData ? String(initialData.remainingBalance) : "");
  const [currency, setCurrency] = useState(initialData?.currency ?? defaultCurrency);
  const [rate, setRate] = useState(initialData ? String(initialData.interestRate) : "0");
  const [termMonths, setTermMonths] = useState("36");
  const [startDate, setStartDate] = useState(initialData ? format(initialData.startDate, "yyyy-MM-dd") : format(new Date(), "yyyy-MM-dd"));
  const [disburseAccountId, setDisburseAccountId] = useState("");

  const calculatedPayment = useMemo(() => {
    const p = parseFloat(principal);
    const r = (parseFloat(rate) || 0) / 100 / 12;
    const n = parseInt(termMonths, 10);
    if (!p || !n) return initialData?.monthlyPayment ?? 0;
    if (r === 0) return p / n;
    return (p * (r * Math.pow(1 + r, n))) / (Math.pow(1 + r, n) - 1);
  }, [principal, rate, termMonths, initialData]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name || !principal) return;

    const p = parseFloat(principal);
    const rem = remainingBalance ? parseFloat(remainingBalance) : p;
    const n = parseInt(termMonths, 10) || 12;
    const start = new Date(startDate);
    const end = addMonths(start, n);

    onSave({
      id: initialData?.id,
      name,
      lenderType,
      lenderName: lenderType === "bank" || lenderType === "person" ? lenderName : lenderName || (members[0]?.name ?? null),
      borrowerName: lenderType === "internal_member" ? borrowerName || (members[1]?.name ?? members[0]?.name ?? null) : null,
      principalAmount: p,
      remainingBalance: isNaN(rem) ? p : rem,
      interestRate: parseFloat(rate) || 0,
      interestType: parseFloat(rate) > 0 ? "fixed" : "none",
      monthlyPayment: calculatedPayment || initialData?.monthlyPayment || 0,
      startDate: start,
      endDate: end,
      currency,
      disburseAccountId: !initialData && disburseAccountId ? disburseAccountId : null,
    });
    onClose();
  };

  return (
    <div className="overlay" style={{ display: "flex", alignItems: "center", justifyContent: "center" }} {...backdropProps}>
      <div className="modal" style={{ width: "min(520px, 95vw)" }}>
        <div className="modal-header">
          <h2 style={{ fontWeight: 700, fontSize: "1.0625rem" }}>
            {initialData ? "Editar Préstamo" : "Registrar Préstamo"}
          </h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose}><X size={18} /></button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            <div className="form-group">
              <label className="label">Nombre del préstamo *</label>
              <input className="input" required placeholder="Ej: Préstamo Auto, Préstamo Personal..." value={name} onChange={e => setName(e.target.value)} />
            </div>

            <div className="form-group">
              <label className="label">Tipo de prestamista</label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "0.5rem" }}>
                {[
                  { id: "bank", label: "Banco", icon: Building2 },
                  { id: "person", label: "Externo / Persona", icon: User },
                  { id: "internal_member", label: "Préstamo Interno", icon: Wallet },
                ].map(t => (
                  <button
                    type="button"
                    key={t.id}
                    onClick={() => setLenderType(t.id as any)}
                    className={`btn btn-sm ${lenderType === t.id ? "btn-primary" : "btn-secondary"}`}
                    style={{ fontSize: "0.75rem", padding: "0.5rem 0.25rem" }}
                  >
                    <t.icon size={13} /> {t.label}
                  </button>
                ))}
              </div>
            </div>

            {lenderType === "internal_member" ? (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
                <div className="form-group">
                  <label className="label">Prestamista (Miembro)</label>
                  <select className="input" value={lenderName} onChange={e => setLenderName(e.target.value)}>
                    <option value="">Selecciona miembro...</option>
                    {members.map(m => (
                      <option key={m.id} value={m.name}>{m.name}</option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label className="label">Prestatario (Miembro)</label>
                  <select className="input" value={borrowerName} onChange={e => setBorrowerName(e.target.value)}>
                    <option value="">Selecciona miembro...</option>
                    {members.map(m => (
                      <option key={m.id} value={m.name}>{m.name}</option>
                    ))}
                  </select>
                </div>
              </div>
            ) : (
              <div className="form-group">
                <label className="label">Nombre de la entidad / prestamista</label>
                <input className="input" placeholder="Ej: Banco Popular, BHD, Familiar..." value={lenderName} onChange={e => setLenderName(e.target.value)} />
              </div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
              <div className="form-group">
                <label className="label"><DollarSign size={12} style={{ display: "inline" }} />Monto Principal *</label>
                <input className="input" type="number" step="0.01" required placeholder="0.00" value={principal} onChange={e => setPrincipal(e.target.value)} />
              </div>
              <div className="form-group">
                <label className="label"><DollarSign size={12} style={{ display: "inline" }} />Saldo Restante</label>
                <input className="input" type="number" step="0.01" placeholder={principal || "0.00"} value={remainingBalance} onChange={e => setRemainingBalance(e.target.value)} />
              </div>
              <div className="form-group">
                <label className="label">Moneda</label>
                <select className="input" value={currency} onChange={e => setCurrency(e.target.value)}>
                  <option value="DOP">DOP (RD$)</option>
                  <option value="USD">USD ($)</option>
                  <option value="EUR">EUR (€)</option>
                  <option value="MXN">MXN ($)</option>
                  <option value="HNL">HNL (L)</option>
                  <option value="COP">COP ($)</option>
                </select>
              </div>
              <div className="form-group">
                <label className="label">Tasa de interés anual (%)</label>
                <input className="input" type="number" step="0.1" placeholder="0.0" value={rate} onChange={e => setRate(e.target.value)} />
              </div>
              <div className="form-group">
                <label className="label">Plazo (Meses)</label>
                <input className="input" type="number" min="1" placeholder="36" value={termMonths} onChange={e => setTermMonths(e.target.value)} />
              </div>
              <div className="form-group">
                <label className="label"><Calendar size={12} style={{ display: "inline" }} />Fecha de inicio</label>
                <input className="input" type="date" value={startDate} onChange={e => setStartDate(e.target.value)} />
              </div>
            </div>

            {!initialData && assetAccounts.length > 0 && (
              <div className="form-group">
                <label className="label">Cuenta de desembolso (Opcional — si recibiste el dinero ahora)</label>
                <select className="input" value={disburseAccountId} onChange={e => setDisburseAccountId(e.target.value)}>
                  <option value="">No registrar desembolso (préstamo existente)</option>
                  {assetAccounts.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.name} (Saldo: {formatMoney(a.balance, a.currency || currency)})
                    </option>
                  ))}
                </select>
                {disburseAccountId && (
                  <p style={{ fontSize: "0.72rem", color: "var(--text-secondary)", marginTop: 4 }}>
                    El dinero entrará a la cuenta seleccionada como <strong>financiamiento</strong> (no se contabiliza como ingreso en el Estado de Resultados).
                  </p>
                )}
              </div>
            )}

            {calculatedPayment > 0 && (
              <div style={{ padding: "0.875rem", background: "var(--bg-active)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: "0.8125rem", color: "var(--text-secondary)" }}>Cuota mensual estimada:</span>
                <span style={{ fontSize: "1.125rem", fontWeight: 800, color: "var(--color-income)" }}>
                  {formatMoney(calculatedPayment, currency)} / mes
                </span>
              </div>
            )}
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancelar</button>
            <button type="submit" className="btn btn-primary">
              <Check size={15} /> {initialData ? "Actualizar Préstamo" : "Guardar Préstamo"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ─── Modal: Nueva / Editar Tarjeta de Crédito ─────────────────────────────────
function CardModal({
  onClose,
  onSave,
  defaultCurrency = "DOP",
  initialData,
}: {
  onClose: () => void;
  onSave: (card: Partial<CreditCardItem>) => void;
  defaultCurrency?: string;
  initialData?: CreditCardItem | null;
}) {
  const backdropProps = useSafeBackdropClose(onClose);
  const [name, setName] = useState(initialData?.name ?? "");
  const [creditLimit, setCreditLimit] = useState(initialData ? String(initialData.creditLimit) : "10000");
  const [debt, setDebt] = useState(initialData ? String(initialData.balance) : "0");
  const [statementDay, setStatementDay] = useState(initialData?.statementDay ? String(initialData.statementDay) : "15");
  const [paymentDueDay, setPaymentDueDay] = useState(initialData?.paymentDueDay ? String(initialData.paymentDueDay) : "25");
  const [minimumPayment, setMinimumPayment] = useState(initialData?.minimumPayment ? String(initialData.minimumPayment) : "0");
  const [currency, setCurrency] = useState(initialData?.currency ?? defaultCurrency);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    const limitNum = Math.max(0, parseFloat(creditLimit) || 0);
    const debtNum = Math.max(0, parseFloat(debt) || 0);

    onSave({
      id: initialData?.id,
      name: name.trim(),
      creditLimit: limitNum,
      balance: debtNum,
      rawBalance: -debtNum,
      surplus: 0,
      availableCredit: Math.max(0, limitNum - debtNum),
      statementDay: parseInt(statementDay, 10) || 15,
      paymentDueDay: parseInt(paymentDueDay, 10) || 25,
      minimumPayment: Math.max(0, parseFloat(minimumPayment) || 0),
      currency,
    });
    onClose();
  };

  return (
    <div className="overlay" style={{ display: "flex", alignItems: "center", justifyContent: "center" }} {...backdropProps}>
      <div className="modal" style={{ width: "min(500px, 95vw)" }}>
        <div className="modal-header">
          <h2 style={{ fontWeight: 700, fontSize: "1.0625rem" }}>
            {initialData ? "Editar Tarjeta de Crédito" : "Añadir Tarjeta de Crédito"}
          </h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose}><X size={18} /></button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            <div className="form-group">
              <label className="label">Nombre de la Tarjeta o Banco *</label>
              <input
                className="input"
                required
                placeholder="Ej: Tarjeta Amarilla Belki, Visa Platinum..."
                value={name}
                onChange={e => setName(e.target.value)}
              />
            </div>

            <div style={{ display: "grid", gridTemplateColumns: initialData ? "1fr" : "1fr 1fr", gap: "0.75rem" }}>
              <div className="form-group">
                <label className="label">Límite de crédito (del banco)</label>
                <input
                  className="input"
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={creditLimit}
                  onChange={e => setCreditLimit(e.target.value)}
                />
              </div>
              {!initialData && (
                <div className="form-group">
                  <label className="label">Deuda actual (0 si está al día)</label>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    min="0"
                    value={debt}
                    onChange={e => setDebt(e.target.value)}
                  />
                </div>
              )}
            </div>
            {initialData && (
              <p style={{ fontSize: "0.73rem", color: "var(--text-tertiary)", marginTop: "-0.35rem" }}>
                El disponible se recalcula automáticamente con tus compras y pagos. Para corregir la deuda manualmente usa <strong>Cuentas → Ajustar</strong>.
              </p>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "0.75rem" }}>
              <div className="form-group">
                <label className="label">Día de corte</label>
                <input
                  className="input"
                  type="number"
                  min="1"
                  max="31"
                  value={statementDay}
                  onChange={e => setStatementDay(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label className="label">Día límite pago</label>
                <input
                  className="input"
                  type="number"
                  min="1"
                  max="31"
                  value={paymentDueDay}
                  onChange={e => setPaymentDueDay(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label className="label">Pago mínimo</label>
                <input
                  className="input"
                  type="number"
                  step="0.01"
                  min="0"
                  value={minimumPayment}
                  onChange={e => setMinimumPayment(e.target.value)}
                />
              </div>
            </div>

            <div className="form-group">
              <label className="label">Moneda</label>
              <select className="input" value={currency} onChange={e => setCurrency(e.target.value)}>
                <option value="DOP">DOP (RD$)</option>
                <option value="USD">USD ($)</option>
                <option value="EUR">EUR (€)</option>
              </select>
            </div>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancelar</button>
            <button type="submit" className="btn btn-primary">
              <Check size={15} /> {initialData ? "Actualizar Tarjeta" : "Guardar Tarjeta"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ─── Modal: Pagar Cuota de Préstamo ───────────────────────────────────────────
function PayLoanModal({
  loan,
  onClose,
  onPay,
  accounts = [],
}: {
  loan: LoanItem;
  onClose: () => void;
  onPay: (loanId: string, amount: number, principalPaid: number, interestPaid: number, accountId: string) => void;
  accounts?: Array<{ id: string; name: string; balance: number; currency?: string }>;
}) {
  const backdropProps = useSafeBackdropClose(onClose);
  const suggestedInterest = useMemo(() => {
    const monthlyRate = (loan.interestRate || 0) / 100 / 12;
    return Number((loan.remainingBalance * monthlyRate).toFixed(2));
  }, [loan.remainingBalance, loan.interestRate]);
  const initialTotal = loan.monthlyPayment > 0 ? loan.monthlyPayment : loan.remainingBalance;
  const initialPrincipal = Math.max(0, Number((initialTotal - suggestedInterest).toFixed(2)));

  const [principalPaid, setPrincipalPaid] = useState(String(initialPrincipal.toFixed(2)));
  const [interestPaid, setInterestPaid] = useState(String(suggestedInterest.toFixed(2)));
  const [accountId, setAccountId] = useState(accounts[0]?.id || "");

  const numPrincipal = Math.max(0, parseFloat(principalPaid) || 0);
  const numInterest = Math.max(0, parseFloat(interestPaid) || 0);
  const totalAmount = Number((numPrincipal + numInterest).toFixed(2));
  const selectedAcc = accounts.find(a => a.id === accountId);
  const insufficient = selectedAcc ? totalAmount > selectedAcc.balance : true;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!accountId || totalAmount <= 0 || insufficient) return;
    onPay(loan.id, totalAmount, numPrincipal, numInterest, accountId);
    onClose();
  };

  return (
    <div className="overlay" style={{ display: "flex", alignItems: "center", justifyContent: "center" }} {...backdropProps}>
      <div className="modal" style={{ width: "min(480px, 95vw)" }}>
        <div className="modal-header">
          <h2 style={{ fontWeight: 700, fontSize: "1.0625rem" }}>Registrar Pago: {loan.name}</h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose}><X size={18} /></button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            <div className="form-group">
              <label className="label">Cuenta de débito *</label>
              <select className="input" required value={accountId} onChange={e => setAccountId(e.target.value)}>
                {accounts.length === 0 ? (
                  <option value="">No hay cuentas con fondos disponibles</option>
                ) : (
                  accounts.map(a => (
                    <option key={a.id} value={a.id}>{a.name} (Saldo: {formatMoney(a.balance, a.currency || loan.currency || "DOP")})</option>
                  ))
                )}
              </select>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
              <div className="form-group">
                <label className="label">Abono a Capital</label>
                <input
                  className="input"
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={principalPaid}
                  onChange={e => setPrincipalPaid(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label className="label">Interés (Gasto P&L)</label>
                <input
                  className="input"
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={interestPaid}
                  onChange={e => setInterestPaid(e.target.value)}
                />
              </div>
            </div>
            <div style={{ background: "var(--bg-active)", padding: "0.75rem 1rem", borderRadius: "var(--radius-md)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: "0.8125rem", color: "var(--text-secondary)" }}>Total a debitar de cuenta:</span>
              <strong style={{ fontSize: "1.0625rem", color: "var(--text-primary)" }}>
                {formatMoney(totalAmount, loan.currency || "DOP")}
              </strong>
            </div>

            {insufficient && selectedAcc && (
              <div style={{ padding: "0.75rem", borderRadius: "var(--radius-md)", background: "var(--color-expense-dim)", border: "1px solid var(--color-expense)", fontSize: "0.78rem", color: "var(--color-expense)" }}>
                <strong>Balance insuficiente:</strong> "{selectedAcc.name}" posee {formatMoney(selectedAcc.balance, selectedAcc.currency || loan.currency || "DOP")} y se requieren {formatMoney(totalAmount, loan.currency || "DOP")}. Registre primero el ingreso o la transferencia hacia esta cuenta.{" "}
                <Link href="/dashboard/transactions" style={{ textDecoration: "underline", fontWeight: 700, color: "inherit" }}>
                  Ir a Transacciones
                </Link>
              </div>
            )}

            <p style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
              Saldo actual adeudado: <strong>{formatMoney(loan.remainingBalance, loan.currency || "DOP")}</strong>.
              El capital ({formatMoney(numPrincipal, loan.currency || "DOP")}) reduce la deuda y solo el interés ({formatMoney(numInterest, loan.currency || "DOP")}) cuenta como gasto.
            </p>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancelar</button>
            <button type="submit" className="btn btn-primary" disabled={!accountId || totalAmount <= 0 || insufficient}>
              <Check size={15} /> Confirmar Pago ({formatMoney(totalAmount, loan.currency || "DOP")})
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ─── Modal: Pagar Tarjeta de Crédito ──────────────────────────────────────────
function PayCardModal({
  card,
  onClose,
  onPay,
  accounts = [],
}: {
  card: CreditCardItem;
  onClose: () => void;
  onPay: (cardId: string, amount: number, accountId: string) => void;
  accounts?: Array<{ id: string; name: string; balance: number; currency?: string }>;
}) {
  const backdropProps = useSafeBackdropClose(onClose);
  const [payType, setPayType] = useState<"total" | "minimum" | "custom">(card.balance > 0 ? "total" : "custom");
  const [customAmount, setCustomAmount] = useState("");
  const [accountId, setAccountId] = useState(accounts[0]?.id || "");

  const finalAmount =
    payType === "total"
      ? card.balance
      : payType === "minimum"
        ? Math.min(card.minimumPayment, card.balance > 0 ? card.balance : card.minimumPayment)
        : Math.max(0, parseFloat(customAmount) || 0);

  const selectedAcc = accounts.find(a => a.id === accountId);
  const insufficient = selectedAcc ? finalAmount > selectedAcc.balance : true;
  // P2: sobrepago permitido — mostrar saldo a favor resultante
  const surplusAfterPay =
    finalAmount > card.balance ? card.surplus + (finalAmount - card.balance) : 0;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!accountId || finalAmount <= 0 || insufficient) return;
    onPay(card.id, finalAmount, accountId);
    onClose();
  };

  return (
    <div className="overlay" style={{ display: "flex", alignItems: "center", justifyContent: "center" }} {...backdropProps}>
      <div className="modal" style={{ width: "min(500px, 95vw)" }}>
        <div className="modal-header">
          <div>
            <h2 style={{ fontWeight: 700, fontSize: "1.0625rem" }}>Pagar Tarjeta: {card.name}</h2>
            <p style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
              Deuda: {formatMoney(card.balance, card.currency)} · Disponible: {formatMoney(card.availableCredit, card.currency)}
              {card.surplus > 0 ? ` · Saldo a favor: ${formatMoney(card.surplus, card.currency)}` : ""}
            </p>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose}><X size={18} /></button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            <div className="form-group">
              <label className="label">Cuenta de origen (efectivo / banco) *</label>
              <select className="input" required value={accountId} onChange={e => setAccountId(e.target.value)}>
                {accounts.length === 0 ? (
                  <option value="">No hay cuentas bancarias/efectivo</option>
                ) : (
                  accounts.map(a => (
                    <option key={a.id} value={a.id}>{a.name} (Saldo: {formatMoney(a.balance, a.currency || card.currency || "DOP")})</option>
                  ))
                )}
              </select>
            </div>

            <div className="form-group">
              <label className="label">Monto a pagar</label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "0.5rem" }}>
                <button
                  type="button"
                  onClick={() => setPayType("total")}
                  className={`btn btn-sm ${payType === "total" ? "btn-primary" : "btn-secondary"}`}
                  style={{ fontSize: "0.75rem" }}
                  disabled={card.balance <= 0}
                >
                  Deuda total ({formatMoney(card.balance, card.currency || "DOP")})
                </button>
                <button
                  type="button"
                  onClick={() => setPayType("minimum")}
                  className={`btn btn-sm ${payType === "minimum" ? "btn-primary" : "btn-secondary"}`}
                  style={{ fontSize: "0.75rem" }}
                  disabled={card.minimumPayment <= 0}
                >
                  Mínimo ({formatMoney(card.minimumPayment, card.currency || "DOP")})
                </button>
                <button
                  type="button"
                  onClick={() => setPayType("custom")}
                  className={`btn btn-sm ${payType === "custom" ? "btn-primary" : "btn-secondary"}`}
                  style={{ fontSize: "0.75rem" }}
                >
                  Otro monto
                </button>
              </div>
            </div>

            {payType === "custom" && (
              <div className="form-group">
                <label className="label">Monto personalizado</label>
                <input
                  className="input"
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  placeholder="0.00"
                  value={customAmount}
                  onChange={e => setCustomAmount(e.target.value)}
                />
              </div>
            )}

            {insufficient && selectedAcc && finalAmount > 0 && (
              <div style={{ padding: "0.75rem", borderRadius: "var(--radius-md)", background: "var(--color-expense-dim)", border: "1px solid var(--color-expense)", fontSize: "0.78rem", color: "var(--color-expense)" }}>
                <strong>Balance insuficiente:</strong> "{selectedAcc.name}" posee {formatMoney(selectedAcc.balance, selectedAcc.currency || card.currency || "DOP")} y se requieren {formatMoney(finalAmount, card.currency || "DOP")}. Registre primero el ingreso o la transferencia hacia esta cuenta.{" "}
                <Link href="/dashboard/transactions" style={{ textDecoration: "underline", fontWeight: 700, color: "inherit" }}>
                  Ir a Transacciones
                </Link>
              </div>
            )}

            {!insufficient && surplusAfterPay > 0 && finalAmount > 0 && (
              <div style={{ padding: "0.75rem", borderRadius: "var(--radius-md)", background: "var(--color-income-dim)", border: "1px solid var(--color-income)", fontSize: "0.78rem", color: "var(--color-income)" }}>
                <strong>Sobrepago permitido:</strong> este pago supera la deuda actual. Quedará un <strong>saldo a favor de {formatMoney(surplusAfterPay, card.currency || "DOP")}</strong> y su crédito disponible será {formatMoney(card.creditLimit + surplusAfterPay, card.currency || "DOP")}.
              </div>
            )}

            <p style={{ fontSize: "0.73rem", color: "var(--text-tertiary)" }}>
              Se registra en Transacciones como salida de caja de "{selectedAcc?.name || "la cuenta"}" (Pago de Tarjeta / Deuda) sin duplicar gastos en el Estado de Resultados.
            </p>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancelar</button>
            <button type="submit" className="btn btn-primary" disabled={!accountId || finalAmount <= 0 || insufficient}>
              <Check size={15} /> Pagar {formatMoney(finalAmount, card.currency || "DOP")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ─── Amortization Table View Component ────────────────────────────────────────
function AmortizationTableModal({
  loan,
  onClose,
}: {
  loan: LoanItem;
  onClose: () => void;
}) {
  const backdropProps = useSafeBackdropClose(onClose);
  const schedule = useMemo(() => {
    const list = [];
    let balance = loan.principalAmount;
    const monthlyRate = (loan.interestRate || 0) / 100 / 12;
    const payment = loan.monthlyPayment > 0 ? loan.monthlyPayment : loan.principalAmount;

    for (let i = 1; i <= 360 && balance > 0.01; i++) {
      const interest = balance * monthlyRate;
      const principalPaid = Math.min(balance, payment - interest);
      if (principalPaid <= 0) break;
      balance = Math.max(0, balance - principalPaid);
      const dueDate = addMonths(loan.startDate, i);
      list.push({ installment: i, date: dueDate, payment: principalPaid + interest, principalPaid, interest, remainingBalance: balance });
    }
    return list;
  }, [loan]);

  return (
    <div className="overlay" style={{ display: "flex", alignItems: "center", justifyContent: "center" }} {...backdropProps}>
      <div className="modal" style={{ width: "min(680px, 95vw)", maxHeight: "85vh", display: "flex", flexDirection: "column" }}>
        <div className="modal-header">
          <div>
            <h2 style={{ fontWeight: 700, fontSize: "1.0625rem" }}>Tabla de Amortización: {loan.name}</h2>
            <p style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
              Principal: {formatMoney(loan.principalAmount, loan.currency || "DOP")} · Tasa: {loan.interestRate}% anual
            </p>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="modal-body" style={{ overflowY: "auto", padding: 0 }}>
          <div className="table-container" style={{ border: "none", borderRadius: 0 }}>
            <table>
              <thead>
                <tr>
                  <th>Cuota</th>
                  <th>Fecha</th>
                  <th style={{ textAlign: "right" }}>Pago Total</th>
                  <th style={{ textAlign: "right" }}>Capital</th>
                  <th style={{ textAlign: "right" }}>Interés</th>
                  <th style={{ textAlign: "right" }}>Saldo Restante</th>
                </tr>
              </thead>
              <tbody>
                {schedule.map(row => (
                  <tr key={row.installment}>
                    <td style={{ fontWeight: 600 }}>#{row.installment}</td>
                    <td style={{ fontSize: "0.8125rem", color: "var(--text-secondary)" }}>
                      {format(row.date, "dd MMM yyyy", { locale: es })}
                    </td>
                    <td style={{ textAlign: "right", fontWeight: 600 }}>{formatMoney(row.payment, loan.currency)}</td>
                    <td style={{ textAlign: "right", color: "var(--color-income)" }}>{formatMoney(row.principalPaid, loan.currency)}</td>
                    <td style={{ textAlign: "right", color: "var(--color-expense)" }}>{formatMoney(row.interest, loan.currency)}</td>
                    <td style={{ textAlign: "right", fontWeight: 700 }}>{formatMoney(row.remainingBalance, loan.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>Cerrar</button>
        </div>
      </div>
    </div>
  );
}

interface LoansClientProps {
  initialLoans?: any[];
  initialAccounts?: any[];
  initialMembers?: any[];
  defaultCurrency?: string;
}

// ─── Main Component ────────────────────────────────────────────────────────────
export function LoansClient({
  initialLoans,
  initialAccounts,
  initialMembers,
  defaultCurrency = "DOP",
}: LoansClientProps = {}) {
  const toast = useToast();
  const [tab, setTab] = useState<"loans" | "cards">("loans");
  const [loans, setLoans] = useState<LoanItem[]>(() => {
    if (initialLoans) {
      return initialLoans.map((l: any) => ({
        id: l.id,
        name: l.name,
        lenderType: l.lenderType,
        lenderName: l.lenderName || (l.lenderMember?.displayName ?? null),
        borrowerName: l.borrowerMember?.displayName ?? null,
        principalAmount: parseFloat(l.principalAmount ?? "0"),
        remainingBalance: parseFloat(l.remainingBalance ?? "0"),
        interestRate: parseFloat(l.interestRate ?? "0"),
        interestType: l.interestType ?? "fixed",
        monthlyPayment: parseFloat(l.monthlyPayment ?? "0"),
        startDate: new Date(l.startDate),
        endDate: l.endDate ? new Date(l.endDate) : new Date(l.startDate),
        currency: l.currency ?? defaultCurrency,
        isActive: l.isActive !== false,
      }));
    }
    return [];
  });
  const [cards, setCards] = useState<CreditCardItem[]>(() => {
    if (initialAccounts) {
      return initialAccounts.filter((a: any) => a.type === "credit").map(mapCreditCardAccount);
    }
    return [];
  });
  const [payingAccounts, setPayingAccounts] = useState<Array<{ id: string; name: string; balance: number; currency?: string }>>(() => {
    if (initialAccounts) {
      return initialAccounts
        .filter((a: any) => a.isActive !== false && a.type !== "credit")
        .map((a: any) => ({
          id: a.id,
          name: a.name,
          balance: parseFloat(a.balance ?? "0"),
          currency: a.currency ?? defaultCurrency,
        }));
    }
    return [];
  });
  const [members, setMembers] = useState<Array<{ id: string; name: string }>>(() => {
    if (initialMembers) {
      return initialMembers.map((m: any) => ({ id: m.id, name: m.displayName || "Integrante" }));
    }
    return [];
  });
  const [showNewLoanModal, setShowNewLoanModal] = useState(false);
  const [showNewCardModal, setShowNewCardModal] = useState(false);
  const [editingLoan, setEditingLoan] = useState<LoanItem | null>(null);
  const [editingCard, setEditingCard] = useState<CreditCardItem | null>(null);
  const [payingLoan, setPayingLoan] = useState<LoanItem | null>(null);
  const [payingCard, setPayingCard] = useState<CreditCardItem | null>(null);
  const [amortizationLoan, setAmortizationLoan] = useState<LoanItem | null>(null);

  const loadData = async () => {
    try {
      const [dbLoans, dbAccounts, dbMembers] = await Promise.all([
        getLoans(),
        getAccounts(),
        getMembers(),
      ]);

      setLoans(
        dbLoans.map((l: any) => ({
          id: l.id,
          name: l.name,
          lenderType: l.lenderType,
          lenderName: l.lenderName || (l.lenderMember?.displayName ?? null),
          borrowerName: l.borrowerMember?.displayName ?? null,
          principalAmount: parseFloat(l.principalAmount ?? "0"),
          remainingBalance: parseFloat(l.remainingBalance ?? "0"),
          interestRate: parseFloat(l.interestRate ?? "0"),
          interestType: l.interestType ?? "fixed",
          monthlyPayment: parseFloat(l.monthlyPayment ?? "0"),
          startDate: new Date(l.startDate),
          endDate: l.endDate ? new Date(l.endDate) : new Date(l.startDate),
          currency: l.currency ?? defaultCurrency,
          isActive: l.isActive !== false,
        }))
      );

      setCards(dbAccounts.filter((a: any) => a.type === "credit").map(mapCreditCardAccount));

      setPayingAccounts(
        dbAccounts
          .filter((a: any) => a.type !== "credit")
          .map((a: any) => ({
            id: a.id,
            name: a.name,
            balance: parseFloat(a.balance ?? "0"),
            currency: a.currency ?? defaultCurrency,
          }))
      );

      setMembers(dbMembers.map((m: any) => ({ id: m.id, name: m.displayName })));
    } catch (err: any) {
      console.error(err);
    }
  };

  useEffect(() => {
    if (initialLoans === undefined) {
      loadData();
    }
  }, []);

  const fmt = (n: number | string, currency = defaultCurrency) => formatMoney(n, currency);

  const [loanStatusFilter, setLoanStatusFilter] = useState<"active" | "settled">("active");
  const activeLoans = useMemo(() => loans.filter(l => l.remainingBalance > 0.01 && l.isActive !== false), [loans]);
  const settledLoans = useMemo(() => loans.filter(l => l.remainingBalance <= 0.01 || l.isActive === false), [loans]);
  const displayedLoans = loanStatusFilter === "active" ? activeLoans : settledLoans;

  const totalLoanDebt = activeLoans.reduce((sum, l) => sum + l.remainingBalance, 0);
  const totalCardDebt = cards.reduce((sum, c) => sum + c.balance, 0);
  const totalCardSurplus = cards.reduce((sum, c) => sum + c.surplus, 0);
  const totalCombinedDebt = totalLoanDebt + totalCardDebt;

  const handleSaveLoan = async (loanData: Partial<LoanItem>) => {
    try {
      const lenderMember = members.find(m => m.name === loanData.lenderName);
      const borrowerMember = members.find(m => m.name === loanData.borrowerName);

      if (loanData.id) {
        await updateLoan(loanData.id, {
          name: loanData.name!,
          lenderType: loanData.lenderType!,
          lenderName: loanData.lenderType !== "internal_member" ? (loanData.lenderName || null) : null,
          lenderMemberId: lenderMember?.id || null,
          borrowerMemberId: borrowerMember?.id || null,
          principalAmount: loanData.principalAmount || 0,
          remainingBalance: loanData.remainingBalance ?? loanData.principalAmount ?? 0,
          interestRate: loanData.interestRate,
          interestType: loanData.interestType,
          monthlyPayment: loanData.monthlyPayment,
          startDate: loanData.startDate ? loanData.startDate.toISOString().split("T")[0] : new Date().toISOString().split("T")[0],
          endDate: loanData.endDate ? loanData.endDate.toISOString().split("T")[0] : null,
          currency: loanData.currency || defaultCurrency,
        });
        toast.success("Préstamo actualizado exitosamente");
      } else {
        await createLoan({
          name: loanData.name!,
          lenderType: loanData.lenderType!,
          lenderName: loanData.lenderType !== "internal_member" ? (loanData.lenderName || undefined) : undefined,
          lenderMemberId: lenderMember?.id,
          borrowerMemberId: borrowerMember?.id,
          principalAmount: loanData.principalAmount || 0,
          interestRate: loanData.interestRate,
          interestType: loanData.interestType,
          monthlyPayment: loanData.monthlyPayment,
          startDate: loanData.startDate ? loanData.startDate.toISOString().split("T")[0] : new Date().toISOString().split("T")[0],
          endDate: loanData.endDate ? loanData.endDate.toISOString().split("T")[0] : undefined,
          currency: loanData.currency || defaultCurrency,
          accountId: loanData.disburseAccountId || undefined,
          disburseToAccount: Boolean(loanData.disburseAccountId),
        });
        toast.success("Préstamo registrado exitosamente");
      }
      setShowNewLoanModal(false);
      setEditingLoan(null);
      await loadData();
    } catch (err: any) {
      toast.error(err.message || "Error al guardar préstamo");
    }
  };

  const handleSaveCard = async (cardData: Partial<CreditCardItem>) => {
    try {
      if (cardData.id) {
        await updateAccount(cardData.id, {
          name: cardData.name!,
          creditLimit: cardData.creditLimit,
          statementDay: cardData.statementDay,
          paymentDueDay: cardData.paymentDueDay,
          minimumPayment: cardData.minimumPayment,
          currency: cardData.currency || defaultCurrency,
        });
        toast.success(`Tarjeta "${cardData.name}" actualizada exitosamente`);
      } else {
        await createAccount({
          name: cardData.name!,
          type: "credit",
          balance: 0,
          initialDebt: Math.max(0, cardData.balance || 0),
          currency: cardData.currency || defaultCurrency,
          creditLimit: cardData.creditLimit,
          statementDay: cardData.statementDay,
          paymentDueDay: cardData.paymentDueDay,
          minimumPayment: cardData.minimumPayment,
        });
        toast.success(`Tarjeta "${cardData.name}" añadida exitosamente`);
      }
      setShowNewCardModal(false);
      setEditingCard(null);
      await loadData();
    } catch (err: any) {
      toast.error(err.message || "Error al guardar tarjeta");
    }
  };

  const handlePayLoan = async (
    loanId: string,
    amount: number,
    principalPaid: number,
    interestPaid: number,
    accountId: string
  ) => {
    try {
      const loan = loans.find(l => l.id === loanId);
      const isSettling = loan ? (loan.remainingBalance - principalPaid <= 0.01) : false;

      const res = await registerLoanPayment(loanId, {
        amount,
        principalPaid,
        interestPaid,
        date: new Date().toISOString().split("T")[0],
        notes: isSettling ? "Pago final - Préstamo saldado" : "Abono cuota préstamo",
        accountId,
      });

      if (res && !res.success) {
        throw new Error((res as any).error || "Error al procesar pago");
      }

      if (isSettling) {
        toast.success(`¡Préstamo "${loan?.name}" saldado por completo!`);
      } else {
        toast.success(`Pago de ${formatMoney(amount, loan?.currency || defaultCurrency)} registrado (Capital: ${formatMoney(principalPaid, loan?.currency || defaultCurrency)}, Interés: ${formatMoney(interestPaid, loan?.currency || defaultCurrency)})`);
      }
      await loadData();
    } catch (err: any) {
      toast.error(err.message || "Error al procesar pago");
    }
  };

  const handlePayCard = async (cardId: string, amount: number, accountId: string) => {
    try {
      const card = cards.find(c => c.id === cardId);
      if (!card) throw new Error("Tarjeta no encontrada");

      const res = await payCreditCard({
        cardId,
        fromAccountId: accountId,
        amount,
        date: new Date().toISOString().split("T")[0],
        description: `Pago Tarjeta: ${card.name}`,
      });

      if (!res.success) {
        throw new Error(res.error || "Error al registrar el pago de la tarjeta");
      }

      toast.success(`Pago de ${formatMoney(amount, card.currency || defaultCurrency)} aplicado a ${card.name}`);
      if ("warnings" in res && res.warnings?.length) {
        for (const w of res.warnings) {
          toast.info(w.message);
        }
      }
      await loadData();
    } catch (err: any) {
      toast.error(err.message || "Error al pagar tarjeta");
    }
  };

  const handleDeleteLoan = async (loanId: string, name: string) => {
    if (window.confirm(`¿Seguro que deseas eliminar el préstamo "${name}"?`)) {
      try {
        await deleteLoan(loanId);
        toast.info(`Préstamo "${name}" eliminado`);
        await loadData();
      } catch {
        toast.error("Error al eliminar préstamo");
      }
    }
  };

  const handleDeleteCard = async (cardId: string, name: string) => {
    if (window.confirm(`¿Seguro que deseas eliminar la tarjeta "${name}"?`)) {
      try {
        await deleteAccount(cardId);
        toast.info(`Tarjeta "${name}" eliminada`);
        await loadData();
      } catch {
        toast.error("Error al eliminar tarjeta");
      }
    }
  };

  return (
    <>
      {showNewLoanModal && (
        <LoanModal
          onClose={() => setShowNewLoanModal(false)}
          onSave={handleSaveLoan}
          members={members}
          assetAccounts={payingAccounts}
          defaultCurrency={defaultCurrency}
        />
      )}
      {editingLoan && (
        <LoanModal
          initialData={editingLoan}
          onClose={() => setEditingLoan(null)}
          onSave={handleSaveLoan}
          members={members}
          assetAccounts={payingAccounts}
          defaultCurrency={defaultCurrency}
        />
      )}
      {showNewCardModal && (
        <CardModal
          onClose={() => setShowNewCardModal(false)}
          onSave={handleSaveCard}
          defaultCurrency={defaultCurrency}
        />
      )}
      {editingCard && (
        <CardModal
          initialData={editingCard}
          onClose={() => setEditingCard(null)}
          onSave={handleSaveCard}
          defaultCurrency={defaultCurrency}
        />
      )}
      {payingLoan && <PayLoanModal loan={payingLoan} onClose={() => setPayingLoan(null)} onPay={handlePayLoan} accounts={payingAccounts} />}
      {payingCard && <PayCardModal card={payingCard} onClose={() => setPayingCard(null)} onPay={handlePayCard} accounts={payingAccounts} />}
      {amortizationLoan && <AmortizationTableModal loan={amortizationLoan} onClose={() => setAmortizationLoan(null)} />}

      <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
        {/* Header */}
        <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", flexWrap: "wrap", gap: "1rem" }}>
          <div className="page-header" style={{ marginBottom: 0 }}>
            <h1 className="page-title">Tarjetas y Préstamos</h1>
            <p className="page-subtitle">Control de deudas, amortizaciones, saldos a favor y límites crediticios</p>
          </div>
          {tab === "loans" ? (
            <button className="btn btn-primary" onClick={() => { setEditingLoan(null); setShowNewLoanModal(true); }}>
              <Plus size={16} /> Registrar Préstamo
            </button>
          ) : (
            <button className="btn btn-primary" onClick={() => { setEditingCard(null); setShowNewCardModal(true); }}>
              <Plus size={16} /> Añadir Tarjeta de Crédito
            </button>
          )}
        </div>

        {/* Global Debt Summary Cards */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "1rem" }}>
          <div className="card" style={{ padding: "1.25rem" }}>
            <p style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", marginBottom: "0.25rem" }}>Deuda Total en Préstamos</p>
            <p style={{ fontSize: "1.5rem", fontWeight: 800, color: "var(--color-expense)" }}>{fmt(totalLoanDebt)}</p>
          </div>
          <div className="card" style={{ padding: "1.25rem" }}>
            <p style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", marginBottom: "0.25rem" }}>Balance en Tarjetas</p>
            <p style={{ fontSize: "1.5rem", fontWeight: 800, color: totalCardDebt > 0 ? "var(--color-expense)" : "var(--color-income)" }}>
              {totalCardDebt > 0
                ? `-${fmt(totalCardDebt)}`
                : totalCardSurplus > 0
                  ? `+${fmt(totalCardSurplus)}`
                  : fmt(0)}
            </p>
            <p style={{ fontSize: "0.72rem", color: totalCardDebt > 0 ? "var(--text-tertiary)" : "var(--color-income)", marginTop: 4, fontWeight: 600 }}>
              {totalCardDebt > 0
                ? (totalCardSurplus > 0 ? `Deuda en negativo · A favor: ${fmt(totalCardSurplus)}` : "Pasivo en negativo · dinero del banco")
                : totalCardSurplus > 0
                  ? "Saldo a favor por sobrepago"
                  : "Todas pagadas totalmente (RD$ 0.00)"}
            </p>
          </div>
          <div className="card" style={{ padding: "1.25rem" }}>
            <p style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", marginBottom: "0.25rem" }}>Pasivo Total Combinado</p>
            <p style={{ fontSize: "1.5rem", fontWeight: 800, color: "var(--color-expense)" }}>{fmt(totalCombinedDebt)}</p>
          </div>
        </div>

        {/* Tab Selector */}
        <div style={{ display: "flex", gap: "0.5rem", borderBottom: "1px solid var(--border-subtle)", paddingBottom: "0.5rem" }}>
          <button onClick={() => setTab("loans")} className={`btn ${tab === "loans" ? "btn-primary" : "btn-ghost"}`}>
            <Banknote size={16} /> Préstamos y Deudas ({activeLoans.length})
          </button>
          <button onClick={() => setTab("cards")} className={`btn ${tab === "cards" ? "btn-primary" : "btn-ghost"}`}>
            <CreditCard size={16} /> Tarjetas de Crédito ({cards.length})
          </button>
        </div>

        {/* Tab 1: Loans */}
        {tab === "loans" && (
          <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.75rem" }}>
              <div style={{ display: "flex", gap: "0.375rem", background: "var(--bg-active)", padding: "0.25rem", borderRadius: "var(--radius-md)" }}>
                <button
                  type="button"
                  onClick={() => setLoanStatusFilter("active")}
                  className={`btn btn-sm ${loanStatusFilter === "active" ? "btn-primary" : "btn-ghost"}`}
                  style={{ fontSize: "0.8125rem", padding: "0.35rem 0.75rem" }}
                >
                  Activos ({activeLoans.length})
                </button>
                <button
                  type="button"
                  onClick={() => setLoanStatusFilter("settled")}
                  className={`btn btn-sm ${loanStatusFilter === "settled" ? "btn-primary" : "btn-ghost"}`}
                  style={{ fontSize: "0.8125rem", padding: "0.35rem 0.75rem" }}
                >
                  <CheckCircle2 size={13} /> Saldados ({settledLoans.length})
                </button>
              </div>
              <span style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
                {loanStatusFilter === "active"
                  ? "Mostrando únicamente préstamos con deuda pendiente"
                  : "Préstamos finalizados (saldo 0.00)"}
              </span>
            </div>

            {displayedLoans.length === 0 ? (
              <div className="card empty-state">
                <div className="empty-state-icon">{loanStatusFilter === "active" ? "🎉" : "📋"}</div>
                <p className="empty-state-title">
                  {loanStatusFilter === "active"
                    ? "¡No tienes préstamos pendientes de pago!"
                    : "No hay préstamos saldados archivados"}
                </p>
                <p className="empty-state-desc">
                  {loanStatusFilter === "active"
                    ? "Todos tus préstamos están al día o saldados."
                    : "Cuando un préstamo llega a balance 0.00 se archiva aquí."}
                </p>
                {loanStatusFilter === "active" && (
                  <button className="btn btn-primary btn-sm" onClick={() => { setEditingLoan(null); setShowNewLoanModal(true); }}>
                    <Plus size={14} /> Registrar Primer Préstamo
                  </button>
                )}
              </div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(360px, 1fr))", gap: "1.25rem" }}>
                {displayedLoans.map(loan => {
                  const isSettled = loan.remainingBalance <= 0.01 || loan.isActive === false;
                  const paid = loan.principalAmount - loan.remainingBalance;
                  const pct = loan.principalAmount > 0 ? (paid / loan.principalAmount) * 100 : 100;

                  return (
                    <div
                      key={loan.id}
                      className="card"
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "1.25rem",
                        opacity: isSettled ? 0.88 : 1,
                        border: isSettled ? "1px solid rgba(22, 163, 74, 0.35)" : undefined,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                        <div>
                          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                            <h3 style={{ fontSize: "1.0625rem", fontWeight: 700, letterSpacing: "-0.01em" }}>{loan.name}</h3>
                            {isSettled && (
                              <span className="badge" style={{ background: "rgba(22, 163, 74, 0.15)", color: "var(--color-income)", fontWeight: 700, fontSize: "0.6875rem" }}>
                                <CheckCircle2 size={11} style={{ display: "inline", marginRight: 3 }} /> Saldado
                              </span>
                            )}
                          </div>
                          <p style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
                            {loan.lenderType === "internal_member"
                              ? `De ${loan.lenderName} a ${loan.borrowerName}`
                              : loan.lenderName || "Préstamo"}
                          </p>
                        </div>
                        <span className="badge" style={{ background: "var(--accent-subtle)", color: "var(--accent)" }}>
                          {loan.interestRate > 0 ? `${loan.interestRate}% anual` : "Sin interés"}
                        </span>
                      </div>

                      <div>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8125rem", marginBottom: "0.375rem" }}>
                          <span style={{ color: "var(--text-secondary)" }}>Pagado: <strong style={{ color: "var(--text-primary)" }}>{fmt(paid, loan.currency)}</strong></span>
                          <span style={{ fontWeight: 700, color: isSettled ? "var(--color-income)" : "var(--color-expense)" }}>
                            Resta: {fmt(loan.remainingBalance, loan.currency)}
                          </span>
                        </div>
                        <div className="progress-bar">
                          <div className="progress-fill" style={{ width: `${Math.min(100, Math.max(0, pct))}%`, background: "linear-gradient(90deg, #16a34a 0%, var(--color-income) 100%)" }} />
                        </div>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", paddingTop: "0.75rem", borderTop: "1px solid var(--border-hair)" }}>
                        <div>
                          <p style={{ fontSize: "0.6875rem", color: "var(--text-tertiary)", textTransform: "uppercase" }}>Cuota Mensual</p>
                          <p style={{ fontSize: "1rem", fontWeight: 800, color: "var(--text-primary)" }}>{fmt(loan.monthlyPayment, loan.currency)}</p>
                        </div>
                        <div style={{ display: "flex", gap: "0.375rem" }}>
                          <button className="btn btn-secondary btn-sm" onClick={() => setAmortizationLoan(loan)} title="Ver tabla de amortización">
                            <FileSpreadsheet size={13} /> Tabla
                          </button>
                          <button className="btn btn-secondary btn-icon btn-sm" onClick={() => setEditingLoan(loan)} title="Editar préstamo">
                            <Pencil size={13} />
                          </button>
                          {!isSettled && (
                            <button className="btn btn-primary btn-sm" onClick={() => setPayingLoan(loan)}>
                              Pagar Cuota
                            </button>
                          )}
                          <button className="btn btn-ghost btn-icon btn-sm" style={{ color: "var(--color-expense)" }} onClick={() => handleDeleteLoan(loan.id, loan.name)} title="Eliminar préstamo">
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Tab 2: Credit Cards */}
        {tab === "cards" && (
          cards.length === 0 ? (
            <div className="card empty-state">
              <div className="empty-state-icon">💳</div>
              <p className="empty-state-title">No hay tarjetas de crédito registradas</p>
              <p className="empty-state-desc">Añade tus tarjetas para controlar límites, fechas de corte y pagos mínimos.</p>
              <button className="btn btn-primary btn-sm" onClick={() => { setEditingCard(null); setShowNewCardModal(true); }}>
                <Plus size={14} /> Añadir Primera Tarjeta
              </button>
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(360px, 1fr))", gap: "1.25rem" }}>
              {cards.map(card => {
                const utilPct = card.creditLimit > 0 ? (card.balance / card.creditLimit) * 100 : 0;
                const isHighUtil = utilPct > 50;

                return (
                  <div key={card.id} className="card" style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
                        <div style={{ width: 42, height: 42, borderRadius: "var(--radius-lg)", background: "var(--color-warning-dim)", color: "var(--color-warning)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                          <CreditCard size={20} />
                        </div>
                        <div>
                          <h3 style={{ fontSize: "1rem", fontWeight: 700, letterSpacing: "-0.01em" }}>{card.name}</h3>
                          <p style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>Límite (banco): {fmt(card.creditLimit, card.currency)}</p>
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: "0.375rem" }}>
                        <button className="btn btn-secondary btn-icon btn-sm" onClick={() => setEditingCard(card)} title="Editar tarjeta">
                          <Pencil size={13} />
                        </button>
                        <button className="btn btn-primary btn-sm" onClick={() => setPayingCard(card)}>
                          Pagar Tarjeta
                        </button>
                        <button className="btn btn-ghost btn-icon btn-sm" style={{ color: "var(--color-expense)" }} onClick={() => handleDeleteCard(card.id, card.name)} title="Eliminar tarjeta">
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    {/* Utilization bar */}
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8125rem", marginBottom: "0.375rem", flexWrap: "wrap", gap: "0.25rem" }}>
                        {card.surplus > 0 ? (
                          <span style={{ color: "var(--color-income)", fontWeight: 700 }}>
                            Balance: +{fmt(card.surplus, card.currency)} (Saldo a favor)
                          </span>
                        ) : card.balance === 0 ? (
                          <span style={{ color: "var(--color-income)", fontWeight: 700 }}>
                            Balance: {fmt(0, card.currency)} (Pagada / Al día)
                          </span>
                        ) : (
                          <span style={{ color: "var(--text-secondary)" }}>
                            Balance (Deuda): <strong style={{ color: "var(--color-expense)" }}>-{fmt(card.balance, card.currency)}</strong>
                          </span>
                        )}
                        <span style={{ fontWeight: 700, color: isHighUtil ? "var(--color-expense)" : "var(--text-secondary)" }}>
                          Disp. banco: {fmt(card.availableCredit, card.currency)}
                        </span>
                      </div>
                      <div className="progress-bar">
                        <div className="progress-fill" style={{ width: `${Math.min(100, utilPct)}%`, background: isHighUtil ? "linear-gradient(90deg, var(--color-warning), var(--color-expense))" : "linear-gradient(90deg, var(--accent-dim), var(--accent))" }} />
                      </div>
                    </div>

                    {/* Payment alerts */}
                    <div style={{ background: "var(--bg-active)", padding: "0.75rem 1rem", borderRadius: "var(--radius-md)", display: "flex", justifyContent: "space-between", fontSize: "0.75rem" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <Clock size={13} color="var(--color-warning)" />
                        <span style={{ color: "var(--text-secondary)" }}>Día de corte: <strong style={{ color: "var(--text-primary)" }}>{card.statementDay}</strong></span>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <AlertCircle size={13} color="var(--color-expense)" />
                        <span style={{ color: "var(--text-secondary)" }}>Pago límite: <strong style={{ color: "var(--color-expense)" }}>Día {card.paymentDueDay}</strong></span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}
      </div>
    </>
  );
}
