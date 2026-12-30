"use client";

import { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import {
  Plus, CreditCard, Wallet, PiggyBank, Banknote, Pencil, Trash2, X, Check,
  TrendingUp, TrendingDown, AlertCircle, ShieldCheck, User, Building2,
  CheckCircle2, ArrowLeftRight, RefreshCw, ListFilter
} from "lucide-react";
import { useToast } from "@/components/ui/ToastContext";
import {
  getAccounts, getAccountsAuditSummary, createAccount, updateAccount,
  adjustAccountBalance, deleteAccount, getMembers, reconcileAllAccountBalances,
  type AccountAuditRow
} from "@/lib/actions/entities";
import { payCreditCard } from "@/lib/actions/cards";
import { getBusinessList } from "@/lib/actions/businesses-projects-loans";
import { CURRENCIES, formatMoney } from "@/lib/geo";
import { getCreditCardState } from "@/lib/finance/money";
import { computeHouseholdPosition } from "@/lib/finance/metrics";
import { useSafeBackdropClose } from "@/lib/useSafeBackdropClose";

export interface AccountItem {
  id: string;
  name: string;
  type: string;
  balance: string;
  currency: string;
  isActive: boolean;
  creditLimit?: string | null;
  availableCredit?: string | null;
  statementDay?: number | null;
  paymentDueDay?: number | null;
  minimumPayment?: string | null;
  ownerMemberId?: string | null;
  businessId?: string | null;
  ownerMember?: { id: string; displayName: string } | null;
  business?: { id: string; name: string } | null;
}

const ACCOUNT_TYPES = {
  checking: { label: "Cuenta Corriente", icon: Wallet, color: "var(--accent)", bg: "var(--accent-subtle)" },
  savings: { label: "Ahorros", icon: PiggyBank, color: "var(--color-income)", bg: "var(--color-income-dim)" },
  credit: { label: "Tarjeta de Crédito", icon: CreditCard, color: "var(--color-warning)", bg: "var(--color-warning-dim)" },
  cash: { label: "Efectivo", icon: Banknote, color: "var(--color-investment)", bg: "var(--color-investment-dim)" },
};

const INITIAL_ACCOUNTS: AccountItem[] = [];

function AccountModal({
  onClose,
  onSave,
  initialData,
  membersList = [],
  businessesList = [],
}: {
  onClose: () => void;
  onSave: (acc: Partial<AccountItem>) => void;
  initialData?: AccountItem | null;
  membersList?: Array<{ id: string; displayName: string }>;
  businessesList?: Array<{ id: string; name: string }>;
}) {
  const safeBackdrop = useSafeBackdropClose(onClose);
  const [type, setType] = useState(initialData?.type ?? "checking");
  const [form, setForm] = useState({
    name: initialData?.name ?? "",
    balance: initialData?.balance ?? "0",
    currency: initialData?.currency ?? "DOP",
    creditLimit: initialData?.creditLimit ?? "",
    statementDay: initialData?.statementDay ? String(initialData.statementDay) : "",
    paymentDueDay: initialData?.paymentDueDay ? String(initialData.paymentDueDay) : "",
    minimumPayment: initialData?.minimumPayment ?? "",
    ownerMemberId: initialData?.ownerMemberId ?? (initialData?.ownerMember?.id ?? ""),
    businessId: initialData?.businessId ?? (initialData?.business?.id ?? ""),
  });

  const set = (k: string, v: string) => setForm(f => ({ ...f, [k]: v }));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;

    onSave({
      id: initialData?.id,
      name: form.name.trim(),
      type,
      balance: form.balance,
      currency: form.currency,
      isActive: true,
      ownerMemberId: form.ownerMemberId || undefined,
      businessId: form.businessId || undefined,
      creditLimit: type === "credit" && form.creditLimit ? form.creditLimit : undefined,
      statementDay: type === "credit" && form.statementDay ? parseInt(form.statementDay) : undefined,
      paymentDueDay: type === "credit" && form.paymentDueDay ? parseInt(form.paymentDueDay) : undefined,
      minimumPayment: type === "credit" && form.minimumPayment ? form.minimumPayment : undefined,
    });
    onClose();
  };

  return (
    <div
      className="overlay"
      style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
      {...safeBackdrop}
    >
      <div className="modal" style={{ width: "min(500px, 95vw)" }}>
        <div className="modal-header">
          <h2 style={{ fontWeight: 700, fontSize: "1.0625rem" }}>
            {initialData ? "Editar Cuenta" : "Nueva Cuenta / Tarjeta"}
          </h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            {/* Account Type Selector */}
            <div className="form-group">
              <label className="label">Tipo de Cuenta</label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "0.5rem" }}>
                {Object.entries(ACCOUNT_TYPES).map(([k, v]) => (
                  <button
                    type="button"
                    key={k}
                    onClick={() => setType(k as any)}
                    className={`btn btn-sm ${type === k ? "btn-primary" : "btn-secondary"}`}
                    style={{ fontSize: "0.75rem", padding: "0.5rem 0.25rem" }}
                  >
                    <v.icon size={13} /> {v.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Account Name */}
            <div className="form-group">
              <label className="label">Nombre de la Cuenta *</label>
              <input
                className="input"
                placeholder={
                  type === "checking" ? "Ej: Banco BHD / Banreservas / Nómina" :
                  type === "savings" ? "Ej: Fondo de Emergencia / Ahorros" :
                  "Ej: Visa Platinum / Mastercard"
                }
                value={form.name}
                onChange={e => set("name", e.target.value)}
                required
              />
            </div>

            {/* Balance & Currency */}
            <div style={{ display: "grid", gridTemplateColumns: initialData ? "1fr" : "1fr 1fr", gap: "0.75rem" }}>
              {!initialData && (
                <div className="form-group">
                  <label className="label">
                    {type === "credit" ? "Deuda Inicial (0 si está al día)" : "Balance Inicial"}
                  </label>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="0.00"
                    value={form.balance}
                    onChange={e => set("balance", e.target.value)}
                  />
                </div>
              )}
              <div className="form-group">
                <label className="label">Moneda</label>
                <select className="input" value={form.currency} onChange={e => set("currency", e.target.value)}>
                  {CURRENCIES.map(curr => (
                    <option key={curr.code} value={curr.code}>
                      {curr.code} ({curr.symbol})
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {initialData && (
              <p style={{ fontSize: "0.73rem", color: "var(--text-tertiary)", marginTop: "-0.35rem" }}>
                Para modificar el saldo actual usa el botón <strong>"Ajustar"</strong> en la tarjeta de la cuenta; así quedará registrado con motivo contable auditado.
              </p>
            )}

            {/* Ownership: Member or Business */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
              <div className="form-group">
                <label className="label">
                  <User size={12} style={{ display: "inline", marginRight: 4 }} />
                  Titular Personal (Opcional)
                </label>
                <select
                  className="input"
                  value={form.ownerMemberId}
                  onChange={e => set("ownerMemberId", e.target.value)}
                >
                  <option value="">(Ninguno / Compartida Hogar)</option>
                  {membersList.map(m => (
                    <option key={m.id} value={m.id}>{m.displayName}</option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label className="label">
                  <Building2 size={12} style={{ display: "inline", marginRight: 4 }} />
                  Empresa / Negocio (Opcional)
                </label>
                <select
                  className="input"
                  value={form.businessId}
                  onChange={e => set("businessId", e.target.value)}
                >
                  <option value="">(Ninguno / No dedicada)</option>
                  {businessesList.map(b => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>
            </div>

            {type === "credit" && (
              <>
                <div className="divider" />
                <p style={{ fontSize: "0.8125rem", fontWeight: 600, color: "var(--text-secondary)" }}>
                  Configuración de Tarjeta de Crédito
                </p>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
                  <div className="form-group">
                    <label className="label">Límite de crédito</label>
                    <input
                      className="input"
                      type="number"
                      placeholder="10000.00"
                      value={form.creditLimit}
                      onChange={e => set("creditLimit", e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label className="label">Pago mínimo</label>
                    <input
                      className="input"
                      type="number"
                      placeholder="50.00"
                      value={form.minimumPayment}
                      onChange={e => set("minimumPayment", e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label className="label">Día de corte</label>
                    <input
                      className="input"
                      type="number"
                      min="1"
                      max="31"
                      placeholder="15"
                      value={form.statementDay}
                      onChange={e => set("statementDay", e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label className="label">Fecha límite de pago</label>
                    <input
                      className="input"
                      type="number"
                      min="1"
                      max="31"
                      placeholder="25"
                      value={form.paymentDueDay}
                      onChange={e => set("paymentDueDay", e.target.value)}
                    />
                  </div>
                </div>
              </>
            )}
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancelar</button>
            <button type="submit" className="btn btn-primary">
              <Check size={15} /> {initialData ? "Actualizar Cuenta" : "Guardar Cuenta"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function mapDbAccount(a: any): AccountItem {
  return {
    id: a.id,
    name: a.name,
    type: a.type,
    balance: String(a.balance ?? "0"),
    currency: a.currency ?? "DOP",
    isActive: a.isActive ?? true,
    creditLimit: a.creditLimit ? String(a.creditLimit) : null,
    availableCredit: a.availableCredit ? String(a.availableCredit) : null,
    statementDay: a.statementDay,
    paymentDueDay: a.paymentDueDay,
    minimumPayment: a.minimumPayment ? String(a.minimumPayment) : null,
    ownerMemberId: a.ownerMemberId || null,
    businessId: a.businessId || null,
    ownerMember: a.ownerMember ? { id: a.ownerMember.id, displayName: a.ownerMember.displayName } : null,
    business: a.business ? { id: a.business.id, name: a.business.name } : null,
  };
}

function PayCardFromAccountsModal({
  card,
  assetAccounts,
  onClose,
  onPaid,
}: {
  card: AccountItem;
  assetAccounts: AccountItem[];
  onClose: () => void;
  onPaid: () => Promise<void>;
}) {
  const toast = useToast();
  const safeBackdrop = useSafeBackdropClose(onClose);
  const st = getCreditCardState(card);
  const debt = st.debtCents / 100;
  const surplus = st.surplusCents / 100;
  const available = st.availableCents / 100;
  const limit = st.creditLimitCents / 100;

  const [fromAccountId, setFromAccountId] = useState(assetAccounts[0]?.id || "");
  const [amountStr, setAmountStr] = useState(debt > 0 ? debt.toFixed(2) : "");
  const [payDate, setPayDate] = useState(new Date().toISOString().split("T")[0]);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const selectedFrom = assetAccounts.find(a => a.id === fromAccountId);
  const fromBalance = parseFloat(selectedFrom?.balance || "0");
  const numAmount = Math.max(0, parseFloat(amountStr) || 0);
  const insufficient = selectedFrom ? numAmount > fromBalance + 0.001 : true;
  const projectedBalance = (st.balanceCents / 100) + numAmount;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fromAccountId || numAmount <= 0 || insufficient) return;
    setSubmitting(true);
    try {
      const res = await payCreditCard({
        cardId: card.id,
        fromAccountId,
        amount: numAmount,
        date: payDate,
        description: `Pago Tarjeta: ${card.name}`,
        notes: notes.trim() || undefined,
      });
      if (!res.success) {
        toast.error(res.error || "Error al pagar la tarjeta");
        return;
      }
      toast.success(`Pago de ${formatMoney(numAmount, card.currency)} aplicado a ${card.name}`);
      if ("warnings" in res && res.warnings?.length) {
        for (const w of res.warnings) toast.info(w.message);
      }
      await onPaid();
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="overlay" style={{ display: "flex", alignItems: "center", justifyContent: "center" }} {...safeBackdrop}>
      <div className="modal" style={{ width: "min(480px, 95vw)" }}>
        <div className="modal-header">
          <div>
            <h2 style={{ fontWeight: 700, fontSize: "1.0625rem" }}>Pagar Tarjeta: {card.name}</h2>
            <p style={{ fontSize: "0.75rem", color: "var(--text-secondary)", margin: 0 }}>
              Balance actual: {debt > 0 ? `-${formatMoney(debt, card.currency)}` : surplus > 0 ? `+${formatMoney(surplus, card.currency)}` : formatMoney(0, card.currency)} · Disp. banco: {formatMoney(available, card.currency)}
            </p>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose}><X size={18} /></button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: "0.875rem" }}>
            <div className="form-group">
              <label className="label">Cuenta de origen (banco / efectivo) *</label>
              <select className="input" value={fromAccountId} onChange={e => setFromAccountId(e.target.value)} required>
                {assetAccounts.length === 0 ? (
                  <option value="">No hay cuentas con dinero propio</option>
                ) : (
                  assetAccounts.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.name} (Saldo: {formatMoney(parseFloat(a.balance || "0"), a.currency)})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
              <div className="form-group">
                <label className="label">Monto a abonar *</label>
                <input
                  className="input"
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={amountStr}
                  onChange={e => setAmountStr(e.target.value)}
                  placeholder="0.00"
                />
              </div>
              <div className="form-group">
                <label className="label">Fecha del pago *</label>
                <input className="input" type="date" required value={payDate} onChange={e => setPayDate(e.target.value)} />
              </div>
            </div>

            {debt > 0 && (
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAmountStr(debt.toFixed(2))}>
                  Pagar deuda total ({formatMoney(debt, card.currency)})
                </button>
                {card.minimumPayment && parseFloat(card.minimumPayment) > 0 && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setAmountStr(Math.min(parseFloat(card.minimumPayment!), debt).toFixed(2))}
                  >
                    Pago mínimo ({formatMoney(parseFloat(card.minimumPayment), card.currency)})
                  </button>
                )}
              </div>
            )}

            <div className="form-group">
              <label className="label">Nota / Referencia (opcional)</label>
              <input className="input" placeholder="Ej: Transferencia móvil..." value={notes} onChange={e => setNotes(e.target.value)} />
            </div>

            {numAmount > 0 && (
              <div style={{ background: "var(--bg-active)", padding: "0.75rem", borderRadius: "var(--radius-md)", fontSize: "0.76rem", color: "var(--text-secondary)", display: "flex", flexDirection: "column", gap: 4 }}>
                <div>
                  Balance resultante en tarjeta:{" "}
                  <strong style={{ color: projectedBalance < 0 ? "var(--color-expense)" : "var(--color-income)" }}>
                    {projectedBalance < -0.005
                      ? `-${formatMoney(Math.abs(projectedBalance), card.currency)} (deuda)`
                      : projectedBalance > 0.005
                        ? `+${formatMoney(projectedBalance, card.currency)} (saldo a favor)`
                        : `${formatMoney(0, card.currency)} (al día)`}
                  </strong>
                </div>
                {limit > 0 && (
                  <div>
                    Nuevo disponible del banco: <strong>{formatMoney(limit + projectedBalance, card.currency)}</strong>
                  </div>
                )}
              </div>
            )}

            {insufficient && selectedFrom && numAmount > 0 && (
              <div style={{ padding: "0.65rem 0.75rem", borderRadius: "var(--radius-sm)", background: "var(--color-expense-dim)", border: "1px solid var(--color-expense)", fontSize: "0.76rem", color: "var(--color-expense)" }}>
                <strong>Balance insuficiente:</strong> "{selectedFrom.name}" tiene {formatMoney(fromBalance, selectedFrom.currency)} y necesitas {formatMoney(numAmount, card.currency)}.
              </div>
            )}
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>Cancelar</button>
            <button type="submit" className="btn btn-primary" disabled={submitting || insufficient || numAmount <= 0}>
              <Check size={15} /> {submitting ? "Aplicando..." : `Pagar ${formatMoney(numAmount, card.currency)}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface AccountsClientProps {
  initialAccounts?: any[];
  initialAuditRows?: AccountAuditRow[];
  initialMembers?: any[];
  initialBusinesses?: any[];
  defaultCurrency?: string;
}

export function AccountsClient({
  initialAccounts,
  initialAuditRows,
  initialMembers,
  initialBusinesses,
  defaultCurrency = "DOP",
}: AccountsClientProps = {}) {
  const toast = useToast();
  const [accounts, setAccounts] = useState<AccountItem[]>(() =>
    initialAccounts ? initialAccounts.map(mapDbAccount) : INITIAL_ACCOUNTS
  );
  const [auditRows, setAuditRows] = useState<AccountAuditRow[]>(() => initialAuditRows || []);
  const [membersList, setMembersList] = useState<Array<{ id: string; displayName: string }>>(() =>
    initialMembers ? initialMembers.map((m: any) => ({ id: m.id, displayName: m.displayName })) : []
  );
  const [businessesList, setBusinessesList] = useState<Array<{ id: string; name: string }>>(() =>
    initialBusinesses ? initialBusinesses.map((b: any) => ({ id: b.id, name: b.name })) : []
  );
  const [showModal, setShowModal] = useState(false);
  const [editingAccount, setEditingAccount] = useState<AccountItem | null>(null);
  const [adjustingAccount, setAdjustingAccount] = useState<AccountItem | null>(null);
  const [adjustCardMode, setAdjustCardMode] = useState<"paid" | "debt" | "surplus">("debt");
  const [adjustValue, setAdjustValue] = useState("");
  const [adjustReason, setAdjustReason] = useState("");
  const [payingCard, setPayingCard] = useState<AccountItem | null>(null);
  const [auditing, setAuditing] = useState(false);

  const reloadAccountsAndAudit = async () => {
    const [accsData, auditData] = await Promise.all([
      getAccounts(),
      getAccountsAuditSummary(),
    ]);
    if (accsData) setAccounts(accsData.map(mapDbAccount));
    if (auditData) setAuditRows(auditData);
  };

  useEffect(() => {
    if (initialAccounts !== undefined) return;
    let active = true;
    Promise.all([
      getAccounts(),
      getAccountsAuditSummary(),
      getMembers(),
      getBusinessList(),
    ])
      .then(([accsData, auditData, memsData, bizsData]) => {
        if (!active) return;
        if (memsData) setMembersList(memsData.map((m: any) => ({ id: m.id, displayName: m.displayName })));
        if (bizsData) setBusinessesList(bizsData.map((b: any) => ({ id: b.id, name: b.name })));
        if (accsData) setAccounts(accsData.map(mapDbAccount));
        if (auditData) setAuditRows(auditData);
      })
      .catch((err) => console.error("Error loading accounts:", err));
    return () => {
      active = false;
    };
  }, [initialAccounts]);

  const auditById = useMemo(() => {
    const map = new Map<string, AccountAuditRow>();
    for (const r of auditRows) map.set(r.accountId, r);
    return map;
  }, [auditRows]);

  const unreconciledAccounts = useMemo(
    () => auditRows.filter(r => !r.isReconciled),
    [auditRows]
  );

  const assetAccounts = useMemo(
    () => accounts.filter(a => a.type !== "credit" && a.isActive),
    [accounts]
  );

  const fmt = (n: number | string, currency = defaultCurrency) => {
    return formatMoney(n, currency);
  };

  const position = computeHouseholdPosition(accounts, [], [], defaultCurrency);
  const totalOwnCash = position.primary.ownCashCents / 100;
  const totalCardDebt = position.primary.cardDebtCents / 100;
  const totalCardSurplus = position.primary.cardSurplusCents / 100;
  const totalCardNet = totalCardSurplus - totalCardDebt;
  const totalAvailableCredit = position.primary.availableCreditCents / 100;
  const netAccounts = totalOwnCash + totalCardNet;

  const handleRunAudit = async () => {
    setAuditing(true);
    try {
      await reloadAccountsAndAudit();
      const fresh = await reconcileAllAccountBalances({ applyFix: false });
      const mismatches = fresh.report.filter((r: any) => !r.isReconciled);
      if (mismatches.length === 0) {
        toast.success("Todas tus cuentas cuadran exactamente con sus transacciones (diferencia 0.00).");
      } else {
        toast.info(`Se detectaron ${mismatches.length} cuenta(s) con diferencia frente al historial. Revisa Reportes → Conciliación.`);
      }
    } catch (err: any) {
      toast.error(err?.message || "Error al auditar cuadre");
    } finally {
      setAuditing(false);
    }
  };

  const handleAdjustBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustingAccount) return;
    const isCredit = adjustingAccount.type === "credit";
    const parsed = adjustCardMode === "paid" && isCredit ? 0 : parseFloat(adjustValue);
    if (isNaN(parsed) || parsed < 0) {
      toast.error("Ingresa un monto válido mayor o igual a 0");
      return;
    }
    const targetBalance = isCredit
      ? adjustCardMode === "paid"
        ? 0
        : adjustCardMode === "debt"
          ? -Math.abs(parsed)
          : Math.abs(parsed)
      : parsed;

    const res = await adjustAccountBalance({
      accountId: adjustingAccount.id,
      targetBalance,
      reason: adjustReason,
    });
    if (!res.success) {
      toast.error((res as any).error || "Error al ajustar saldo");
      return;
    }
    toast.success("Ajuste contable registrado y auditado");
    await reloadAccountsAndAudit();
    setAdjustingAccount(null);
    setAdjustValue("");
    setAdjustReason("");
  };

  const handleSaveAccount = async (saved: Partial<AccountItem>) => {
    try {
      if (saved.id) {
        await updateAccount(saved.id, {
          name: saved.name,
          type: saved.type as any,
          currency: saved.currency,
          ownerMemberId: saved.ownerMemberId,
          businessId: saved.businessId,
          creditLimit: saved.creditLimit ? parseFloat(saved.creditLimit) : undefined,
          statementDay: saved.statementDay ? Number(saved.statementDay) : undefined,
          paymentDueDay: saved.paymentDueDay ? Number(saved.paymentDueDay) : undefined,
          minimumPayment: saved.minimumPayment ? parseFloat(saved.minimumPayment) : undefined,
        });
        await reloadAccountsAndAudit();
        toast.success("Cuenta actualizada exitosamente");
      } else {
        const isCredit = saved.type === "credit";
        const initialAmt = saved.balance ? Math.max(0, parseFloat(saved.balance)) : 0;
        await createAccount({
          name: saved.name!,
          type: (saved.type as any) || "checking",
          balance: isCredit ? 0 : initialAmt,
          initialDebt: isCredit ? initialAmt : undefined,
          currency: saved.currency || defaultCurrency,
          ownerMemberId: saved.ownerMemberId,
          businessId: saved.businessId,
          creditLimit: saved.creditLimit ? parseFloat(saved.creditLimit) : undefined,
          statementDay: saved.statementDay ? Number(saved.statementDay) : undefined,
          paymentDueDay: saved.paymentDueDay ? Number(saved.paymentDueDay) : undefined,
          minimumPayment: saved.minimumPayment ? parseFloat(saved.minimumPayment) : undefined,
        });
        await reloadAccountsAndAudit();
        toast.success("Cuenta creada exitosamente");
      }
    } catch (err: any) {
      toast.error(err?.message || "Error al guardar la cuenta");
    }
    setEditingAccount(null);
  };

  const handleDelete = async (id: string, name: string) => {
    if (window.confirm(`¿Seguro que deseas eliminar la cuenta "${name}"?`)) {
      try {
        await deleteAccount(id);
        await reloadAccountsAndAudit();
        toast.info(`Cuenta "${name}" eliminada`);
      } catch (err: any) {
        toast.error(err?.message || "Error al eliminar la cuenta");
      }
    }
  };

  return (
    <>
      {showModal && (
        <AccountModal
          onClose={() => { setShowModal(false); setEditingAccount(null); }}
          onSave={handleSaveAccount}
          initialData={editingAccount}
          membersList={membersList}
          businessesList={businessesList}
        />
      )}

      {payingCard && (
        <PayCardFromAccountsModal
          card={payingCard}
          assetAccounts={assetAccounts}
          onClose={() => setPayingCard(null)}
          onPaid={reloadAccountsAndAudit}
        />
      )}

      {adjustingAccount && (
        <div
          className="overlay"
          style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
          onClick={() => setAdjustingAccount(null)}
        >
          <div className="modal" style={{ width: "min(460px, 95vw)" }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2 style={{ fontWeight: 700, fontSize: "1.0625rem" }}>Ajustar Saldo: {adjustingAccount.name}</h2>
              <button className="btn btn-ghost btn-icon" onClick={() => setAdjustingAccount(null)}><X size={18} /></button>
            </div>
            <form onSubmit={handleAdjustBalance}>
              <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: "0.875rem" }}>
                {adjustingAccount.type === "credit" ? (
                  <>
                    <div className="form-group">
                      <label className="label">Estado actual de la tarjeta</label>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "0.4rem" }}>
                        <button
                          type="button"
                          className={`btn btn-sm ${adjustCardMode === "paid" ? "btn-primary" : "btn-secondary"}`}
                          onClick={() => { setAdjustCardMode("paid"); setAdjustValue("0"); }}
                          style={{ fontSize: "0.73rem" }}
                        >
                          Al día (0.00)
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm ${adjustCardMode === "debt" ? "btn-primary" : "btn-secondary"}`}
                          onClick={() => setAdjustCardMode("debt")}
                          style={{ fontSize: "0.73rem" }}
                        >
                          Con deuda (-)
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm ${adjustCardMode === "surplus" ? "btn-primary" : "btn-secondary"}`}
                          onClick={() => setAdjustCardMode("surplus")}
                          style={{ fontSize: "0.73rem" }}
                        >
                          A favor (+)
                        </button>
                      </div>
                    </div>
                    {adjustCardMode !== "paid" && (
                      <div className="form-group">
                        <label className="label">
                          {adjustCardMode === "debt" ? "Monto adeudado al banco (se registrará en negativo)" : "Monto de saldo a favor por sobrepago"}
                        </label>
                        <input
                          className="input"
                          type="number"
                          step="0.01"
                          min="0"
                          required
                          value={adjustValue}
                          onChange={e => setAdjustValue(e.target.value)}
                        />
                      </div>
                    )}
                    <div style={{ background: "var(--bg-active)", padding: "0.65rem 0.75rem", borderRadius: "var(--radius-sm)", fontSize: "0.75rem", color: "var(--text-secondary)" }}>
                      Balance contable resultante:{" "}
                      <strong style={{ color: adjustCardMode === "debt" && (parseFloat(adjustValue) || 0) > 0 ? "var(--color-expense)" : "var(--color-income)" }}>
                        {adjustCardMode === "paid"
                          ? `${fmt(0, adjustingAccount.currency)} (Al día)`
                          : adjustCardMode === "debt"
                            ? `-${fmt(Math.abs(parseFloat(adjustValue) || 0), adjustingAccount.currency)}`
                            : `+${fmt(Math.abs(parseFloat(adjustValue) || 0), adjustingAccount.currency)}`}
                      </strong>
                    </div>
                  </>
                ) : (
                  <div className="form-group">
                    <label className="label">Saldo real actual</label>
                    <input
                      className="input"
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={adjustValue}
                      onChange={e => setAdjustValue(e.target.value)}
                    />
                  </div>
                )}
                <div className="form-group">
                  <label className="label">Motivo obligatorio del ajuste *</label>
                  <input
                    className="input"
                    required
                    minLength={3}
                    placeholder="Ej: Cuadre con estado de cuenta bancario..."
                    value={adjustReason}
                    onChange={e => setAdjustReason(e.target.value)}
                  />
                </div>
                <p style={{ fontSize: "0.73rem", color: "var(--text-tertiary)", margin: 0 }}>
                  Se registrará una transacción de tipo <strong>Ajuste Contable</strong> auditada para que el saldo siempre corresponda a sus movimientos (no altera ingresos ni gastos del mes).
                </p>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setAdjustingAccount(null)}>Cancelar</button>
                <button type="submit" className="btn btn-primary"><Check size={15} /> Aplicar Ajuste</button>
              </div>
            </form>
          </div>
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
        <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", flexWrap: "wrap", gap: "1rem" }}>
          <div className="page-header" style={{ marginBottom: 0 }}>
            <h1 className="page-title">Cuentas y Tarjetas</h1>
            <p className="page-subtitle">Control de liquidez propia, balances de tarjetas (0 al día / negativo con deuda) y cuadre con transacciones</p>
          </div>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <button
              className="btn btn-secondary"
              onClick={handleRunAudit}
              disabled={auditing}
              title="Verificar que el saldo de cada cuenta coincida con sus transacciones"
            >
              <RefreshCw size={15} className={auditing ? "animate-spin" : ""} /> {auditing ? "Auditando..." : "Verificar Cuadre"}
            </button>
            <button
              className="btn btn-primary"
              onClick={() => { setEditingAccount(null); setShowModal(true); }}
            >
              <Plus size={16} /> Nueva Cuenta
            </button>
          </div>
        </div>

        {/* Reconciliation Health Banner */}
        {auditRows.length > 0 && (
          unreconciledAccounts.length > 0 ? (
            <div
              style={{
                background: "var(--color-expense-dim)",
                border: "1px solid rgba(239, 68, 68, 0.35)",
                borderRadius: "var(--radius-lg)",
                padding: "0.875rem 1.125rem",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: "0.75rem",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "0.625rem" }}>
                <AlertCircle size={18} color="var(--color-expense)" style={{ flexShrink: 0 }} />
                <p style={{ margin: 0, fontSize: "0.8125rem", color: "var(--text-primary)" }}>
                  <strong>{unreconciledAccounts.length} cuenta{unreconciledAccounts.length === 1 ? "" : "s"} con descuadre</strong> frente a sus transacciones:{" "}
                  {unreconciledAccounts.map(u => `${u.accountName} (${u.difference >= 0 ? "+" : "-"}${fmt(Math.abs(u.difference), u.currency)})`).join(" · ")}
                </p>
              </div>
              <Link href="/dashboard/reports" className="btn btn-sm btn-secondary" style={{ fontSize: "0.75rem", textDecoration: "none" }}>
                Ir a Conciliación
              </Link>
            </div>
          ) : (
            <div
              style={{
                background: "var(--color-income-dim)",
                border: "1px solid rgba(34, 197, 94, 0.25)",
                borderRadius: "var(--radius-lg)",
                padding: "0.65rem 1rem",
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
                fontSize: "0.8rem",
                color: "var(--color-income)",
                fontWeight: 600,
              }}
            >
              <CheckCircle2 size={16} />
              <span>Todas tus cuentas ({auditRows.length}) cuadran exactamente con el historial de transacciones.</span>
            </div>
          )
        )}

        {/* Summary */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "1rem" }}>
          {[
            {
              label: "Dinero Disponible (Propio)",
              value: fmt(totalOwnCash),
              color: "var(--color-income)",
              Icon: TrendingUp,
              sub: "Solo efectivo, corriente y ahorros",
            },
            {
              label: "Balance en Tarjetas",
              value: totalCardNet < -0.005
                ? `-${fmt(Math.abs(totalCardNet))}`
                : totalCardNet > 0.005
                  ? `+${fmt(totalCardNet)}`
                  : fmt(0),
              color: totalCardNet < -0.005 ? "var(--color-expense)" : "var(--color-income)",
              Icon: totalCardNet < -0.005 ? TrendingDown : CheckCircle2,
              sub: totalCardNet < -0.005
                ? (totalCardSurplus > 0 ? `Deuda en negativo · A favor: ${fmt(totalCardSurplus)}` : "Pasivo en negativo · resta del patrimonio")
                : totalCardNet > 0.005
                  ? "Saldo a favor por sobrepago"
                  : "Pagadas totalmente (RD$ 0.00)",
            },
            {
              label: "Posición Neta en Cuentas",
              value: `${netAccounts < -0.005 ? "-" : ""}${fmt(Math.abs(netAccounts))}`,
              color: netAccounts >= 0 ? "var(--accent)" : "var(--color-expense)",
              Icon: Wallet,
              sub: "Dinero propio + Balance en tarjetas",
            },
            {
              label: "Crédito Disponible (Banco)",
              value: fmt(totalAvailableCredit),
              color: "var(--color-warning)",
              Icon: ShieldCheck,
              sub: "Línea del banco · NO es dinero propio",
            },
          ].map(s => (
            <div key={s.label} className="kpi-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                <div>
                  <p style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", marginBottom: "0.25rem" }}>{s.label}</p>
                  <p style={{ fontSize: "1.4rem", fontWeight: 800, color: s.color, letterSpacing: "-0.02em", fontVariantNumeric: "tabular-nums" }}>{s.value}</p>
                  <p style={{ fontSize: "0.7rem", color: "var(--text-tertiary)", marginTop: "0.2rem" }}>{s.sub}</p>
                </div>
                <div style={{ width: 36, height: 36, borderRadius: "var(--radius-md)", background: "var(--bg-active)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <s.Icon size={18} color={s.color} />
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Accounts Grid */}
        {accounts.length === 0 ? (
          <div className="card empty-state">
            <div className="empty-state-icon">💳</div>
            <p className="empty-state-title">No hay cuentas registradas</p>
            <p className="empty-state-desc">Añade tu primera cuenta corriente, de ahorros o tarjeta de crédito para empezar a gestionar tus finanzas.</p>
            <button className="btn btn-primary btn-sm" onClick={() => setShowModal(true)}>
              <Plus size={14} /> Crear Primera Cuenta
            </button>
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(330px, 1fr))", gap: "1rem" }}>
            {accounts.map(acc => {
              const cfg = ACCOUNT_TYPES[acc.type as keyof typeof ACCOUNT_TYPES] || ACCOUNT_TYPES.checking;
              const balance = parseFloat(acc.balance);
              const isNegative = balance < 0;
              const audit = auditById.get(acc.id);
              return (
                <div key={acc.id} className="card" style={{ position: "relative", overflow: "hidden", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
                  {/* Card bg accent */}
                  <div
                    style={{
                      position: "absolute",
                      top: 0,
                      right: 0,
                      width: 100,
                      height: 100,
                      background: `radial-gradient(circle, ${cfg.color}25 0%, transparent 70%)`,
                      transform: "translate(25%, -25%)",
                      pointerEvents: "none",
                    }}
                  />

                  <div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "1rem", gap: "0.5rem" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", minWidth: 0 }}>
                        <div style={{ width: 42, height: 42, borderRadius: "var(--radius-lg)", background: cfg.bg, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                          <cfg.icon size={20} color={cfg.color} />
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <p style={{ fontWeight: 700, fontSize: "0.9375rem", letterSpacing: "-0.01em", margin: 0 }}>{acc.name}</p>
                          <div style={{ display: "flex", alignItems: "center", gap: "0.35rem", flexWrap: "wrap", marginTop: "0.25rem" }}>
                            <span style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>{cfg.label}</span>
                            {acc.ownerMember ? (
                              <span className="badge badge-investment" style={{ fontSize: "0.6875rem", display: "inline-flex", alignItems: "center", gap: 3 }}>
                                <User size={10} /> Personal: {acc.ownerMember.displayName}
                              </span>
                            ) : acc.business ? (
                              <span className="badge badge-warning" style={{ fontSize: "0.6875rem", display: "inline-flex", alignItems: "center", gap: 3 }}>
                                <Building2 size={10} /> {acc.business.name}
                              </span>
                            ) : (
                              <span className="badge badge-secondary" style={{ fontSize: "0.6875rem" }}>
                                🏠 Hogar
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: "0.25rem", flexShrink: 0 }}>
                        {acc.type === "credit" && (
                          <button
                            className="btn btn-primary btn-sm"
                            style={{ fontSize: "0.7rem", padding: "0.25rem 0.55rem" }}
                            onClick={() => setPayingCard(acc)}
                            title="Registrar pago a esta tarjeta desde banco o efectivo"
                          >
                            Pagar
                          </button>
                        )}
                        <button
                          className="btn btn-secondary btn-sm"
                          style={{ fontSize: "0.7rem", padding: "0.25rem 0.5rem" }}
                          onClick={() => {
                            const st = acc.type === "credit" ? getCreditCardState(acc) : null;
                            setAdjustingAccount(acc);
                            if (st) {
                              if (st.debtCents > 0) {
                                setAdjustCardMode("debt");
                                setAdjustValue((st.debtCents / 100).toFixed(2));
                              } else if (st.surplusCents > 0) {
                                setAdjustCardMode("surplus");
                                setAdjustValue((st.surplusCents / 100).toFixed(2));
                              } else {
                                setAdjustCardMode("paid");
                                setAdjustValue("0");
                              }
                            } else {
                              setAdjustValue(String(parseFloat(acc.balance || "0")));
                            }
                            setAdjustReason("");
                          }}
                          title="Ajuste contable auditado"
                        >
                          Ajustar
                        </button>
                        <button
                          className="btn btn-ghost btn-icon btn-sm"
                          onClick={() => { setEditingAccount(acc); setShowModal(true); }}
                          title="Editar cuenta"
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          className="btn btn-ghost btn-icon btn-sm"
                          style={{ color: "var(--color-expense)" }}
                          onClick={() => handleDelete(acc.id, acc.name)}
                          title="Eliminar cuenta"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    {acc.type === "credit" ? (() => {
                      const cardSt = getCreditCardState(acc);
                      const hasDebt = cardSt.debtCents > 0;
                      const hasSurplus = cardSt.surplusCents > 0;
                      return (
                        <>
                          <div style={{ marginBottom: "1rem" }}>
                            <p style={{ fontSize: "0.75rem", color: "var(--text-tertiary)", marginBottom: "0.25rem" }}>
                              {hasDebt
                                ? "Balance de Tarjeta (Deuda al banco)"
                                : hasSurplus
                                  ? "Balance de Tarjeta (Saldo a favor)"
                                  : "Balance de Tarjeta (Pagada totalmente)"}
                            </p>
                            <p
                              style={{
                                fontSize: "1.75rem",
                                fontWeight: 800,
                                color: hasDebt ? "var(--color-expense)" : "var(--color-income)",
                                letterSpacing: "-0.03em",
                                fontVariantNumeric: "tabular-nums",
                                display: "flex",
                                alignItems: "baseline",
                                gap: "0.4rem",
                                flexWrap: "wrap",
                              }}
                            >
                              <span>
                                {hasDebt
                                  ? `-${fmt(cardSt.debtCents / 100, acc.currency)}`
                                  : hasSurplus
                                    ? `+${fmt(cardSt.surplusCents / 100, acc.currency)}`
                                    : fmt(0, acc.currency)}
                              </span>
                              {hasDebt && (
                                <span style={{ fontSize: "0.72rem", color: "var(--color-expense)", background: "var(--color-expense-dim)", padding: "0.12rem 0.45rem", borderRadius: 999, fontWeight: 700 }}>
                                  Deuda
                                </span>
                              )}
                              {!hasDebt && !hasSurplus && (
                                <span style={{ fontSize: "0.72rem", color: "var(--color-income)", background: "var(--color-income-dim)", padding: "0.12rem 0.45rem", borderRadius: 999, fontWeight: 700 }}>
                                  Al día
                                </span>
                              )}
                              {hasSurplus && (
                                <span style={{ fontSize: "0.72rem", color: "var(--color-income)", background: "var(--color-income-dim)", padding: "0.12rem 0.45rem", borderRadius: 999, fontWeight: 700 }}>
                                  A favor
                                </span>
                              )}
                            </p>
                          </div>
                          {acc.creditLimit && (
                            <div style={{ background: "var(--bg-active)", padding: "0.75rem", borderRadius: "var(--radius-md)", marginBottom: "0.75rem" }}>
                              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.375rem", gap: "0.5rem" }}>
                                <span style={{ fontSize: "0.73rem", color: "var(--text-secondary)" }}>Disponible del Banco (no propio)</span>
                                <span style={{ fontSize: "0.75rem", fontWeight: 600, color: "var(--text-primary)" }}>
                                  {fmt(cardSt.availableCents / 100, acc.currency)} / {fmt(cardSt.creditLimitCents / 100, acc.currency)}
                                </span>
                              </div>
                              <div className="progress-bar">
                                <div
                                  className="progress-fill"
                                  style={{
                                    width: `${Math.min(100, Math.max(0, cardSt.utilizationPct))}%`,
                                    background: cardSt.utilizationPct > 50 ? "var(--color-expense)" : cfg.color,
                                  }}
                                />
                              </div>
                              {acc.paymentDueDay && (
                                <div style={{ marginTop: "0.5rem", display: "flex", alignItems: "center", gap: "0.375rem" }}>
                                  <AlertCircle size={12} color="var(--color-warning)" />
                                  <span style={{ fontSize: "0.73rem", color: "var(--text-secondary)" }}>
                                    Corte: día {acc.statementDay ?? 15} · Pago límite: día {acc.paymentDueDay} (Mín. {fmt(parseFloat(acc.minimumPayment ?? "0"), acc.currency)})
                                  </span>
                                </div>
                              )}
                            </div>
                          )}
                        </>
                      );
                    })() : (
                      <div style={{ marginBottom: "1rem" }}>
                        <p style={{ fontSize: "0.75rem", color: "var(--text-tertiary)", marginBottom: "0.25rem" }}>Saldo Disponible (Propio)</p>
                        <p style={{ fontSize: "1.75rem", fontWeight: 800, color: isNegative ? "var(--color-expense)" : "var(--text-primary)", letterSpacing: "-0.03em", fontVariantNumeric: "tabular-nums" }}>
                          {fmt(balance, acc.currency)}
                        </p>
                      </div>
                    )}
                  </div>

                  <div style={{ marginTop: "0.5rem", paddingTop: "0.75rem", borderTop: "1px solid var(--border-hair)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                      <span style={{ fontSize: "0.72rem", color: "var(--text-tertiary)" }}>{acc.currency}</span>
                      {audit ? (
                        audit.isReconciled ? (
                          <span style={{ fontSize: "0.72rem", fontWeight: 600, color: "var(--color-income)", display: "inline-flex", alignItems: "center", gap: 3 }}>
                            <CheckCircle2 size={12} /> Cuadrada · {audit.txCount} mov.
                          </span>
                        ) : (
                          <span
                            style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--color-expense)", display: "inline-flex", alignItems: "center", gap: 3 }}
                            title={`Saldo guardado: ${fmt(audit.storedBalance, acc.currency)} · Calculado por transacciones: ${fmt(audit.computedBalance, acc.currency)}`}
                          >
                            <AlertCircle size={12} /> Descuadre: {audit.difference >= 0 ? "+" : "-"}{fmt(Math.abs(audit.difference), acc.currency)}
                          </span>
                        )
                      ) : (
                        <span style={{ fontSize: "0.72rem", fontWeight: 600, color: "var(--color-income)", display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
                          <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--color-income)", display: "inline-block" }} /> Activa
                        </span>
                      )}
                    </div>
                    <Link
                      href={`/dashboard/transactions?account=${acc.id}`}
                      className="btn btn-ghost btn-sm"
                      style={{ fontSize: "0.72rem", padding: "0.2rem 0.5rem", gap: "0.25rem", textDecoration: "none", color: "var(--accent)" }}
                    >
                      <ListFilter size={12} /> Ver movimientos
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
