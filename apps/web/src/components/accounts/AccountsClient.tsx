"use client";

import { useState, useEffect } from "react";
import { Plus, CreditCard, Wallet, PiggyBank, Banknote, Pencil, Trash2, X, Check, TrendingUp, TrendingDown, AlertCircle, ShieldCheck, User, Building2 } from "lucide-react";
import { useToast } from "@/components/ui/ToastContext";
import { getAccounts, createAccount, updateAccount, adjustAccountBalance, deleteAccount, getMembers } from "@/lib/actions/entities";
import { getBusinesses } from "@/lib/actions/businesses-projects-loans";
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

export function AccountsClient() {
  const toast = useToast();
  const [accounts, setAccounts] = useState<AccountItem[]>(INITIAL_ACCOUNTS);
  const [membersList, setMembersList] = useState<Array<{ id: string; displayName: string }>>([]);
  const [businessesList, setBusinessesList] = useState<Array<{ id: string; name: string }>>([]);
  const [showModal, setShowModal] = useState(false);
  const [editingAccount, setEditingAccount] = useState<AccountItem | null>(null);
  const [adjustingAccount, setAdjustingAccount] = useState<AccountItem | null>(null);
  const [adjustValue, setAdjustValue] = useState("");
  const [adjustReason, setAdjustReason] = useState("");

  useEffect(() => {
    let active = true;
    Promise.all([
      getAccounts(),
      getMembers(),
      getBusinesses(),
    ])
      .then(([accsData, memsData, bizsData]) => {
        if (!active) return;
        if (memsData) {
          setMembersList(memsData.map((m: any) => ({ id: m.id, displayName: m.displayName })));
        }
        if (bizsData) {
          setBusinessesList(bizsData.map((b: any) => ({ id: b.id, name: b.name })));
        }
        if (accsData) {
          setAccounts(
            accsData.map((a: any) => ({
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
            }))
          );
        }
      })
      .catch((err) => console.error("Error loading accounts:", err));
    return () => {
      active = false;
    };
  }, []);

  const fmt = (n: number | string, currency = "DOP") => {
    return formatMoney(n, currency);
  };

  const position = computeHouseholdPosition(accounts, [], [], "DOP");
  const totalOwnCash = position.primary.ownCashCents / 100;
  const totalCardDebt = position.primary.cardDebtCents / 100;
  const totalCardSurplus = position.primary.cardSurplusCents / 100;
  const totalAvailableCredit = position.primary.availableCreditCents / 100;
  const netAccounts = totalOwnCash + totalCardSurplus - totalCardDebt;

  const handleAdjustBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustingAccount) return;
    const isCredit = adjustingAccount.type === "credit";
    const parsed = parseFloat(adjustValue);
    if (isNaN(parsed)) {
      toast.error("Ingresa un monto válido");
      return;
    }
    // Para tarjeta de crédito el usuario ingresa deuda (>= 0), que contablemente es -deuda
    const targetBalance = isCredit ? -Math.abs(parsed) : parsed;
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
    const refreshed = await getAccounts();
    if (refreshed) {
      setAccounts(
        refreshed.map((a: any) => ({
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
        }))
      );
    }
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
        const refreshed = await getAccounts();
        if (refreshed) {
          setAccounts(refreshed.map((a: any) => ({
            id: a.id, name: a.name, type: a.type, balance: String(a.balance ?? "0"),
            currency: a.currency ?? "DOP", isActive: a.isActive ?? true,
            creditLimit: a.creditLimit ? String(a.creditLimit) : null,
            availableCredit: a.availableCredit ? String(a.availableCredit) : null,
            statementDay: a.statementDay, paymentDueDay: a.paymentDueDay,
            minimumPayment: a.minimumPayment ? String(a.minimumPayment) : null,
            ownerMemberId: a.ownerMemberId || null, businessId: a.businessId || null,
            ownerMember: a.ownerMember ? { id: a.ownerMember.id, displayName: a.ownerMember.displayName } : null,
            business: a.business ? { id: a.business.id, name: a.business.name } : null,
          })));
        }
        toast.success("Cuenta actualizada exitosamente");
      } else {
        const isCredit = saved.type === "credit";
        const initialAmt = saved.balance ? Math.max(0, parseFloat(saved.balance)) : 0;
        const res = await createAccount({
          name: saved.name!,
          type: (saved.type as any) || "checking",
          balance: isCredit ? 0 : initialAmt,
          initialDebt: isCredit ? initialAmt : undefined,
          currency: saved.currency || "DOP",
          ownerMemberId: saved.ownerMemberId,
          businessId: saved.businessId,
          creditLimit: saved.creditLimit ? parseFloat(saved.creditLimit) : undefined,
          statementDay: saved.statementDay ? Number(saved.statementDay) : undefined,
          paymentDueDay: saved.paymentDueDay ? Number(saved.paymentDueDay) : undefined,
          minimumPayment: saved.minimumPayment ? parseFloat(saved.minimumPayment) : undefined,
        });
        const created = res.account;
        const memObj = membersList.find(m => m.id === saved.ownerMemberId);
        const bizObj = businessesList.find(b => b.id === saved.businessId);
        const newAcc: AccountItem = {
          id: created.id,
          name: created.name,
          type: created.type,
          balance: String(created.balance),
          currency: created.currency,
          isActive: true,
          ownerMemberId: created.ownerMemberId || null,
          businessId: created.businessId || null,
          ownerMember: memObj || null,
          business: bizObj || null,
          creditLimit: created.creditLimit ? String(created.creditLimit) : null,
          availableCredit: created.availableCredit ? String(created.availableCredit) : null,
          statementDay: created.statementDay,
          paymentDueDay: created.paymentDueDay,
          minimumPayment: created.minimumPayment ? String(created.minimumPayment) : null,
        };
        setAccounts(prev => [newAcc, ...prev]);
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
        setAccounts(prev => prev.filter(a => a.id !== id));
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

      {adjustingAccount && (
        <div
          className="overlay"
          style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
          onClick={() => setAdjustingAccount(null)}
        >
          <div className="modal" style={{ width: "min(440px, 95vw)" }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2 style={{ fontWeight: 700, fontSize: "1.0625rem" }}>Ajustar Saldo: {adjustingAccount.name}</h2>
              <button className="btn btn-ghost btn-icon" onClick={() => setAdjustingAccount(null)}><X size={18} /></button>
            </div>
            <form onSubmit={handleAdjustBalance}>
              <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: "0.875rem" }}>
                <div className="form-group">
                  <label className="label">
                    {adjustingAccount.type === "credit" ? "Deuda real actual" : "Saldo real actual"}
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
                <p style={{ fontSize: "0.73rem", color: "var(--text-tertiary)" }}>
                  Se registrará una transacción de tipo <strong>Ajuste Contable</strong> auditada (no afecta ingresos ni gastos del mes).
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
            <p className="page-subtitle">Control de liquidez, cuentas de ahorro y tarjetas de crédito</p>
          </div>
          <button
            className="btn btn-primary"
            onClick={() => { setEditingAccount(null); setShowModal(true); }}
          >
            <Plus size={16} /> Nueva Cuenta
          </button>
        </div>

        {/* Summary */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "1rem" }}>
          {[
            { label: "Dinero Disponible (Propio)", value: fmt(totalOwnCash), color: "var(--color-income)", Icon: TrendingUp, sub: "Solo efectivo, corriente y ahorros" },
            { label: "Deuda en Tarjetas", value: fmt(totalCardDebt), color: "var(--color-expense)", Icon: TrendingDown, sub: totalCardSurplus > 0 ? `Saldo a favor: ${fmt(totalCardSurplus)}` : "Pasivo crediticio" },
            { label: "Patrimonio Neto en Cuentas", value: fmt(netAccounts), color: "var(--accent)", Icon: Wallet, sub: "Propio + a favor − deuda" },
            { label: "Crédito Disponible (Banco)", value: fmt(totalAvailableCredit), color: "var(--color-warning)", Icon: ShieldCheck, sub: "Informativo · NO es dinero propio" },
          ].map(s => (
            <div key={s.label} className="kpi-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                <div>
                  <p style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", marginBottom: "0.25rem" }}>{s.label}</p>
                  <p style={{ fontSize: "1.4rem", fontWeight: 800, color: s.color, letterSpacing: "-0.02em" }}>{s.value}</p>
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
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: "1rem" }}>
            {accounts.map(acc => {
              const cfg = ACCOUNT_TYPES[acc.type as keyof typeof ACCOUNT_TYPES] || ACCOUNT_TYPES.checking;
              const balance = parseFloat(acc.balance);
              const isNegative = balance < 0;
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
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "1rem" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
                        <div style={{ width: 42, height: 42, borderRadius: "var(--radius-lg)", background: cfg.bg, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                          <cfg.icon size={20} color={cfg.color} />
                        </div>
                        <div>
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
                      <div style={{ display: "flex", gap: "0.25rem" }}>
                        <button
                          className="btn btn-secondary btn-sm"
                          style={{ fontSize: "0.7rem", padding: "0.25rem 0.5rem" }}
                          onClick={() => {
                            const st = acc.type === "credit" ? getCreditCardState(acc) : null;
                            setAdjustingAccount(acc);
                            setAdjustValue(st ? String(st.debtCents / 100) : String(parseFloat(acc.balance || "0")));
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
                      return (
                        <>
                          <div style={{ marginBottom: "1rem" }}>
                            <p style={{ fontSize: "0.75rem", color: "var(--text-tertiary)", marginBottom: "0.25rem" }}>
                              {cardSt.surplusCents > 0 ? "Saldo a Favor (sobrepago)" : "Deuda Actual"}
                            </p>
                            <p style={{ fontSize: "1.75rem", fontWeight: 800, color: cardSt.debtCents > 0 ? "var(--color-expense)" : "var(--color-income)", letterSpacing: "-0.03em" }}>
                              {cardSt.surplusCents > 0
                                ? fmt(cardSt.surplusCents / 100, acc.currency)
                                : fmt(cardSt.debtCents / 100, acc.currency)}
                              {cardSt.debtCents > 0 && <span style={{ fontSize: "0.75rem", color: "var(--color-expense)", marginLeft: 6, fontWeight: 600 }}>deuda</span>}
                              {cardSt.debtCents === 0 && cardSt.surplusCents === 0 && <span style={{ fontSize: "0.75rem", color: "var(--color-income)", marginLeft: 6, fontWeight: 600 }}>al día</span>}
                            </p>
                          </div>
                          {acc.creditLimit && (
                            <div style={{ background: "var(--bg-active)", padding: "0.75rem", borderRadius: "var(--radius-md)", marginBottom: "0.75rem" }}>
                              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.375rem" }}>
                                <span style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>Crédito Disponible (Banco)</span>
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
                        <p style={{ fontSize: "1.75rem", fontWeight: 800, color: isNegative ? "var(--color-expense)" : "var(--text-primary)", letterSpacing: "-0.03em" }}>
                          {fmt(balance, acc.currency)}
                        </p>
                      </div>
                    )}
                  </div>

                  <div style={{ marginTop: "0.5rem", paddingTop: "0.75rem", borderTop: "1px solid var(--border-hair)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: "0.75rem", color: "var(--text-tertiary)" }}>Moneda: {acc.currency}</span>
                    <span style={{ fontSize: "0.73rem", fontWeight: 600, color: "var(--color-income)", display: "flex", alignItems: "center", gap: "0.25rem" }}>
                      <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--color-income)", display: "inline-block" }} /> Activa
                    </span>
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
