"use client";

import { useState, useMemo, useEffect } from "react";
import {
  Plus, Search, Filter, Download, ArrowUpCircle, ArrowDownCircle,
  ArrowLeftRight, Pencil, Trash2, ChevronLeft, ChevronRight,
  X, Check, Calendar, CreditCard, Banknote, Tag, User, Paperclip, Repeat,
  FileSpreadsheet, Eye, AlertCircle, Building2, Clock, CheckCircle2, DollarSign
} from "lucide-react";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import { useToast } from "@/components/ui/ToastContext";
import { useUser } from "@clerk/nextjs";
import { formatMoney } from "@/lib/geo";
import { useSafeBackdropClose } from "@/lib/useSafeBackdropClose";
import { getTransactions, createTransaction, updateTransaction, deleteTransaction, confirmPendingTransaction } from "@/lib/actions/transactions";
import { getAccounts, getCategories, getMembers } from "@/lib/actions/entities";
import { getBusinessList } from "@/lib/actions/businesses-projects-loans";
import { getAccountAvailableCents, getCreditCardState, isCreditAccountType, toCents } from "@/lib/finance/money";
import { classifyTransaction } from "@/lib/finance/classify";

function formatAccountOptionLabel(a: AccountOption, fallbackCurrency = "DOP"): string {
  const curr = a.currency || fallbackCurrency;
  if (isCreditAccountType(a.type)) {
    const st = getCreditCardState({ balance: a.balance ?? 0, creditLimit: a.creditLimit ?? 0 });
    const balLabel = st.debtCents > 0
      ? `Deuda: -${formatMoney(st.debtCents / 100, curr)}`
      : st.surplusCents > 0
        ? `A favor: +${formatMoney(st.surplusCents / 100, curr)}`
        : `Al día: ${formatMoney(0, curr)}`;
    return `${a.name} (${balLabel} · Disp. banco: ${formatMoney(st.availableCents / 100, curr)})`;
  }
  return `${a.name} (Saldo: ${formatMoney(parseFloat(String(a.balance ?? 0)), curr)})`;
}

// ─── Types ────────────────────────────────────────────────────────────────────
export interface AccountOption {
  id: string;
  name: string;
  type?: string;
  balance?: string | number;
  creditLimit?: string | number | null;
  currency?: string;
  businessId?: string | null;
}

export interface TransactionItem {
  id: string;
  description: string;
  category: { id?: string; name: string; color: string } | null;
  account: { id?: string; name: string };
  toAccount?: { id?: string; name: string } | null;
  member: { id?: string; displayName: string } | null;
  business?: { id?: string; name: string } | null;
  fundingBusiness?: { id?: string; name: string } | null;
  type: "income" | "expense" | "transfer";
  amount: string;
  currency: string;
  date: Date;
  dueDate?: Date | null;
  counterparty?: string | null;
  status: "cleared" | "pending" | "reconciled";
  attachmentUrl?: string | null;
  isRecurring?: boolean;
  recurringFrequency?: string;
  notes?: string;
  conceptType?: string | null;
  costBreakdown?: Record<string, any> | null;
  quoteId?: string | null;
}

const INITIAL_TRANSACTIONS: TransactionItem[] = [];

const MONTH_SHORT = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
const MONTH_FULL = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"
];

const TYPE_CONFIG = {
  income: { label: "Ingreso", color: "var(--color-income)", Icon: ArrowUpCircle, bg: "var(--color-income-dim)" },
  expense: { label: "Egreso", color: "var(--color-expense)", Icon: ArrowDownCircle, bg: "var(--color-expense-dim)" },
  transfer: { label: "Transferencia", color: "var(--color-transfer)", Icon: ArrowLeftRight, bg: "var(--color-transfer-dim)" },
};

const STATUS_CONFIG = {
  cleared: { label: "Conciliado", color: "var(--color-income)" },
  pending: { label: "Pendiente por Cobrar", color: "var(--color-warning)" },
  reconciled: { label: "Reconciliado", color: "var(--accent)" },
};

