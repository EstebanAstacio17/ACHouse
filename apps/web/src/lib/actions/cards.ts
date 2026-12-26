"use server";

import { revalidatePath } from "next/cache";
import { requireWriter } from "@/lib/tenant";
import { postTransaction } from "@/lib/finance/ledger-service";
import { fromCents, toCents } from "@/lib/finance/money";

/**
 * Registra el pago de una tarjeta de crédito desde una cuenta activo (P1 + P2).
 * - Valida balance suficiente en la cuenta origen (bloqueo estricto).
 * - Permite sobrepagar (P2): el excedente queda como saldo a favor y aumenta el disponible.
 * - Aparece en Transacciones como salida de caja / pago de deuda SIN duplicar el gasto en P&L.
 */
export async function payCreditCard(data: {
  cardId: string;
  fromAccountId: string;
  amount: number | string;
  date: string;
  memberId?: string | null;
  businessId?: string | null;
  fundingBusinessId?: string | null;
  description?: string;
  notes?: string;
}) {
  try {
    const ctx = await requireWriter();
    const amountCents = toCents(data.amount);
    if (amountCents <= 0) {
      return { success: false, code: "INVALID_AMOUNT", error: "El monto del pago debe ser mayor a 0." };
    }

    const baseDesc = data.description?.trim() || "Pago de tarjeta de crédito";
    const fullDesc = data.notes?.trim() ? `${baseDesc} (${data.notes.trim()})` : baseDesc;

    const result = await postTransaction(ctx, {
      accountId: data.fromAccountId,
      toAccountId: data.cardId,
      type: "transfer",
      amount: fromCents(amountCents),
      description: fullDesc,
      date: data.date,
      status: "cleared",
      conceptType: "card_payment",
      memberId: data.memberId ?? ctx.member?.id ?? null,
      businessId: data.businessId ?? null,
      fundingBusinessId: data.fundingBusinessId ?? null,
    });

    if (!result.success) {
      return result;
    }

    try {
      revalidatePath("/dashboard");
      revalidatePath("/dashboard/accounts");
      revalidatePath("/dashboard/loans");
      revalidatePath("/dashboard/transactions");
      revalidatePath("/dashboard/reports");
      revalidatePath("/dashboard/businesses");
    } catch {}

    return result;
  } catch (err: any) {
    return {
      success: false,
      code: "FORBIDDEN",
      error: err?.message || "No autorizado para registrar pagos de tarjeta.",
    };
  }
}