// ─── Modal de Confirmación / Abono (Por Cobrar y Por Pagar) ──────────────────
function ConfirmCollectionModal({
  onClose,
  onConfirm,
  transaction,
  accountsList,
}: {
  onClose: () => void;
  onConfirm: (txId: string, accountId: string, depositDate: string, amount?: number) => Promise<void>;
  transaction: TransactionItem;
  accountsList: AccountOption[];
}) {
  const isPayable = transaction.type === "expense";
  const maxAmount = parseFloat(transaction.amount || "0");
  const [selectedAccountId, setSelectedAccountId] = useState(
    transaction.account?.id || (accountsList[0]?.id ?? "")
  );
  const [depositDate, setDepositDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [amountStr, setAmountStr] = useState(maxAmount.toFixed(2));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const backdropProps = useSafeBackdropClose(onClose);

  const selectedAcc = accountsList.find(a => a.id === selectedAccountId);
  const numericAmount = parseFloat(amountStr) || 0;
  const availCents = selectedAcc
    ? getAccountAvailableCents({
        id: selectedAcc.id,
        name: selectedAcc.name,
        type: selectedAcc.type || "checking",
        balance: selectedAcc.balance ?? 0,
        creditLimit: selectedAcc.creditLimit ?? 0,
      })
    : 0;
  const insufficient = Boolean(isPayable && selectedAcc && toCents(numericAmount) > availCents);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (numericAmount <= 0 || numericAmount > maxAmount + 0.001 || insufficient) return;
    setIsSubmitting(true);
    try {
      const isPartial = numericAmount < maxAmount - 0.009;
      await onConfirm(transaction.id, selectedAccountId, depositDate, isPartial ? numericAmount : undefined);
      onClose();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="overlay"
      style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
      {...backdropProps}
    >
      <div className="modal" style={{ width: "min(480px, 95vw)" }}>
        <div className="modal-header">
          <h2 style={{ fontWeight: 700, fontSize: "1.0625rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <DollarSign size={20} color={isPayable ? "var(--color-expense)" : "var(--color-income)"} />
            {isPayable ? "Registrar Pago / Abono (Por Pagar)" : "Confirmar Cobro / Abono (Por Cobrar)"}
          </h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose}><X size={18} /></button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            <div style={{ background: isPayable ? "var(--color-expense-dim)" : "var(--color-income-dim)", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-md)", padding: "1rem" }}>
              <p style={{ fontSize: "0.75rem", color: "var(--text-secondary)", marginBottom: "0.25rem", textTransform: "uppercase", fontWeight: 700 }}>
                {isPayable ? "Saldo pendiente por pagar:" : "Saldo pendiente por cobrar:"}
              </p>
              <p style={{ fontSize: "1.625rem", fontWeight: 800, color: isPayable ? "var(--color-expense)" : "var(--color-income)" }}>
                {formatMoney(transaction.amount, transaction.currency)}
              </p>
              <p style={{ fontSize: "0.875rem", color: "var(--text-primary)", fontWeight: 600, marginTop: "0.35rem" }}>
                {transaction.description} {transaction.counterparty ? `· ${transaction.counterparty}` : ""} {transaction.business ? `· ${transaction.business.name}` : ""}
              </p>
            </div>

            <div className="form-group">
              <label className="label">{isPayable ? "¿De qué cuenta sale el dinero? *" : "¿A qué cuenta ingresó el dinero? *"}</label>
              <select
                className="input"
                value={selectedAccountId}
                onChange={e => setSelectedAccountId(e.target.value)}
                required
              >
                {accountsList.map(a => (
                  <option key={a.id} value={a.id}>
                    {formatAccountOptionLabel(a, transaction.currency || "DOP")}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
              <div className="form-group">
                <label className="label">Monto a {isPayable ? "pagar" : "cobrar"} (abono parcial) *</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  max={maxAmount.toFixed(2)}
                  className="input"
                  value={amountStr}
                  onChange={e => setAmountStr(e.target.value)}
                  required
                />
              </div>
              <div className="form-group">
                <label className="label">Fecha *</label>
                <input
                  type="date"
                  className="input"
                  value={depositDate}
                  onChange={e => setDepositDate(e.target.value)}
                  required
                />
              </div>
            </div>

            {insufficient && (
              <div style={{ padding: "0.625rem 0.75rem", borderRadius: "var(--radius-sm)", background: "var(--color-expense-dim)", border: "1px solid var(--color-expense)", fontSize: "0.75rem", color: "var(--color-expense)" }}>
                <strong>Balance insuficiente:</strong> "{selectedAcc?.name}" posee {formatMoney(availCents / 100, selectedAcc?.currency || transaction.currency)} y se requieren {formatMoney(numericAmount, transaction.currency)}. Registre primero un ingreso o transferencia.
              </div>
            )}

            <div style={{ display: "flex", alignItems: "flex-start", gap: "0.5rem", background: "var(--surface-2)", padding: "0.625rem 0.75rem", borderRadius: "var(--radius-sm)" }}>
              <CheckCircle2 size={16} color={isPayable ? "var(--color-warning)" : "var(--color-income)"} style={{ flexShrink: 0, marginTop: 2 }} />
              <p style={{ fontSize: "0.75rem", color: "var(--text-secondary)", margin: 0, lineHeight: 1.4 }}>
                {numericAmount < maxAmount - 0.009
                  ? `Se registrará un abono parcial de ${formatMoney(numericAmount, transaction.currency)} y quedarán pendientes ${formatMoney(maxAmount - numericAmount, transaction.currency)}.`
                  : `Al confirmar, se liquidará completamente y el balance de "${selectedAcc?.name || "la cuenta"}" se actualizará en ${formatMoney(numericAmount, transaction.currency)}.`}
              </p>
            </div>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={isSubmitting}>
              Cancelar
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={isSubmitting || insufficient || numericAmount <= 0 || numericAmount > maxAmount + 0.001}
              style={{ background: isPayable ? "var(--color-expense)" : "var(--color-income)", borderColor: isPayable ? "var(--color-expense)" : "var(--color-income)" }}
            >
              <Check size={15} /> {isSubmitting ? "Procesando..." : isPayable ? "Confirmar Pago" : "Confirmar Cobro"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

const CATEGORIES_LIST = [
  { id: "cat1", name: "Alimentación", color: "#6366f1", type: "expense" as const },
  { id: "cat2", name: "Transporte", color: "#f97316", type: "expense" as const },
  { id: "cat3", name: "Vivienda", color: "#8b5cf6", type: "expense" as const },
  { id: "cat4", name: "Salud", color: "#06b6d4", type: "expense" as const },
  { id: "cat5", name: "Entretenimiento", color: "#ec4899", type: "expense" as const },
  { id: "cat6", name: "Salario", color: "#22c55e", type: "income" as const },
  { id: "cat7", name: "Negocios", color: "#14b8a6", type: "income" as const },
  { id: "cat8", name: "Deudas", color: "#f59e0b", type: "expense" as const },
  { id: "cat9", name: "Servicios", color: "#84cc16", type: "expense" as const },
];

const ACCOUNTS_LIST = [
  { id: "acc1", name: "Cuenta Corriente", currency: "DOP" },
  { id: "acc2", name: "Tarjeta Visa", currency: "DOP" },
  { id: "acc3", name: "Cuenta Ahorros", currency: "DOP" },
  { id: "acc4", name: "Efectivo", currency: "DOP" },
];

const MEMBERS_LIST = [
  { id: "mem1", displayName: "Ana M." },
  { id: "mem2", displayName: "Carlos R." },
  { id: "mem3", displayName: "Hogar" },
];

// ─── Transaction Form Modal ────────────────────────────────────────────────────
function TransactionModal({
  onClose,
  onSave,
  initialData,
  categoriesList = [],
  accountsList = [],
  membersList = [],
  businessesList = [],
  currentMemberId,
  defaultBusinessId,
  householdCurrency = "DOP",
}: {
  onClose: () => void;
  onSave: (tx: Partial<TransactionItem>) => void;
  initialData?: TransactionItem | null;
  categoriesList: Array<{ id: string; name: string; color?: string; type?: "income" | "expense" }>;
  accountsList: AccountOption[];
  membersList: Array<{ id: string; displayName: string; clerkUserId?: string; isCurrentUser?: boolean }>;
  businessesList?: Array<{ id: string; name: string; type?: string }>;
  currentMemberId?: string;
  defaultBusinessId?: string;
  householdCurrency?: string;
}) {
  const normalizeType = (t?: string | null) => {
    if (!t) return "";
    const s = String(t).toLowerCase().trim();
    if (s === "income" || s === "ingreso" || s === "ingresos") return "income";
    if (s === "expense" || s === "egreso" || s === "egresos") return "expense";
    if (s === "transfer" || s === "transferencia" || s === "transferencias") return "transfer";
    return s;
  };

  const initialType = (initialData?.type ?? "expense") as "income" | "expense" | "transfer";
  const initialNormType = normalizeType(initialType);
  const matchingInitialCats = categoriesList.filter(c => initialNormType === "transfer" ? true : normalizeType(c.type) === initialNormType);

  const initialBusinessId = useMemo(() => {
    if (initialData?.business?.id) return initialData.business.id;
    if (initialData?.category?.name) {
      const match = businessesList.find(b => b.name.toLowerCase().trim() === initialData.category?.name.toLowerCase().trim());
      if (match) return match.id;
    }
    if (defaultBusinessId) return defaultBusinessId;
    return "";
  }, [initialData, businessesList, defaultBusinessId]);

  const defaultCatId = useMemo(() => {
    if (initialData?.category?.id) return initialData.category.id;
    if (initialData?.category?.name) {
      const match = matchingInitialCats.find(c => c.name.toLowerCase().trim() === initialData.category?.name.toLowerCase().trim());
      if (match) return match.id;
    }
    if (initialBusinessId) {
      const biz = businessesList.find(b => b.id === initialBusinessId);
      if (biz) {
        const match = matchingInitialCats.find(c => c.name.toLowerCase().trim() === biz.name.toLowerCase().trim());
        if (match) return match.id;
      }
    }
    return "";
  }, [initialData, matchingInitialCats, initialBusinessId, businessesList]);

  const initialMemberId = useMemo(() => {
    if (initialData?.member?.id) return initialData.member.id;
    if (initialData?.member?.displayName) {
      const match = membersList.find(m => m.displayName === initialData.member?.displayName);
      if (match) return match.id;
    }
    // Nueva transacción: pre-seleccionar al usuario conectado
    if (currentMemberId) return currentMemberId;
    const currentM = membersList.find(m => m.isCurrentUser);
    if (currentM) return currentM.id;
    return membersList[0]?.id || "";
  }, [initialData, currentMemberId, membersList]);

  const [memberManuallySelected, setMemberManuallySelected] = useState(false);

  const [form, setForm] = useState({
    type: initialType,
    amount: initialData?.amount ?? "",
    description: initialData?.description ?? "",
    date: initialData ? format(initialData.date, "yyyy-MM-dd") : format(new Date(), "yyyy-MM-dd"),
    categoryId: defaultCatId,
    accountId: initialData?.account?.id || (accountsList.find(a => a.name === initialData?.account?.name)?.id ?? (accountsList[0]?.id || "")),
    toAccountId: initialData?.toAccount?.id || (accountsList[1]?.id || ""),
    memberId: initialMemberId,
    businessId: initialBusinessId,
    fundingBusinessId: initialData?.fundingBusiness?.id ?? "",
    dueDate: initialData?.dueDate ? format(initialData.dueDate, "yyyy-MM-dd") : "",
    counterparty: initialData?.counterparty ?? "",
    conceptType: (initialData as any)?.conceptType ?? "",
    transferFlow: "expense" as "income" | "expense",
    status: initialData?.status ?? "cleared",
    isRecurring: initialData?.isRecurring ?? false,
    recurringFrequency: initialData?.recurringFrequency ?? "Mensual",
    attachmentUrl: initialData?.attachmentUrl ?? "",
    notes: initialData?.notes ?? "",
  });

  useEffect(() => {
    if (!initialData && !memberManuallySelected && currentMemberId) {
      set("memberId", currentMemberId);
    } else if (!form.memberId && membersList.length > 0) {
      const target = (currentMemberId && membersList.find(m => m.id === currentMemberId))
        || membersList.find(m => m.isCurrentUser)
        || membersList[0];
      if (target) {
        set("memberId", target.id);
      }
    }
  }, [membersList, form.memberId, currentMemberId, initialData, memberManuallySelected]);

  const toast = useToast();
  const [fileName, setFileName] = useState<string>("");

  const set = (k: string, v: any) => setForm(f => ({ ...f, [k]: v }));

  const { businessCategories, generalCategories } = useMemo(() => {
    const targetNorm = normalizeType(form.type);
    const available = targetNorm === "transfer"
      ? categoriesList
      : categoriesList.filter(c => normalizeType(c.type) === targetNorm);

    const bizNames = new Set(businessesList.map(b => b.name.toLowerCase().trim()));
    const bizCats: typeof categoriesList = [];
    const genCats: typeof categoriesList = [];

    available.forEach(c => {
      if (bizNames.has(c.name.toLowerCase().trim())) {
        bizCats.push(c);
      } else {
        genCats.push(c);
      }
    });

    return { businessCategories: bizCats, generalCategories: genCats };
  }, [categoriesList, businessesList, form.type]);

  const backdropProps = useSafeBackdropClose(onClose);

  const handleCategoryChange = (newCatId: string) => {
    setForm(prev => ({
      ...prev,
      categoryId: newCatId,
    }));
  };

  const handleBusinessChange = (newBizId: string) => {
    setForm(prev => ({
      ...prev,
      businessId: newBizId,
    }));
  };

  const handleTypeChange = (newType: "income" | "expense" | "transfer") => {
    const targetNorm = normalizeType(newType);
    setForm(prev => {
      const matchingCats = categoriesList.filter(c => targetNorm === "transfer" ? true : normalizeType(c.type) === targetNorm);
      const stillValid = matchingCats.some(c => c.id === prev.categoryId);
      const newCatId = stillValid ? prev.categoryId : (matchingCats[0]?.id || "");
      return {
        ...prev,
        type: newType,
        categoryId: newCatId,
      };
    });
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setFileName(file.name);
      const reader = new FileReader();
      reader.onload = () => {
        set("attachmentUrl", reader.result as string);
      };
      reader.readAsDataURL(file);
    }
  };

  const activeBusiness = useMemo(() => {
    if (form.businessId) {
      return businessesList.find(b => b.id === form.businessId) || null;
    }
    return null;
  }, [form.businessId, businessesList]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanDesc = (form.description || "").trim();
    if (!cleanDesc) {
      toast.error("Por favor ingresa una descripción para la transacción");
      return;
    }

    const amountNum = parseFloat(form.amount);
    if (isNaN(amountNum) || amountNum <= 0) {
      toast.error("El monto debe ser un valor numérico mayor a 0");
      return;
    }

    const selectedCat = categoriesList.find(c => c.id === form.categoryId);
    const selectedAcc = accountsList.find(a => a.id === form.accountId) || accountsList[0];
    const selectedToAcc = accountsList.find(a => a.id === form.toAccountId);
    const selectedMem = membersList.find(m => m.id === form.memberId) || (membersList.length > 0 ? membersList[0] : null);
    const selectedBiz = businessesList.find(b => b.id === form.businessId) || null;
    const selectedFundingBiz = businessesList.find(b => b.id === form.fundingBusinessId) || null;

    // Auto-clasificar transferencia hacia tarjeta como pago de tarjeta (P1)
    let resolvedConcept = form.conceptType || undefined;
    if (
      form.type === "transfer" &&
      selectedAcc &&
      selectedToAcc &&
      !isCreditAccountType(selectedAcc.type) &&
      isCreditAccountType(selectedToAcc.type) &&
      !resolvedConcept
    ) {
      resolvedConcept = "card_payment";
    }

    // Validación previa en cliente (P2) cuando la transacción mueve fondos reales
    if (form.status !== "pending" && selectedAcc && (form.type === "expense" || form.type === "transfer")) {
      const availCents = getAccountAvailableCents({
        id: selectedAcc.id,
        name: selectedAcc.name,
        type: selectedAcc.type || "checking",
        balance: selectedAcc.balance ?? 0,
        creditLimit: selectedAcc.creditLimit ?? 0,
      });
      const reqCents = toCents(amountNum);
      if (!initialData && reqCents > availCents) {
        const label = isCreditAccountType(selectedAcc.type) ? "crédito disponible" : "balance disponible";
        toast.error(
          `La cuenta "${selectedAcc.name}" no posee ${label} suficiente (${formatMoney(availCents / 100, selectedAcc.currency || householdCurrency)} disponible, ${formatMoney(amountNum, selectedAcc.currency || householdCurrency)} requerido). Registre primero el ingreso o la transferencia hacia esta cuenta.`
        );
        return;
      }
    }

    onSave({
      id: initialData?.id,
      description: cleanDesc,
      type: form.type as any,
      amount: amountNum.toFixed(2),
      currency: selectedAcc?.currency || householdCurrency || "DOP",
      date: new Date(form.date + "T12:00:00"),
      dueDate: form.status === "pending" && form.dueDate ? new Date(form.dueDate + "T12:00:00") : null,
      counterparty: form.counterparty?.trim() || null,
      status: form.status as any,
      category: selectedCat ? { id: selectedCat.id, name: selectedCat.name, color: selectedCat.color || "#6366f1" } : null,
      account: selectedAcc ? { id: selectedAcc.id, name: selectedAcc.name } : { name: "Principal" },
      toAccount: form.type === "transfer" && selectedToAcc ? { id: selectedToAcc.id, name: selectedToAcc.name } : null,
      member: selectedMem ? { id: selectedMem.id, displayName: selectedMem.displayName } : null,
      business: selectedBiz ? { id: selectedBiz.id, name: selectedBiz.name } : null,
      fundingBusiness: selectedFundingBiz ? { id: selectedFundingBiz.id, name: selectedFundingBiz.name } : null,
      conceptType: resolvedConcept,
      isRecurring: form.isRecurring,
      recurringFrequency: form.isRecurring ? form.recurringFrequency : undefined,
      attachmentUrl: form.attachmentUrl || null,
      notes: form.notes,
    });
    onClose();
  };

  return (
    <div
      className="overlay"
      style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
      {...backdropProps}
    >
      <div className="modal" style={{ width: "min(580px, 95vw)", maxHeight: "90vh", overflowY: "auto" }}>
        <div className="modal-header">
          <h2 style={{ fontWeight: 700, fontSize: "1.0625rem" }}>
            {initialData ? "Editar Transacción" : "Nueva Transacción"}
          </h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose}><X size={18} /></button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            {/* Type Selector */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "0.5rem" }}>
              {(["income", "expense", "transfer"] as const).map(t => {
                const cfg = TYPE_CONFIG[t];
                const active = form.type === t;
                return (
                  <button
                    type="button"
                    key={t}
                    onClick={() => handleTypeChange(t)}
                    style={{
                      padding: "0.625rem",
                      borderRadius: "var(--radius-md)",
                      border: `1.5px solid ${active ? cfg.color : "var(--border-default)"}`,
                      background: active ? cfg.bg : "transparent",
                      color: active ? cfg.color : "var(--text-secondary)",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: "0.375rem",
                      fontSize: "0.8125rem",
                      fontWeight: 600,
                      transition: "all 0.15s",
                    }}
                  >
                    <cfg.Icon size={15} /> {cfg.label}
                  </button>
                );
              })}
            </div>

            {/* Active Business Notification Banner */}
            {activeBusiness && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                  background: "var(--color-investment-dim)",
                  border: "1px solid var(--border-subtle)",
                  padding: "0.625rem 0.875rem",
                  borderRadius: "var(--radius-md)",
                  color: "var(--color-investment)",
                  fontSize: "0.8125rem",
                  fontWeight: 500,
                }}
              >
                <Building2 size={16} style={{ flexShrink: 0 }} />
                <span>
                  Vinculado a la empresa <strong>{activeBusiness.name}</strong> ({activeBusiness.type || "Negocio"}). Impactará su flujo financiero y P&L.
                </span>
              </div>
            )}

            {/* Amount */}
            <div className="form-group">
              <label className="label">Monto *</label>
              <div style={{ position: "relative" }}>
                <span style={{ position: "absolute", left: "0.875rem", top: "50%", transform: "translateY(-50%)", color: "var(--text-muted)", fontWeight: 700 }}>$</span>
                <input
                  className="input"
                  type="number"
                  step="0.01"
                  required
                  placeholder="0.00"
                  style={{ paddingLeft: "2rem", fontSize: "1.125rem", fontWeight: 700 }}
                  value={form.amount}
                  onChange={e => set("amount", e.target.value)}
                />
              </div>
            </div>

            {/* Description */}
            <div className="form-group">
              <label className="label">Descripción *</label>
              <input
                className="input"
                required
                placeholder="Ej: Supermercado, Salario quincenal, Gasolina, Venta de producto..."
                value={form.description}
                onChange={e => set("description", e.target.value)}
              />
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
              {/* Date */}
              <div className="form-group">
                <label className="label"><Calendar size={12} style={{ display: "inline", marginRight: 4 }} />Fecha *</label>
                <input className="input" type="date" value={form.date} onChange={e => set("date", e.target.value)} />
              </div>
              {/* Status */}
              <div className="form-group">
                <label className="label">
                  <Clock size={12} style={{ display: "inline", marginRight: 4 }} />
                  Estado del Dinero *
                </label>
                <select className="input" value={form.status} onChange={e => set("status", e.target.value)}>
                  {form.type === "income" ? (
                    <>
                      <option value="cleared">✅ Cobrado / Recibido (Acreditar a cuenta)</option>
                      <option value="pending">⏳ Pendiente por Cobrar (Cliente debe / Por recibir)</option>
                      <option value="reconciled">🔒 Reconciliado (Verificado en extracto)</option>
                    </>
                  ) : form.type === "expense" ? (
                    <>
                      <option value="cleared">✅ Pagado / Realizado (Debitar de cuenta)</option>
                      <option value="pending">⏳ Pendiente de Pago (Por pagar)</option>
                      <option value="reconciled">🔒 Reconciliado (Verificado en extracto)</option>
                    </>
                  ) : (
                    <>
                      <option value="cleared">✅ Completada</option>
                      <option value="pending">⏳ Pendiente</option>
                      <option value="reconciled">🔒 Reconciliada</option>
                    </>
                  )}
                </select>
              </div>
            </div>

            {form.status === "pending" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.625rem" }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
                  <div className="form-group">
                    <label className="label">Fecha de vencimiento</label>
                    <input className="input" type="date" value={form.dueDate} onChange={e => set("dueDate", e.target.value)} />
                  </div>
                  <div className="form-group">
                    <label className="label">{form.type === "income" ? "Cliente / Deudor" : "Proveedor / Acreedor"}</label>
                    <input
                      className="input"
                      placeholder={form.type === "income" ? "Nombre del cliente..." : "Nombre del proveedor..."}
                      value={form.counterparty}
                      onChange={e => set("counterparty", e.target.value)}
                    />
                  </div>
                </div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.5rem",
                    background: "var(--color-warning-dim)",
                    border: "1px solid var(--border-subtle)",
                    padding: "0.5rem 0.75rem",
                    borderRadius: "var(--radius-md)",
                    color: "var(--color-warning)",
                    fontSize: "0.75rem",
                    fontWeight: 500,
                  }}
                >
                  <AlertCircle size={15} style={{ flexShrink: 0 }} />
                  <span>
                    {form.type === "income"
                      ? "Este ingreso se guardará como pendiente por cobrar y NO afectará el balance hasta que confirmes el cobro."
                      : "Este egreso se guardará como pendiente por pagar y NO afectará el balance hasta que confirmes el pago."}
                  </span>
                </div>
              </div>
            )}

            {/* Account and Category Selection */}
            {form.type === "transfer" ? (
              <>
                {/* Transfer: Source and Target Accounts */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
                  <div className="form-group">
                    <label className="label">
                      <CreditCard size={12} style={{ display: "inline", marginRight: 4 }} />
                      Cuenta Origen *
                    </label>
                    <select className="input" value={form.accountId} onChange={e => set("accountId", e.target.value)}>
                      {accountsList.map(a => (
                        <option key={a.id} value={a.id}>
                          {formatAccountOptionLabel(a, householdCurrency)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="label">
                      <ArrowLeftRight size={12} style={{ display: "inline", marginRight: 4 }} />
                      Cuenta Destino *
                    </label>
                    <select className="input" value={form.toAccountId} onChange={e => set("toAccountId", e.target.value)}>
                      {accountsList.map(a => (
                        <option key={a.id} value={a.id}>
                          {formatAccountOptionLabel(a, householdCurrency)}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Transfer: Category and Business */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
                  <div className="form-group">
                    <label className="label">
                      <Tag size={12} style={{ display: "inline", marginRight: 4 }} />
                      Categoría (Opcional)
                    </label>
                    <select
                      className="input"
                      value={form.categoryId}
                      onChange={e => handleCategoryChange(e.target.value)}
                    >
                      <option value="">Sin categoría</option>
                      {businessCategories.length > 0 && (
                        <optgroup label="🏢 Empresas y Negocios">
                          {businessCategories.map(c => (
                            <option key={c.id} value={c.id}>
                              {c.name} ({c.type === "income" ? "Entrada" : "Salida"})
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {generalCategories.length > 0 && (
                        <optgroup label="📂 Categorías Generales">
                          {generalCategories.map(c => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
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
                      onChange={e => handleBusinessChange(e.target.value)}
                    >
                      <option value="">(Ninguno - Finanzas Hogar)</option>
                      {businessesList.map(b => (
                        <option key={b.id} value={b.id}>
                          {b.name} {b.type ? `(${b.type})` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Transfer: Member & Flow Direction */}
                <div style={{ display: "grid", gridTemplateColumns: form.businessId ? "1fr 1fr" : "1fr", gap: "0.75rem" }}>
                  <div className="form-group">
                    <label className="label"><User size={12} style={{ display: "inline", marginRight: 4 }} />Integrante Responsable</label>
                    <select
                      className="input"
                      value={form.memberId}
                      onChange={e => {
                        setMemberManuallySelected(true);
                        set("memberId", e.target.value);
                      }}
                    >
                      {membersList.length === 0 ? (
                        <option value="">Cargando integrantes del hogar...</option>
                      ) : (
                        membersList.map(m => (
                          <option key={m.id} value={m.id}>
                            {m.displayName}{m.isCurrentUser || m.id === currentMemberId ? " (Tú)" : ""}
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  {form.businessId && (
                    <div className="form-group">
                      <label className="label">Impacto en el Negocio</label>
                      <select
                        className="input"
                        value={form.transferFlow}
                        onChange={e => {
                          const val = e.target.value as "income" | "expense";
                          set("transferFlow", val);
                          const biz = businessesList.find(b => b.id === form.businessId);
                          if (biz) {
                            const matchCat = categoriesList.find(
                              c => c.name.toLowerCase().trim() === biz.name.toLowerCase().trim() && c.type === val
                            );
                            if (matchCat) set("categoryId", matchCat.id);
                          }
                        }}
                      >
                        <option value="expense">Flujo de Salida (Egreso / Pago / Costo)</option>
                        <option value="income">Flujo de Entrada (Ingreso / Aporte / Cobro)</option>
                      </select>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                {/* Income / Expense: Account and Category */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
                  <div className="form-group">
                    <label className="label">
                      <CreditCard size={12} style={{ display: "inline", marginRight: 4 }} />
                      Cuenta *
                    </label>
                    <select className="input" value={form.accountId} onChange={e => set("accountId", e.target.value)}>
                      {accountsList.map(a => (
                        <option key={a.id} value={a.id}>{formatAccountOptionLabel(a, householdCurrency)}</option>
                      ))}
                    </select>
                  </div>

                  <div className="form-group">
                    <label className="label">
                      <Tag size={12} style={{ display: "inline", marginRight: 4 }} />
                      Categoría
                    </label>
                    <select
                      className="input"
                      value={form.categoryId}
                      onChange={e => handleCategoryChange(e.target.value)}
                    >
                      <option value="">Sin categoría</option>
                      {businessCategories.length > 0 && (
                        <optgroup label="🏢 Empresas y Negocios">
                          {businessCategories.map(c => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {generalCategories.length > 0 && (
                        <optgroup label="📂 Categorías del Hogar">
                          {generalCategories.map(c => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </div>
                </div>

                {/* Smart Card-Payment Guard: prevent recording a card payment as an expense on the card */}
                {(() => {
                  const selAcc = accountsList.find(a => a.id === form.accountId);
                  const looksLikeCardPayment = /abono|pago\s*(de\s*)?(tarj|tc|visa|master|amex)/i.test(form.description || "");
                  if (!selAcc || !isCreditAccountType(selAcc.type) || !looksLikeCardPayment) return null;
                  const firstAsset = accountsList.find(a => !isCreditAccountType(a.type));
                  return (
                    <div
                      style={{
                        background: "var(--color-warning-dim)",
                        border: "1px solid var(--color-warning)",
                        borderRadius: "var(--radius-md)",
                        padding: "0.75rem 0.875rem",
                        display: "flex",
                        flexDirection: "column",
                        gap: "0.5rem",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "flex-start", gap: "0.5rem", fontSize: "0.78rem", color: "var(--text-primary)" }}>
                        <AlertCircle size={16} color="var(--color-warning)" style={{ flexShrink: 0, marginTop: 1 }} />
                        <span>
                          <strong>¿Estás pagando o abonando a "{selAcc.name}"?</strong> Si lo registras como <em>{form.type === "expense" ? "Egreso" : "Ingreso"}</em> sobre la tarjeta, <strong>{form.type === "expense" ? "aumentará la deuda en vez de rebajarla" : "no rebajará el dinero de tu cuenta bancaria"}</strong>. Los pagos a tarjetas deben registrarse como <strong>Transferencia</strong> desde tu banco/efectivo hacia la tarjeta.
                        </span>
                      </div>
                      {firstAsset && (
                        <div>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            style={{ background: "var(--color-warning)", borderColor: "var(--color-warning)", color: "#fff", fontSize: "0.75rem" }}
                            onClick={() => {
                              setForm(prev => ({
                                ...prev,
                                type: "transfer",
                                accountId: firstAsset.id,
                                toAccountId: selAcc.id,
                                conceptType: "card_payment",
                              }));
                            }}
                          >
                            <ArrowLeftRight size={13} /> Cambiar a Transferencia (Pago de Tarjeta)
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Income / Expense: Member and Business */}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
                  <div className="form-group">
                    <label className="label"><User size={12} style={{ display: "inline", marginRight: 4 }} />Integrante Responsable</label>
                    <select
                      className="input"
                      value={form.memberId}
                      onChange={e => {
                        setMemberManuallySelected(true);
                        set("memberId", e.target.value);
                      }}
                    >
                      {membersList.length === 0 ? (
                        <option value="">Cargando integrantes del hogar...</option>
                      ) : (
                        membersList.map(m => (
                          <option key={m.id} value={m.id}>
                            {m.displayName}{m.isCurrentUser || m.id === currentMemberId ? " (Tú)" : ""}
                          </option>
                        ))
                      )}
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
                      onChange={e => handleBusinessChange(e.target.value)}
                    >
                      <option value="">(Ninguno - Finanzas Hogar)</option>
                      {businessesList.map(b => (
                        <option key={b.id} value={b.id}>
                          {b.name} {b.type ? `(${b.type})` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Funding Business (trazabilidad entre negocios, P3) */}
                {businessesList.length > 0 && form.type === "expense" && (
                  <div className="form-group">
                    <label className="label">
                      <ArrowLeftRight size={12} style={{ display: "inline", marginRight: 4 }} />
                      ¿De qué negocio salió el dinero? (Trazabilidad opcional)
                    </label>
                    <select
                      className="input"
                      value={form.fundingBusinessId}
                      onChange={e => set("fundingBusinessId", e.target.value)}
                    >
                      <option value="">(Mismo negocio / cuenta seleccionada)</option>
                      {businessesList.map(b => (
                        <option key={b.id} value={b.id}>Fondo de: {b.name}</option>
                      ))}
                    </select>
                    {form.businessId && form.fundingBusinessId && form.businessId !== form.fundingBusinessId && (
                      <p style={{ fontSize: "0.72rem", color: "var(--color-warning)", marginTop: 4 }}>
                        Se registrará trazabilidad entre negocios: <strong>{businessesList.find(b => b.id === form.businessId)?.name}</strong> quedará debiéndole este monto a <strong>{businessesList.find(b => b.id === form.fundingBusinessId)?.name}</strong>.
                      </p>
                    )}
                  </div>
                )}

                {/* Concept Pocket Selection */}
                <div className="form-group">
                  <label className="label">
                    <Tag size={12} style={{ display: "inline", marginRight: 4 }} />
                    Concepto / Bolsillo Contable (Opcional)
                  </label>
                  <select
                    className="input"
                    value={form.conceptType}
                    onChange={e => set("conceptType", e.target.value)}
                  >
                    <option value="">(Automático según categoría)</option>
                    <option value="income_sale">💵 Venta / Facturación a Cliente</option>
                    <option value="material">🧵 Insumos / Filamento / Papel / Materiales</option>
                    <option value="energy">⚡ Consumo Eléctrico / Energía</option>
                    <option value="wear_equipment">⚙️ Desgaste de Equipo / Mantenimiento</option>
                    <option value="labor">👷 Mano de Obra / Sueldo Operador</option>
                    <option value="profit_draw">🏦 Retiro de Ganancia a Cuenta Personal</option>
                    <option value="operational_expense">📦 Gasto Operativo General</option>
                  </select>
                </div>
              </>
            )}

            {/* Recurring Section */}
            <div style={{ background: "var(--surface-2)", padding: "0.875rem", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                  <Repeat size={15} color="var(--color-brand-400)" />
                  <span style={{ fontSize: "0.875rem", fontWeight: 600 }}>Transacción Recurrente</span>
                </div>
                <input
                  type="checkbox"
                  id="rec_check"
                  checked={form.isRecurring}
                  onChange={e => set("isRecurring", e.target.checked)}
                  style={{ width: 16, height: 16, cursor: "pointer", accentColor: "var(--color-brand-500)" }}
                />
              </div>
              {form.isRecurring && (
                <div style={{ marginTop: "0.75rem", display: "grid", gridTemplateColumns: "1fr", gap: "0.5rem" }}>
                  <label className="label">Frecuencia de repetición</label>
                  <select className="input" value={form.recurringFrequency} onChange={e => set("recurringFrequency", e.target.value)}>
                    <option value="Semanal">Semanal</option>
                    <option value="Quincenal">Quincenal</option>
                    <option value="Mensual">Mensual</option>
                    <option value="Anual">Anual</option>
                  </select>
                </div>
              )}
            </div>

            {/* Attachment Section */}
            <div className="form-group">
              <label className="label"><Paperclip size={12} style={{ display: "inline", marginRight: 4 }} />Comprobante / Recibo</label>
              <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
                <label className="btn btn-secondary btn-sm" style={{ cursor: "pointer" }}>
                  <Paperclip size={13} /> {fileName ? "Cambiar Archivo" : "Subir Recibo (JPG/PNG/PDF)"}
                  <input type="file" accept="image/*,.pdf" onChange={handleFileUpload} style={{ display: "none" }} />
                </label>
                {fileName && <span style={{ fontSize: "0.75rem", color: "var(--color-brand-300)" }}>{fileName}</span>}
              </div>
              {form.attachmentUrl && form.attachmentUrl.startsWith("data:image") && (
                <div style={{ marginTop: "0.5rem" }}>
                  <img src={form.attachmentUrl} alt="Comprobante" style={{ maxHeight: 100, borderRadius: 6, border: "1px solid var(--border-default)" }} />
                </div>
              )}
            </div>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancelar</button>
            <button type="submit" className="btn btn-primary">
              <Check size={15} /> {initialData ? "Actualizar" : "Guardar Transacción"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

const isRoleName = (name?: string | null) => {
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

interface TransactionsClientProps {
  initialTransactions?: any[];
  initialAccounts?: any[];
  initialCategories?: any[];
  initialMembers?: any[];
  initialBusinesses?: any[];
  initialCurrency?: string;
}

export function TransactionsClient({
  initialTransactions,
  initialAccounts,
  initialCategories,
  initialMembers,
  initialBusinesses,
  initialCurrency,
}: TransactionsClientProps = {}) {
  const toast = useToast();
  const { user } = useUser();

  const getResolvedUserName = () => {
    if (!user) return null;
    return (
      user.fullName ||
      [user.firstName, user.lastName].filter(Boolean).join(" ").trim() ||
      user.username ||
      user.primaryEmailAddress?.emailAddress?.split("@")[0] ||
      null
    );
  };

  const formatMemberName = (displayName?: string | null) => {
    if (!displayName) return "Hogar";
    if (isRoleName(displayName)) {
      const resolved = getResolvedUserName();
      if (resolved) return resolved;
    }
    return displayName;
  };

  const [householdCurrency, setHouseholdCurrency] = useState(initialCurrency || "DOP");
  const [transactionsList, setTransactionsList] = useState<TransactionItem[]>(() => {
    if (initialTransactions && initialTransactions.length > 0) {
      return initialTransactions.map((t: any) => {
        let bizObj = t.business ? { id: t.business.id, name: t.business.name } : null;
        if (!bizObj && t.category && initialBusinesses) {
          const matchBiz = initialBusinesses.find(
            (b: any) => b.name.toLowerCase().trim() === t.category.name.toLowerCase().trim()
          );
          if (matchBiz) {
            bizObj = { id: matchBiz.id, name: matchBiz.name };
          }
        }
        const txAcc = initialAccounts?.find((a: any) => a.id === t.accountId) || t.account;
        const resolvedCurr = t.currency || txAcc?.currency || initialCurrency || "DOP";
        return {
          id: t.id,
          description: t.description,
          type: t.type as any,
          amount: String(t.amount),
          currency: resolvedCurr,
          date: new Date(t.date),
          dueDate: t.dueDate ? new Date(t.dueDate) : null,
          counterparty: t.counterparty || null,
          status: t.status as any,
          category: t.category ? { id: t.category.id, name: t.category.name, color: t.category.color } : null,
          account: t.account ? { id: t.account.id, name: t.account.name } : { name: "Cuenta" },
          toAccount: (t.toAccount ? { id: t.toAccount.id, name: t.toAccount.name } : null) || (t.toAccountId && initialAccounts?.find((a: any) => a.id === t.toAccountId) ? { id: t.toAccountId, name: initialAccounts.find((a: any) => a.id === t.toAccountId)?.name } : null),
          member: t.member ? { id: t.member.id, displayName: formatMemberName(t.member.displayName) } : null,
          business: bizObj,
          fundingBusiness: t.fundingBusiness ? { id: t.fundingBusiness.id, name: t.fundingBusiness.name } : null,
          conceptType: t.conceptType || null,
          costBreakdown: t.costBreakdown || null,
          quoteId: t.quoteId || null,
          isRecurring: t.isRecurring,
          notes: t.notes,
        };
      });
    }
    return INITIAL_TRANSACTIONS;
  });
  const [accountsList, setAccountsList] = useState<AccountOption[]>(() => {
    return initialAccounts
      ? initialAccounts.map((a: any) => ({
          id: a.id,
          name: a.name,
          type: a.type,
          balance: a.balance,
          creditLimit: a.creditLimit,
          currency: a.currency,
          businessId: a.businessId,
        }))
      : [];
  });
  const [categoriesList, setCategoriesList] = useState<Array<{ id: string; name: string; color: string; type?: "income" | "expense" }>>(() => {
    return initialCategories ? initialCategories.map((c: any) => ({ id: c.id, name: c.name, color: c.color, type: c.type })) : [];
  });
  const [membersList, setMembersList] = useState<Array<{ id: string; displayName: string; clerkUserId?: string; isCurrentUser?: boolean }>>(() => {
    return initialMembers ? initialMembers.map((m: any) => ({ id: m.id, displayName: m.displayName || "Integrante", clerkUserId: m.clerkUserId })) : [];
  });
  const [businessesList, setBusinessesList] = useState<Array<{ id: string; name: string; type?: string }>>(() => {
    return initialBusinesses ? initialBusinesses.map((b: any) => ({ id: b.id, name: b.name, type: b.type })) : [];
  });
  const [showModal, setShowModal] = useState(false);
  const [editingItem, setEditingItem] = useState<TransactionItem | null>(null);
  const [confirmingItem, setConfirmingItem] = useState<TransactionItem | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filterType, setFilterType] = useState("all");
  const [filterAccount, setFilterAccount] = useState("all");
  const [filterCategory, setFilterCategory] = useState("all");
  const [filterBusiness, setFilterBusiness] = useState("all");
  const [filterMember, setFilterMember] = useState("all");
  const [filterConcept, setFilterConcept] = useState("all");
  const [filterStatus, setFilterStatus] = useState("all");
  const now = new Date();
  const currentMonth = now.getMonth();
  const currentYear = now.getFullYear();

  const [dateFilterMode, setDateFilterMode] = useState<"month" | "all" | "today">("month");
  const [selectedMonth, setSelectedMonth] = useState<number>(currentMonth);
  const [selectedYear, setSelectedYear] = useState<number>(currentYear);
  const [page, setPage] = useState(1);
  const perPage = 8;

  const isCurrentMonth = selectedMonth === currentMonth && selectedYear === currentYear;

  const handlePrevMonth = () => {
    if (selectedMonth === 0) {
      setSelectedMonth(11);
      setSelectedYear(y => y - 1);
    } else {
      setSelectedMonth(m => m - 1);
    }
    setDateFilterMode("month");
    setPage(1);
  };

  const handleNextMonth = () => {
    if (selectedMonth === 11) {
      setSelectedMonth(0);
      setSelectedYear(y => y + 1);
    } else {
      setSelectedMonth(m => m + 1);
    }
    setDateFilterMode("month");
    setPage(1);
  };

  const handleGoCurrentMonth = () => {
    setSelectedMonth(currentMonth);
    setSelectedYear(currentYear);
    setDateFilterMode("month");
    setPage(1);
  };

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const bizParam = params.get("business");
      if (bizParam) {
        setFilterBusiness(bizParam);
      }
      const accParam = params.get("account");
      if (accParam) {
        setFilterAccount(accParam);
      }
      const statusParam = params.get("status");
      if (statusParam) {
        setFilterStatus(statusParam);
      }
      if (params.get("new") === "true") {
        setShowModal(true);
      }
      const monthParam = params.get("month");
      if (monthParam !== null) {
        setSelectedMonth(parseInt(monthParam, 10));
        setDateFilterMode("month");
      }
      const yearParam = params.get("year");
      if (yearParam !== null) {
        setSelectedYear(parseInt(yearParam, 10));
        setDateFilterMode("month");
      }
    }
  }, []);

  useEffect(() => {
    let active = true;

    // If pre-fetched server props were passed, skip client fetch waterfall
    if (initialTransactions !== undefined) {
      return () => { active = false; };
    }

    fetch("/api/households")
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!active) return;
        if (d?.households && d.households.length > 0) {
          const activeH = d.households.find((h: any) => h.id === d.activeHouseholdId) || d.households[0];
          if (activeH?.defaultCurrency) {
            setHouseholdCurrency(activeH.defaultCurrency);
          }
        }
      })
      .catch(() => {});

    Promise.all([
      getTransactions({ perPage: 0 }),
      getAccounts(),
      getCategories(),
      getMembers(),
      getBusinessList(),
    ]).then(([txs, accs, cats, mems, bizs]) => {
      if (!active) return;
      if (accs) {
        setAccountsList(accs.map((a: any) => ({
          id: a.id,
          name: a.name,
          type: a.type,
          balance: a.balance,
          creditLimit: a.creditLimit,
          currency: a.currency,
          businessId: a.businessId,
        })));
      }
      if (cats) {
        setCategoriesList(cats.map((c: any) => ({ id: c.id, name: c.name, color: c.color, type: c.type })));
      }
      if (bizs) {
        setBusinessesList(bizs.map((b: any) => ({ id: b.id, name: b.name, type: b.type })));
      }
      if (mems) {
        const resolved = getResolvedUserName();
        setMembersList(
          mems.map((m: any) => {
            const isCurrent = Boolean(m.isCurrentUser || (user && m.clerkUserId === user.id));
            const name = isRoleName(m.displayName) && isCurrent && resolved
              ? resolved
              : (m.displayName || "Integrante");
            return {
              id: m.id,
              displayName: name,
              clerkUserId: m.clerkUserId,
              isCurrentUser: isCurrent,
            };
          })
        );
      }
      if (txs) {
        setTransactionsList(
          txs.map((t: any) => {
            let bizObj = t.business ? { id: t.business.id, name: t.business.name } : null;
            if (!bizObj && t.category && bizs) {
              const matchBiz = bizs.find(
                (b: any) => b.name.toLowerCase().trim() === t.category.name.toLowerCase().trim()
              );
              if (matchBiz) {
                bizObj = { id: matchBiz.id, name: matchBiz.name };
              }
            }
            const txAcc = accs?.find((a: any) => a.id === t.accountId) || t.account;
            const resolvedCurr = t.currency || txAcc?.currency || householdCurrency || "DOP";
            return {
              id: t.id,
              description: t.description,
              type: t.type as any,
              amount: String(t.amount),
              currency: resolvedCurr,
              date: new Date(t.date),
              dueDate: t.dueDate ? new Date(t.dueDate) : null,
              counterparty: t.counterparty || null,
              status: t.status as any,
              category: t.category ? { id: t.category.id, name: t.category.name, color: t.category.color } : null,
              account: t.account ? { id: t.account.id, name: t.account.name } : { name: "Cuenta" },
              toAccount: (t.toAccount ? { id: t.toAccount.id, name: t.toAccount.name } : null) || (t.toAccountId && accs?.find((a: any) => a.id === t.toAccountId) ? { id: t.toAccountId, name: accs.find((a: any) => a.id === t.toAccountId)?.name } : null),
              member: t.member ? { id: t.member.id, displayName: formatMemberName(t.member.displayName) } : null,
              business: bizObj,
              fundingBusiness: t.fundingBusiness ? { id: t.fundingBusiness.id, name: t.fundingBusiness.name } : null,
              conceptType: t.conceptType || null,
              costBreakdown: t.costBreakdown || null,
              quoteId: t.quoteId || null,
              isRecurring: t.isRecurring,
              notes: t.notes,
            };
          })
        );
      }
    }).catch(err => console.error("Error loading transactions:", err));
    return () => {
      active = false;
    };
  }, [user]);

  useEffect(() => {
    const resolved = getResolvedUserName();
    if (!resolved && !user) return;
    setMembersList(prev =>
      prev.map(m => {
        const isCurrent = Boolean(m.isCurrentUser || (user && m.clerkUserId === user.id));
        return {
          ...m,
          isCurrentUser: isCurrent,
          displayName: isCurrent && isRoleName(m.displayName) && resolved ? resolved : m.displayName,
        };
      })
    );
  }, [user]);

  const currentMember =
    membersList.find(m => m.isCurrentUser) ||
    (user && membersList.find(m => m.clerkUserId === user.id)) ||
    (user && membersList.find(m => m.displayName.toLowerCase() === (user.fullName || "").toLowerCase()));
  const currentMemberId = currentMember?.id;

  // Filter logic
  const filtered = useMemo(() => {
    return transactionsList.filter(tx => {
      const matchSearch = !search ||
        tx.description.toLowerCase().includes(search.toLowerCase()) ||
        (tx.category?.name && tx.category.name.toLowerCase().includes(search.toLowerCase())) ||
        (tx.business?.name && tx.business.name.toLowerCase().includes(search.toLowerCase())) ||
        tx.account.name.toLowerCase().includes(search.toLowerCase());

      const matchType = filterType === "all" || tx.type === filterType;
      const matchAccount =
        filterAccount === "all" ||
        tx.account.id === filterAccount ||
        tx.toAccount?.id === filterAccount ||
        tx.account.name === filterAccount ||
        tx.toAccount?.name === filterAccount;
      const matchCategory = filterCategory === "all" || (tx.category && tx.category.name === filterCategory);
      const matchBusiness =
        filterBusiness === "all" ||
        (filterBusiness === "none" && !tx.business) ||
        (tx.business && (tx.business.id === filterBusiness || (businessesList.find(b => b.id === filterBusiness)?.name.toLowerCase().trim() === tx.category?.name?.toLowerCase().trim())));
      const matchStatus = filterStatus === "all" || tx.status === filterStatus;
      const matchMember = filterMember === "all" || tx.member?.id === filterMember;
      const matchConcept = filterConcept === "all" || tx.conceptType === filterConcept;

      let matchDate = true;
      if (filterStatus === "pending" || tx.status === "pending") {
        // "lo de la deuda a menos que se registre como cobrado debe de mantenerse pendiente":
        // Las deudas y cobros pendientes se mantienen pendientes sin importar su fecha original hasta ser cobradas
        matchDate = true;
      } else if (dateFilterMode === "today") {
        const todayStr = format(new Date(), "yyyy-MM-dd");
        matchDate = format(tx.date, "yyyy-MM-dd") === todayStr;
      } else if (dateFilterMode === "month") {
        matchDate = tx.date.getMonth() === selectedMonth && tx.date.getFullYear() === selectedYear;
      }
      // Si dateFilterMode === "all", matchDate es true

      return matchSearch && matchType && matchAccount && matchCategory && matchBusiness && matchStatus && matchMember && matchConcept && matchDate;
    });
  }, [transactionsList, search, filterType, filterAccount, filterCategory, filterBusiness, filterMember, filterConcept, businessesList, filterStatus, dateFilterMode, selectedMonth, selectedYear]);

  const paginated = filtered.slice((page - 1) * perPage, page * perPage);
  const totalPages = Math.ceil(filtered.length / perPage) || 1;

  const pendingStats = useMemo(() => {
    const list = transactionsList.filter(t => t.type === "income" && t.status === "pending");
    return {
      count: list.length,
      total: list.reduce((s, t) => s + parseFloat(t.amount || "0"), 0),
    };
  }, [transactionsList]);

  const payableStats = useMemo(() => {
    const list = transactionsList.filter(t => t.type === "expense" && t.status === "pending");
    return {
      count: list.length,
      total: list.reduce((s, t) => s + parseFloat(t.amount || "0"), 0),
    };
  }, [transactionsList]);

  const selectedAccountSummary = useMemo(() => {
    if (filterAccount === "all") return null;
    const acc = accountsList.find(a => a.id === filterAccount || a.name === filterAccount);
    if (!acc) return null;
    let computedCents = 0;
    let totalCount = 0;
    for (const t of transactionsList) {
      if (t.status === "pending") continue;
      if (t.conceptType === "intercompany" && (t.type !== "transfer" || !t.toAccount?.id)) continue;
      const amtCents = Math.abs(toCents(t.amount));
      let delta = 0;
      if (t.account?.id === acc.id) {
        if (t.type === "income") delta += amtCents;
        else if (t.type === "expense" || t.type === "transfer") delta -= amtCents;
      }
      if (t.type === "transfer" && t.toAccount?.id === acc.id) {
        delta += amtCents;
      }
      if (delta !== 0) {
        computedCents += delta;
        totalCount += 1;
      }
    }
    const storedCents = toCents(acc.balance ?? 0);
    const diffCents = storedCents - computedCents;
    return {
      account: acc,
      stored: storedCents / 100,
      computed: computedCents / 100,
      diff: diffCents / 100,
      isReconciled: diffCents === 0,
      totalCount,
    };
  }, [filterAccount, accountsList, transactionsList]);

  const totals = useMemo(() => {
    const accMap = new Map(accountsList.map(a => [a.id, { id: a.id, name: a.name, type: a.type || "checking", balance: a.balance ?? 0, creditLimit: a.creditLimit ?? 0 }]));
    const primaryCurr = (householdCurrency || "DOP").toUpperCase();
    let incomeCents = 0;
    let expenseCents = 0;
    let assetExpenseCents = 0;
    let creditExpenseCents = 0;
    let pendingCents = 0;
    let debtPayCents = 0;
    let loanPayCents = 0;
    let cardPayCents = 0;
    let cashInCents = 0;
    let cashOutCents = 0;
    let otherCurrencyCount = 0;

    for (const t of filtered) {
      if (t.status === "pending") {
        if (t.type === "income") pendingCents += toCents(t.amount);
        continue;
      }
      if ((t.currency || primaryCurr).toUpperCase() !== primaryCurr) {
        otherCurrencyCount += 1;
        continue;
      }
      const cls = classifyTransaction(
        {
          type: t.type,
          amount: t.amount,
          status: t.status,
          accountId: t.account?.id || "",
          toAccountId: t.toAccount?.id || null,
          conceptType: t.conceptType,
          costBreakdown: t.costBreakdown,
        },
        accMap
      );
      incomeCents += cls.pnlIncomeCents;
      expenseCents += cls.pnlExpenseCents;
      cashInCents += cls.cashInCents;
      cashOutCents += cls.cashOutCents;

      if (cls.nature === "expense") {
        const fromAcc = accMap.get(t.account?.id || "");
        if (isCreditAccountType(fromAcc?.type)) {
          creditExpenseCents += cls.pnlExpenseCents;
        } else {
          assetExpenseCents += cls.pnlExpenseCents;
        }
      } else if (cls.nature === "debt_payment") {
        debtPayCents += cls.principalPaidCents;
        if ((t.conceptType || "") === "loan_payment") {
          loanPayCents += cls.principalPaidCents;
        } else {
          cardPayCents += cls.principalPaidCents;
        }
      }
    }
    return {
      income: incomeCents / 100,
      expense: expenseCents / 100,
      assetExpense: assetExpenseCents / 100,
      creditExpense: creditExpenseCents / 100,
      pending: pendingCents / 100,
      debtPayments: debtPayCents / 100,
      loanPayments: loanPayCents / 100,
      cardPayments: cardPayCents / 100,
      cashIn: cashInCents / 100,
      cashOut: cashOutCents / 100,
      netCashFlow: (cashInCents - cashOutCents) / 100,
      pnlNet: (incomeCents - expenseCents) / 100,
      otherCurrencyCount,
    };
  }, [filtered, accountsList, householdCurrency]);

  const refreshAccountsAndTxs = async () => {
    try {
      const [accs, txs] = await Promise.all([getAccounts(), getTransactions({ perPage: 0 })]);
      if (accs) {
        setAccountsList(accs.map((a: any) => ({
          id: a.id,
          name: a.name,
          type: a.type,
          balance: a.balance,
          creditLimit: a.creditLimit,
          currency: a.currency,
          businessId: a.businessId,
        })));
      }
      if (txs) {
        setTransactionsList(
          txs.map((t: any) => ({
            id: t.id,
            description: t.description,
            type: t.type as any,
            amount: String(t.amount),
            currency: t.currency || householdCurrency || "DOP",
            date: new Date(t.date),
            dueDate: t.dueDate ? new Date(t.dueDate) : null,
            counterparty: t.counterparty || null,
            status: t.status as any,
            category: t.category ? { id: t.category.id, name: t.category.name, color: t.category.color } : null,
            account: t.account ? { id: t.account.id, name: t.account.name } : { name: "Cuenta" },
            toAccount: t.toAccount ? { id: t.toAccount.id, name: t.toAccount.name } : null,
            member: t.member ? { id: t.member.id, displayName: formatMemberName(t.member.displayName) } : null,
            business: t.business ? { id: t.business.id, name: t.business.name } : null,
            fundingBusiness: t.fundingBusiness ? { id: t.fundingBusiness.id, name: t.fundingBusiness.name } : null,
            conceptType: t.conceptType || null,
            costBreakdown: t.costBreakdown || null,
            quoteId: t.quoteId || null,
            isRecurring: t.isRecurring,
          }))
        );
      }
    } catch {}
  };

  const fmt = (n: number | string, currency?: string) => {
    return formatMoney(n, currency || householdCurrency || "DOP");
  };

  const handleConfirmCollection = async (txId: string, accountId: string, depositDate: string, partialAmount?: number) => {
    try {
      const res = await confirmPendingTransaction(txId, { accountId, depositDate, amount: partialAmount });
      if (!res || !res.success) {
        toast.error(res?.error || "Error al confirmar la operación");
        return;
      }
      if ("warnings" in res && (res as any).warnings?.length) {
        for (const w of (res as any).warnings) toast.info(w.message);
      }
      toast.success(
        partialAmount
          ? `Abono parcial de ${formatMoney(partialAmount, householdCurrency)} aplicado. Saldo actualizado.`
          : "¡Operación confirmada! El saldo de la cuenta fue actualizado."
      );
      await refreshAccountsAndTxs();
    } catch (err: any) {
      toast.error(err?.message || "Error al confirmar la operación");
    }
  };

  const handleSaveTransaction = async (saved: Partial<TransactionItem>) => {
    try {
      const resolvedBiz = saved.business || null;
      const txCurrency = saved.currency || accountsList.find(a => a.id === saved.account?.id)?.currency || householdCurrency || "DOP";

      if (saved.id) {
        const res = await updateTransaction(saved.id, {
          description: saved.description,
          amount: saved.amount !== undefined ? parseFloat(saved.amount) : undefined,
          type: saved.type,
          status: saved.status,
          categoryId: saved.category?.id || undefined,
          accountId: saved.account?.id || undefined,
          toAccountId: saved.toAccount?.id || undefined,
          memberId: saved.member?.id || undefined,
          businessId: resolvedBiz?.id || undefined,
          fundingBusinessId: saved.fundingBusiness?.id || null,
          dueDate: saved.dueDate ? saved.dueDate.toISOString() : null,
          counterparty: saved.counterparty ?? null,
          conceptType: saved.conceptType || undefined,
          date: saved.date ? saved.date.toISOString() : undefined,
        });
        if (res && !res.success) {
          toast.error(res.error || "Error al actualizar la transacción");
          return;
        }
        if ("warnings" in res && (res as any).warnings?.length) {
          for (const w of (res as any).warnings) toast.info(w.message);
        }
        toast.success("Transacción actualizada exitosamente");
      } else {
        const res = await createTransaction({
          description: saved.description!,
          amount: parseFloat(saved.amount || "0"),
          type: saved.type!,
          currency: txCurrency,
          accountId: saved.account?.id || "",
          toAccountId: saved.toAccount?.id || undefined,
          categoryId: saved.category?.id || undefined,
          memberId: saved.member?.id || undefined,
          businessId: resolvedBiz?.id || undefined,
          fundingBusinessId: saved.fundingBusiness?.id || null,
          dueDate: saved.dueDate ? saved.dueDate.toISOString() : null,
          counterparty: saved.counterparty ?? null,
          conceptType: saved.conceptType || undefined,
          date: saved.date ? saved.date.toISOString() : new Date().toISOString(),
          status: saved.status || "cleared",
          isRecurring: Boolean(saved.isRecurring),
        });
        if (!res || !res.success || !res.transaction) {
          toast.error(res?.error || "Error al registrar la transacción");
          return;
        }
        if ("warnings" in res && (res as any).warnings?.length) {
          for (const w of (res as any).warnings) toast.info(w.message);
        }
        toast.success(
          saved.status === "pending"
            ? saved.type === "expense"
              ? "Registrado como pendiente por pagar"
              : "Registrado como pendiente por cobrar"
            : "Transacción registrada exitosamente"
        );
      }
      await refreshAccountsAndTxs();
    } catch (err: any) {
      toast.error(err?.message || "Error al registrar la transacción");
    }
    setEditingItem(null);
  };

  const handleDelete = async (id: string) => {
    if (window.confirm("¿Seguro que deseas eliminar esta transacción? Se revertirán los saldos afectados.")) {
      try {
        const res = await deleteTransaction(id);
        if (res && !res.success) {
          toast.error(res.error || "Error al eliminar");
          return;
        }
        toast.info("Transacción eliminada y saldos revertidos");
        await refreshAccountsAndTxs();
      } catch (err: any) {
        toast.error(err?.message || "Error al eliminar");
      }
    }
  };

  const exportToExcel = async () => {
    try {
      const XLSX = await import("xlsx");
      const dataToExport = filtered.map(t => ({
        Fecha: format(t.date, "yyyy-MM-dd"),
        Tipo: t.type === "income" ? "Ingreso" : t.type === "expense" ? "Egreso" : "Transferencia",
        Descripción: t.description,
        "Empresa / Negocio": t.business?.name || "Hogar / Personal",
        Categoría: t.category?.name || "N/A",
        Cuenta: t.account.name,
        "Cuenta Destino": t.toAccount?.name || "N/A",
        Integrante: formatMemberName(t.member?.displayName),
        Monto: parseFloat(t.amount),
        Moneda: t.currency,
        Estado: t.status === "pending" ? "Pendiente por Cobrar" : t.status === "cleared" ? "Conciliado" : "Reconciliado",
        Recurrente: t.isRecurring ? `Sí (${t.recurringFrequency})` : "No",
      }));

      const worksheet = XLSX.utils.json_to_sheet(dataToExport);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, "Transacciones");
      XLSX.writeFile(workbook, `Transacciones_ACHouse_${format(new Date(), "yyyyMMdd_HHmm")}.xlsx`);
      toast.success("Archivo Excel exportado con éxito");
    } catch (err: any) {
      toast.error("Error al exportar a Excel: " + (err?.message || ""));
    }
  };

  return (
    <>
      {showModal && (
        <TransactionModal
          onClose={() => { setShowModal(false); setEditingItem(null); }}
          onSave={handleSaveTransaction}
          initialData={editingItem}
          categoriesList={categoriesList}
          accountsList={accountsList}
          membersList={membersList}
          businessesList={businessesList}
          currentMemberId={currentMemberId}
          defaultBusinessId={filterBusiness !== "all" && filterBusiness !== "none" ? filterBusiness : undefined}
          householdCurrency={householdCurrency}
        />
      )}

      {/* Confirm Collection Modal */}
      {confirmingItem && (
        <ConfirmCollectionModal
          transaction={confirmingItem}
          accountsList={accountsList}
          onClose={() => setConfirmingItem(null)}
          onConfirm={handleConfirmCollection}
        />
      )}

      {/* Attachment Lightbox Modal */}
      {previewAttachment && (
        <div
          className="overlay"
          style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
          onMouseDown={e => { if (e.target === e.currentTarget) (e.currentTarget as any)._safeClose = true; }}
          onClick={e => { if (e.target === e.currentTarget && (e.currentTarget as any)._safeClose) setPreviewAttachment(null); }}
        >
          <div className="card" style={{ maxWidth: 600, padding: "1.5rem", position: "relative" }}>
            <button
              className="btn btn-ghost btn-icon"
              style={{ position: "absolute", top: 12, right: 12 }}
              onClick={() => setPreviewAttachment(null)}
            >
              <X size={18} />
            </button>
            <h3 style={{ fontSize: "1rem", fontWeight: 700, marginBottom: "1rem" }}>Comprobante Adjunto</h3>
            <img
              src={previewAttachment}
              alt="Comprobante"
              style={{ width: "100%", maxHeight: "70vh", objectFit: "contain", borderRadius: 8 }}
            />
          </div>
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
        {/* Header */}
        <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", flexWrap: "wrap", gap: "1rem" }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "0.625rem", flexWrap: "wrap" }}>
              <h1 className="page-title" style={{ margin: 0 }}>Transacciones</h1>

              {dateFilterMode === "month" && (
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
                  <button
                    onClick={handlePrevMonth}
                    className="btn btn-ghost btn-icon btn-sm"
                    title={`Mes anterior (${MONTH_FULL[(selectedMonth + 11) % 12]})`}
                    style={{ width: 28, height: 28 }}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <span style={{ fontSize: "0.875rem", fontWeight: 700, padding: "0 0.25rem", color: "var(--text-primary)" }}>
                    {MONTH_FULL[selectedMonth]} {selectedYear}
                  </span>
                  <button
                    onClick={handleNextMonth}
                    className="btn btn-ghost btn-icon btn-sm"
                    title={`Mes siguiente (${MONTH_FULL[(selectedMonth + 1) % 12]})`}
                    style={{ width: 28, height: 28 }}
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
              )}

              {dateFilterMode === "month" && isCurrentMonth && (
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
              )}

              {dateFilterMode === "month" && !isCurrentMonth && (
                <button
                  onClick={handleGoCurrentMonth}
                  className="btn btn-ghost btn-sm"
                  style={{ fontSize: "0.75rem", color: "var(--accent)", textDecoration: "underline", padding: "0.2rem 0.5rem" }}
                >
                  Volver al mes en curso
                </button>
              )}
            </div>

            <p className="page-subtitle" style={{ marginTop: "0.25rem" }}>
              {dateFilterMode === "month"
                ? `${MONTH_FULL[selectedMonth]} ${selectedYear} · ${filtered.length} transacción${filtered.length === 1 ? "" : "es"} (${transactionsList.length} en historial total)`
                : dateFilterMode === "today"
                ? `Hoy · ${filtered.length} transacción${filtered.length === 1 ? "" : "es"}`
                : `Todo el historial · ${filtered.length} transacciones registradas`}
            </p>
          </div>
          <div style={{ display: "flex", gap: "0.625rem" }}>
            <button className="btn btn-secondary btn-sm" onClick={exportToExcel} title="Exportar a Excel">
              <FileSpreadsheet size={15} color="#22c55e" /> Exportar Excel
            </button>
            <button
              className="btn btn-primary"
              onClick={() => { setEditingItem(null); setShowModal(true); }}
            >
              <Plus size={16} /> Nueva Transacción
            </button>
          </div>
        </div>

        {/* Summary Cards */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: "1rem" }}>
          {[
            {
              label: dateFilterMode === "month" ? (isCurrentMonth ? "Ingresos del Mes" : `Ingresos (${MONTH_SHORT[selectedMonth]})`) : "Ingresos (P&L)",
              value: fmt(totals.income, householdCurrency),
              color: "var(--color-income)",
              bg: "var(--color-income-dim)",
              icon: ArrowUpCircle,
              sub: dateFilterMode === "month" ? (isCurrentMonth ? "Mes en curso" : `${MONTH_FULL[selectedMonth]} ${selectedYear}`) : "Efectivo y depositado",
            },
            {
              label: dateFilterMode === "month" ? (isCurrentMonth ? "Gastos del Mes (P&L)" : `Gastos (${MONTH_SHORT[selectedMonth]})`) : "Gastos (P&L)",
              value: fmt(totals.expense, householdCurrency),
              color: "var(--color-expense)",
              bg: "var(--color-expense-dim)",
              icon: ArrowDownCircle,
              sub: totals.creditExpense > 0
                ? `Efectivo/Banco: ${fmt(totals.assetExpense, householdCurrency)} · Tarjeta: ${fmt(totals.creditExpense, householdCurrency)}`
                : "Consumos reales (sin duplicar pagos TC)",
            },
            {
              label: dateFilterMode === "month" ? "Pagos de Deuda" : "Pagos de Deuda (Total)",
              value: fmt(totals.debtPayments, householdCurrency),
              color: "var(--color-warning)",
              bg: "var(--color-warning-dim)",
              icon: Banknote,
              sub: `Préstamos: ${fmt(totals.loanPayments, householdCurrency)} · Tarjetas: ${fmt(totals.cardPayments, householdCurrency)}`,
            },
            {
              label: dateFilterMode === "month" ? "Flujo Neto de Caja" : "Flujo Neto de Caja",
              value: (totals.netCashFlow >= 0 ? "+" : "-") + fmt(Math.abs(totals.netCashFlow), householdCurrency),
              color: totals.netCashFlow >= 0 ? "var(--color-income)" : "var(--color-expense)",
              bg: totals.netCashFlow >= 0 ? "var(--color-income-dim)" : "var(--color-expense-dim)",
              icon: ArrowLeftRight,
              sub: `Salidas de caja: ${fmt(totals.cashOut, householdCurrency)} (Gastos + Deuda)`,
            },
            {
              label: "Por Cobrar",
              value: fmt(pendingStats.total, householdCurrency),
              color: "var(--color-warning)",
              bg: "var(--color-warning-dim)",
              icon: Clock,
              sub: `${pendingStats.count} cobro${pendingStats.count === 1 ? "" : "s"} pendiente${pendingStats.count === 1 ? "" : "s"}`,
              badgeAction: () => { setFilterStatus(filterStatus === "pending" && filterType === "income" ? "all" : "pending"); setFilterType(filterStatus === "pending" && filterType === "income" ? "all" : "income"); setPage(1); },
              badgeActive: filterStatus === "pending" && filterType === "income",
            },
            {
              label: "Por Pagar",
              value: fmt(payableStats.total, householdCurrency),
              color: "var(--color-expense)",
              bg: "var(--color-expense-dim)",
              icon: AlertCircle,
              sub: `${payableStats.count} obligación${payableStats.count === 1 ? "" : "es"} pendiente${payableStats.count === 1 ? "" : "s"}`,
              badgeAction: () => { setFilterStatus(filterStatus === "pending" && filterType === "expense" ? "all" : "pending"); setFilterType(filterStatus === "pending" && filterType === "expense" ? "all" : "expense"); setPage(1); },
              badgeActive: filterStatus === "pending" && filterType === "expense",
            },
          ].map(card => (
            <div
              key={card.label}
              className="card"
              style={{
                background: card.bg,
                border: card.badgeActive ? `2px solid ${card.color}` : `1px solid var(--border-subtle)`,
                padding: "1.25rem",
                cursor: card.badgeAction ? "pointer" : "default",
                transition: "all 0.2s ease",
              }}
              onClick={card.badgeAction}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "0.5rem" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                  <card.icon size={16} color={card.color} />
                  <span style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", fontWeight: 600 }}>{card.label}</span>
                </div>
                {card.badgeAction && (
                  <span style={{
                    fontSize: "0.6875rem",
                    padding: "0.15rem 0.45rem",
                    borderRadius: 999,
                    background: card.badgeActive ? card.color : "transparent",
                    color: card.badgeActive ? "#fff" : card.color,
                    border: `1px solid ${card.color}`,
                    fontWeight: 700
                  }}>
                    {card.badgeActive ? "Filtrado" : "Filtrar"}
                  </span>
                )}
              </div>
              <p style={{ fontSize: "1.375rem", fontWeight: 800, color: card.color, margin: 0 }}>{card.value}</p>
              <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginTop: "0.35rem", margin: 0 }}>{card.sub}</p>
            </div>
          ))}
        </div>

        {/* Filters Bar */}
        <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", alignItems: "center" }}>
          <div style={{ position: "relative", flex: 1, minWidth: 220 }}>
            <Search size={15} style={{ position: "absolute", left: "0.875rem", top: "50%", transform: "translateY(-50%)", color: "var(--text-muted)" }} />
            <input
              className="input"
              placeholder="Buscar por descripción, cliente, categoría, empresa..."
              style={{ paddingLeft: "2.5rem" }}
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(1); }}
            />
          </div>

          {/* Status Quick Pills: Por Cobrar / Por Pagar */}
          <button
            onClick={() => {
              const active = filterStatus === "pending" && filterType === "income";
              setFilterStatus(active ? "all" : "pending");
              setFilterType(active ? "all" : "income");
              setPage(1);
            }}
            className={`btn btn-sm ${filterStatus === "pending" && filterType === "income" ? "btn-primary" : "btn-secondary"}`}
            style={{
              borderColor: filterStatus === "pending" && filterType === "income" ? "var(--color-warning)" : "var(--border-default)",
              background: filterStatus === "pending" && filterType === "income" ? "var(--color-warning)" : undefined,
              color: filterStatus === "pending" && filterType === "income" ? "#fff" : "var(--color-warning)",
              fontWeight: 700,
            }}
          >
            <Clock size={13} /> Por Cobrar {pendingStats.count > 0 ? `(${pendingStats.count})` : ""}
          </button>
          <button
            onClick={() => {
              const active = filterStatus === "pending" && filterType === "expense";
              setFilterStatus(active ? "all" : "pending");
              setFilterType(active ? "all" : "expense");
              setPage(1);
            }}
            className={`btn btn-sm ${filterStatus === "pending" && filterType === "expense" ? "btn-primary" : "btn-secondary"}`}
            style={{
              borderColor: filterStatus === "pending" && filterType === "expense" ? "var(--color-expense)" : "var(--border-default)",
              background: filterStatus === "pending" && filterType === "expense" ? "var(--color-expense)" : undefined,
              color: filterStatus === "pending" && filterType === "expense" ? "#fff" : "var(--color-expense)",
              fontWeight: 700,
            }}
          >
            <AlertCircle size={13} /> Por Pagar {payableStats.count > 0 ? `(${payableStats.count})` : ""}
          </button>

          {/* Type filters */}
          <div style={{ display: "flex", gap: "0.375rem" }}>
            {["all", "income", "expense", "transfer"].map(t => (
              <button
                key={t}
                onClick={() => { setFilterType(t); setPage(1); }}
                className={`btn btn-sm ${filterType === t ? "btn-primary" : "btn-secondary"}`}
              >
                {t === "all" ? "Todos los tipos" : TYPE_CONFIG[t as keyof typeof TYPE_CONFIG]?.label ?? t}
              </button>
            ))}
          </div>

          {/* Date Presets */}
          <div style={{ display: "flex", gap: "0.375rem" }}>
            <button
              onClick={() => { setDateFilterMode("month"); setSelectedMonth(currentMonth); setSelectedYear(currentYear); setPage(1); }}
              className={`btn btn-sm ${dateFilterMode === "month" && isCurrentMonth ? "btn-secondary" : "btn-ghost"}`}
              style={{ fontSize: "0.75rem", border: dateFilterMode === "month" && isCurrentMonth ? "1px solid var(--color-brand-400)" : "1px solid transparent" }}
            >
              Mes en curso
            </button>
            <button
              onClick={() => { setDateFilterMode("today"); setPage(1); }}
              className={`btn btn-sm ${dateFilterMode === "today" ? "btn-secondary" : "btn-ghost"}`}
              style={{ fontSize: "0.75rem", border: dateFilterMode === "today" ? "1px solid var(--color-brand-400)" : "1px solid transparent" }}
            >
              Hoy
            </button>
            <button
              onClick={() => { setDateFilterMode("all"); setPage(1); }}
              className={`btn btn-sm ${dateFilterMode === "all" ? "btn-secondary" : "btn-ghost"}`}
              style={{ fontSize: "0.75rem", border: dateFilterMode === "all" ? "1px solid var(--color-brand-400)" : "1px solid transparent" }}
            >
              Todo el tiempo
            </button>
          </div>

          {/* Account Filter */}
          {accountsList.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: "0.375rem" }}>
              <CreditCard size={14} style={{ color: "var(--text-muted)" }} />
              <select
                className="input"
                style={{ width: "auto", fontSize: "0.75rem", padding: "0.35rem 0.6rem" }}
                value={filterAccount}
                onChange={e => { setFilterAccount(e.target.value); setPage(1); }}
              >
                <option value="all">Todas las cuentas</option>
                {accountsList.map(a => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </div>
          )}

          {/* Business Filter */}
          {businessesList.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: "0.375rem" }}>
              <Building2 size={14} style={{ color: "var(--text-muted)" }} />
              <select
                className="input"
                style={{ width: "auto", fontSize: "0.75rem", padding: "0.35rem 0.6rem" }}
                value={filterBusiness}
                onChange={e => { setFilterBusiness(e.target.value); setPage(1); }}
              >
                <option value="all">Todas las empresas / hogar</option>
                <option value="none">Solo Hogar / Personal</option>
                {businessesList.map(b => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </div>
          )}

          {/* Status Filter Dropdown */}
          <select
            className="input"
            style={{ width: "auto", fontSize: "0.75rem", padding: "0.35rem 0.6rem" }}
            value={filterStatus}
            onChange={e => { setFilterStatus(e.target.value); setPage(1); }}
          >
            <option value="all">Todos los estados</option>
            <option value="cleared">✅ Conciliados / Recibidos</option>
            <option value="pending">⏳ Pendientes de Cobro / Entrada</option>
            <option value="reconciled">🔒 Reconciliados</option>
          </select>

          {/* Member Filter Dropdown */}
          {membersList.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: "0.375rem" }}>
              <User size={14} style={{ color: "var(--text-muted)" }} />
              <select
                className="input"
                style={{ width: "auto", fontSize: "0.75rem", padding: "0.35rem 0.6rem" }}
                value={filterMember}
                onChange={e => { setFilterMember(e.target.value); setPage(1); }}
              >
                <option value="all">Todos los integrantes</option>
                {membersList.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}{m.isCurrentUser || m.id === currentMemberId ? " (Tú)" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Concept Filter Dropdown */}
          <select
            className="input"
            style={{ width: "auto", fontSize: "0.75rem", padding: "0.35rem 0.6rem" }}
            value={filterConcept}
            onChange={e => { setFilterConcept(e.target.value); setPage(1); }}
          >
            <option value="all">Todos los conceptos / bolsillos</option>
            <option value="income_sale">💵 Venta / Facturación</option>
            <option value="material">🧵 Insumos / Materiales</option>
            <option value="energy">⚡ Energía / Electricidad</option>
            <option value="wear_equipment">⚙️ Desgaste / Mantenimiento</option>
            <option value="labor">👷 Mano de Obra</option>
            <option value="profit_draw">🏦 Retiro de Ganancias</option>
            <option value="operational_expense">📦 Gasto Operativo</option>
            <option value="card_payment">💳 Pago de Tarjeta</option>
            <option value="loan_payment">🏦 Pago de Préstamo</option>
            <option value="balance_adjustment">⚖️ Ajuste Contable</option>
            <option value="opening_balance">📌 Saldo de Apertura</option>
          </select>
        </div>

        {/* Non-primary currency alert */}
        {totals.otherCurrencyCount > 0 && (
          <div
            style={{
              background: "var(--color-warning-dim)",
              border: "1px solid rgba(245, 158, 11, 0.35)",
              borderRadius: "var(--radius-md)",
              padding: "0.6rem 0.9rem",
              fontSize: "0.78rem",
              color: "var(--color-warning)",
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            <AlertCircle size={15} />
            <span>
              Hay <strong>{totals.otherCurrencyCount}</strong> movimiento{totals.otherCurrencyCount === 1 ? "" : "s"} en otra moneda distinta de {householdCurrency} que no se suman en las tarjetas de {householdCurrency}.
            </span>
          </div>
        )}

        {/* Selected Account Reconciliation Strip */}
        {selectedAccountSummary && (
          <div
            className="card"
            style={{
              padding: "0.875rem 1.125rem",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "0.75rem",
              border: selectedAccountSummary.isReconciled
                ? "1px solid rgba(34, 197, 94, 0.35)"
                : "1px solid rgba(239, 68, 68, 0.45)",
              background: selectedAccountSummary.isReconciled
                ? "var(--color-income-dim)"
                : "var(--color-expense-dim)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "0.625rem", flexWrap: "wrap" }}>
              {selectedAccountSummary.isReconciled ? (
                <CheckCircle2 size={18} color="var(--color-income)" />
              ) : (
                <AlertCircle size={18} color="var(--color-expense)" />
              )}
              <div style={{ fontSize: "0.8125rem" }}>
                <strong>{selectedAccountSummary.account.name}</strong>:{" "}
                Balance guardado{" "}
                <strong style={{ color: selectedAccountSummary.stored < 0 ? "var(--color-expense)" : "var(--text-primary)" }}>
                  {selectedAccountSummary.stored < 0
                    ? `-${fmt(Math.abs(selectedAccountSummary.stored), selectedAccountSummary.account.currency)}`
                    : fmt(selectedAccountSummary.stored, selectedAccountSummary.account.currency)}
                </strong>{" "}
                · Calculado ({selectedAccountSummary.totalCount} mov. históricos):{" "}
                <strong>
                  {selectedAccountSummary.computed < 0
                    ? `-${fmt(Math.abs(selectedAccountSummary.computed), selectedAccountSummary.account.currency)}`
                    : fmt(selectedAccountSummary.computed, selectedAccountSummary.account.currency)}
                </strong>
                {!selectedAccountSummary.isReconciled && (
                  <span style={{ color: "var(--color-expense)", fontWeight: 700, marginLeft: 8 }}>
                    (Descuadre: {selectedAccountSummary.diff >= 0 ? "+" : "-"}{fmt(Math.abs(selectedAccountSummary.diff), selectedAccountSummary.account.currency)})
                  </span>
                )}
              </div>
            </div>
            <div style={{ display: "flex", gap: "0.5rem" }}>
              {dateFilterMode !== "all" && (
                <button
                  className="btn btn-sm btn-secondary"
                  style={{ fontSize: "0.73rem" }}
                  onClick={() => { setDateFilterMode("all"); setPage(1); }}
                >
                  Ver todo el historial
                </button>
              )}
              <button
                className="btn btn-sm btn-ghost"
                style={{ fontSize: "0.73rem" }}
                onClick={() => { setFilterAccount("all"); setPage(1); }}
              >
                <X size={13} /> Quitar filtro
              </button>
            </div>
          </div>
        )}

        {/* Table or Empty State */}
        {transactionsList.length === 0 ? (
          <div className="card empty-state">
            <div className="empty-state-icon">💸</div>
            <p className="empty-state-title">No hay transacciones registradas</p>
            <p className="empty-state-desc">Comienza registrando tus primeros ingresos, gastos o transferencias para ver el flujo en tiempo real.</p>
            <button className="btn btn-primary btn-sm" onClick={() => { setEditingItem(null); setShowModal(true); }}>
              <Plus size={14} /> Registrar Primera Transacción
            </button>
          </div>
        ) : (
          <div className="table-container">
            <table>
              <thead>
                <tr>
                  <th>Tipo</th>
                  <th>Descripción</th>
                  <th>Categoría</th>
                  <th>Cuenta</th>
                  <th>Integrante</th>
                  <th>Fecha</th>
                  <th>Estado</th>
                  <th style={{ textAlign: "right" }}>Monto</th>
                  <th style={{ textAlign: "center" }}>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {paginated.length === 0 ? (
                  <tr>
                    <td colSpan={9} style={{ textAlign: "center", padding: "3rem 1rem", color: "var(--text-secondary)" }}>
                      No se encontraron transacciones con los filtros aplicados.
                    </td>
                  </tr>
                ) : (
                paginated.map(tx => {
                  const typeCfg = TYPE_CONFIG[tx.type];
                  const isPending = tx.status === "pending";
                  const statusCfg = STATUS_CONFIG[tx.status] ?? STATUS_CONFIG.cleared;
                  return (
                    <tr key={tx.id} style={{ background: isPending ? "rgba(245, 158, 11, 0.03)" : undefined }}>
                      <td>
                        <div style={{
                          width: 32,
                          height: 32,
                          borderRadius: 8,
                          background: tx.conceptType === "loan_payment"
                            ? "rgba(99, 102, 241, 0.15)"
                            : (tx.conceptType === "card_payment" || (tx.type === "transfer" && tx.description.toLowerCase().includes("pago tarjeta")))
                            ? "var(--color-warning-dim)"
                            : typeCfg.bg,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center"
                        }}>
                          {tx.conceptType === "loan_payment" ? (
                            <Banknote size={16} color="var(--accent)" />
                          ) : (tx.conceptType === "card_payment" || (tx.type === "transfer" && tx.description.toLowerCase().includes("pago tarjeta"))) ? (
                            <CreditCard size={16} color="var(--color-warning)" />
                          ) : (
                            <typeCfg.Icon size={16} color={typeCfg.color} />
                          )}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: "flex", flexDirection: "column", gap: "0.125rem" }}>
                          <span style={{ fontWeight: 600, fontSize: "0.875rem" }}>{tx.description}</span>
                          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                            {tx.business && (
                              <span style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 3,
                                fontSize: "0.6875rem",
                                background: "var(--color-investment-dim)",
                                color: "var(--color-investment)",
                                border: "1px solid var(--border-subtle)",
                                padding: "0.1rem 0.4rem",
                                borderRadius: 4,
                                fontWeight: 600
                              }}>
                                <Building2 size={10} /> {tx.business.name}
                              </span>
                            )}
                            {tx.conceptType && (
                              <span style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 3,
                                fontSize: "0.6875rem",
                                background: tx.conceptType === "loan_payment"
                                  ? "rgba(99,102,241,0.15)"
                                  : tx.conceptType === "card_payment"
                                  ? "var(--color-warning-dim)"
                                  : "rgba(99,102,241,0.12)",
                                color: tx.conceptType === "card_payment" ? "var(--color-warning)" : "var(--accent)",
                                border: tx.conceptType === "card_payment" ? "1px solid rgba(245, 158, 11, 0.3)" : "1px solid rgba(99,102,241,0.25)",
                                padding: "0.1rem 0.4rem",
                                borderRadius: 4,
                                fontWeight: 600
                              }}>
                                {tx.conceptType === "loan_payment" ? (
                                  <><Banknote size={10} /> Pago de Préstamo</>
                                ) : tx.conceptType === "card_payment" ? (
                                  <><CreditCard size={10} /> Pago de Tarjeta</>
                                ) : tx.conceptType === "opening_balance" ? (
                                  <><Tag size={10} /> Saldo de Apertura (Neutro)</>
                                ) : tx.conceptType === "balance_adjustment" ? (
                                  <><Tag size={10} /> Ajuste Contable (Neutro)</>
                                ) : tx.conceptType === "intercompany" ? (
                                  <><ArrowLeftRight size={10} /> Entre Negocios (Neutro)</>
                                ) : (
                                  <><Tag size={10} /> {tx.conceptType}</>
                                )}
                              </span>
                            )}
                            {tx.fundingBusiness && tx.business && tx.fundingBusiness.id !== tx.business.id && (
                              <span style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 3,
                                fontSize: "0.6875rem",
                                background: "var(--color-warning-dim)",
                                color: "var(--color-warning)",
                                border: "1px solid rgba(245,158,11,0.3)",
                                padding: "0.1rem 0.4rem",
                                borderRadius: 4,
                                fontWeight: 600
                              }}>
                                Pagado por: {tx.fundingBusiness.name}
                              </span>
                            )}
                            {isPending && (
                              <span style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 3,
                                fontSize: "0.6875rem",
                                background: tx.type === "expense" ? "var(--color-expense-dim)" : "var(--color-warning-dim)",
                                color: tx.type === "expense" ? "var(--color-expense)" : "var(--color-warning)",
                                padding: "0.1rem 0.4rem",
                                borderRadius: 4,
                                fontWeight: 700
                              }}>
                                <Clock size={10} /> {tx.type === "expense" ? "Por pagar" : "Por cobrar"}
                                {tx.dueDate ? ` · Vence ${format(tx.dueDate, "dd MMM", { locale: es })}` : ""}
                              </span>
                            )}
                            {tx.isRecurring && (
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: "0.6875rem", color: "var(--color-brand-300)" }}>
                                <Repeat size={10} /> {tx.recurringFrequency || "Recurrente"}
                              </span>
                            )}
                            {tx.attachmentUrl && (
                              <button
                                onClick={() => setPreviewAttachment(tx.attachmentUrl!)}
                                style={{ background: "transparent", border: "none", color: "var(--color-brand-400)", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 3, fontSize: "0.6875rem", padding: 0 }}
                              >
                                <Paperclip size={10} /> Ver Recibo
                              </button>
                            )}
                          </div>
                        </div>
                      </td>
                      <td>
                        {tx.conceptType === "loan_payment" ? (
                          <span style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "0.25rem",
                            fontSize: "0.75rem",
                            color: "var(--accent)",
                            background: "rgba(99,102,241,0.1)",
                            padding: "0.15rem 0.5rem",
                            borderRadius: "var(--radius-sm)",
                            fontWeight: 600
                          }}>
                            <Banknote size={12} /> Pago Préstamo
                          </span>
                        ) : tx.conceptType === "card_payment" || (tx.type === "transfer" && tx.description.toLowerCase().includes("pago tarjeta")) ? (
                          <span style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "0.25rem",
                            fontSize: "0.75rem",
                            color: "var(--color-warning)",
                            background: "var(--color-warning-dim)",
                            padding: "0.15rem 0.5rem",
                            borderRadius: "var(--radius-sm)",
                            fontWeight: 600
                          }}>
                            <CreditCard size={12} /> Pago Tarjeta
                          </span>
                        ) : tx.category ? (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", fontSize: "0.8125rem", color: "var(--text-secondary)" }}>
                            <span style={{ width: 8, height: 8, borderRadius: "50%", background: tx.category.color, flexShrink: 0 }} />
                            {tx.category.name}
                          </span>
                        ) : tx.type === "transfer" ? (
                          <span style={{ fontSize: "0.75rem", color: "var(--color-warning)" }}>Transferencia</span>
                        ) : (
                          <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>—</span>
                        )}
                      </td>
                      <td style={{ fontSize: "0.8125rem", color: "var(--text-secondary)" }}>
                        <span style={{ fontWeight: 600 }}>{tx.account.name}</span>
                        {tx.toAccount ? (
                          <span style={{ color: "var(--color-warning)", fontSize: "0.75rem", display: "flex", alignItems: "center", gap: 3, marginTop: 2, fontWeight: 500 }}>
                            → 💳 {tx.toAccount.name}
                          </span>
                        ) : (tx.conceptType === "loan_payment" || tx.description.toLowerCase().includes("pago préstamo") || tx.description.toLowerCase().includes("pago prestamo")) ? (
                          <span style={{ color: "var(--accent)", fontSize: "0.75rem", display: "flex", alignItems: "center", gap: 3, marginTop: 2, fontWeight: 500 }}>
                            → 🏦 {tx.description.replace(/^Pago Préstamo:s*|^Pago Prestamo:s*/i, "")}
                          </span>
                        ) : null}
                      </td>
                      <td style={{ fontSize: "0.8125rem", color: "var(--text-secondary)" }}>{formatMemberName(tx.member?.displayName)}</td>
                      <td style={{ fontSize: "0.8125rem", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                        {format(tx.date, "dd MMM yyyy", { locale: es })}
                      </td>
                      <td>
                        <span style={{
                          fontSize: "0.75rem",
                          fontWeight: 700,
                          color: isPending ? (tx.type === "expense" ? "var(--color-expense)" : "var(--color-warning)") : statusCfg.color,
                          background: isPending ? (tx.type === "expense" ? "var(--color-expense-dim)" : "var(--color-warning-dim)") : `${statusCfg.color}15`,
                          border: isPending ? `1px solid ${tx.type === "expense" ? "var(--color-expense)" : "var(--color-warning)"}` : "none",
                          padding: "0.2rem 0.5rem",
                          borderRadius: 999,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "0.25rem"
                        }}>
                          {isPending && <Clock size={11} />}
                          {isPending ? (tx.type === "expense" ? "Pendiente por Pagar" : "Pendiente por Cobrar") : statusCfg.label}
                        </span>
                      </td>
                      <td style={{ textAlign: "right" }}>
                        {(() => {
                          const isAdjustment = tx.conceptType === "opening_balance" || tx.conceptType === "balance_adjustment" || tx.conceptType === "intercompany";
                          const isCardPay = tx.conceptType === "card_payment" || (tx.type === "transfer" && tx.description.toLowerCase().includes("pago tarjeta"));
                          const filteredAccId = selectedAccountSummary?.account.id;
                          if (filteredAccId) {
                            let signedDir: 1 | -1 | 0 = 0;
                            if (tx.type === "income" && tx.account?.id === filteredAccId) signedDir = 1;
                            else if (tx.type === "expense" && tx.account?.id === filteredAccId) signedDir = -1;
                            else if (tx.type === "transfer") {
                              if (tx.toAccount?.id === filteredAccId) signedDir = 1;
                              else if (tx.account?.id === filteredAccId) signedDir = -1;
                            }
                            const color = isPending
                              ? "var(--color-warning)"
                              : signedDir > 0
                                ? "var(--color-income)"
                                : signedDir < 0
                                  ? "var(--color-expense)"
                                  : "var(--text-secondary)";
                            const sign = signedDir > 0 ? "+" : signedDir < 0 ? "-" : "";
                            return (
                              <span style={{ fontWeight: 700, fontSize: "0.9375rem", color }}>
                                {sign}{fmt(Math.abs(parseFloat(tx.amount)), tx.currency || householdCurrency || "DOP")}
                              </span>
                            );
                          }
                          const isOutflow = tx.type === "expense" || isCardPay;
                          const color = isAdjustment
                            ? "var(--text-secondary)"
                            : isPending
                              ? "var(--color-warning)"
                              : isOutflow
                                ? "var(--color-expense)"
                                : typeCfg.color;
                          const sign = isAdjustment ? "" : tx.type === "income" ? "+" : isOutflow ? "-" : "";
                          return (
                            <span style={{ fontWeight: 700, fontSize: "0.9375rem", color }}>
                              {sign}{fmt(Math.abs(parseFloat(tx.amount)), tx.currency || householdCurrency || "DOP")}
                            </span>
                          );
                        })()}
                      </td>
                      <td style={{ textAlign: "center" }}>
                        <div style={{ display: "flex", gap: "0.375rem", justifyContent: "center", alignItems: "center" }}>
                          {isPending && (tx.type === "income" || tx.type === "expense") && (
                            <button
                              className="btn btn-sm btn-primary"
                              style={{
                                fontSize: "0.75rem",
                                padding: "0.25rem 0.55rem",
                                gap: "0.25rem",
                                background: tx.type === "expense" ? "var(--color-expense)" : "var(--color-income)",
                                borderColor: tx.type === "expense" ? "var(--color-expense)" : "var(--color-income)",
                                color: "#fff",
                                fontWeight: 700,
                                borderRadius: "var(--radius-sm)",
                              }}
                              title={tx.type === "expense" ? "Registrar pago o abono" : "Confirmar recepción o abono"}
                              onClick={() => setConfirmingItem(tx)}
                            >
                              <CheckCircle2 size={13} /> {tx.type === "expense" ? "Pagar" : "Confirmar Cobro"}
                            </button>
                          )}
                          <button
                            className="btn btn-ghost btn-icon btn-sm"
                            title={tx.status === "reconciled" ? "Bloqueada (reconciliada)" : "Editar"}
                            disabled={tx.status === "reconciled"}
                            onClick={() => { setEditingItem(tx); setShowModal(true); }}
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            className="btn btn-ghost btn-icon btn-sm"
                            title={tx.status === "reconciled" ? "Bloqueada (reconciliada)" : "Eliminar"}
                            disabled={tx.status === "reconciled"}
                            style={{ color: tx.status === "reconciled" ? "var(--text-muted)" : "#f87171" }}
                            onClick={() => handleDelete(tx.id)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        )}

        {/* Pagination */}
        {totalPages > 1 && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
              Mostrando {(page - 1) * perPage + 1}–{Math.min(page * perPage, filtered.length)} de {filtered.length}
            </span>
            <div style={{ display: "flex", gap: "0.375rem" }}>
              <button
                className="btn btn-secondary btn-sm btn-icon"
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page === 1}
              >
                <ChevronLeft size={15} />
              </button>
              {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => (
                <button
                  key={p}
                  onClick={() => setPage(p)}
                  className={`btn btn-sm ${p === page ? "btn-primary" : "btn-secondary"}`}
                  style={{ minWidth: 34 }}
                >
                  {p}
                </button>
              ))}
              <button
                className="btn btn-secondary btn-sm btn-icon"
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                disabled={page === totalPages}
              >
                <ChevronRight size={15} />
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
