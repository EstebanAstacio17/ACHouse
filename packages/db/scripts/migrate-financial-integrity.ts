import path from "node:path";
import fs from "node:fs";
import dotenv from "dotenv";

const rootPath = path.resolve(__dirname, "../../..");
dotenv.config({ path: path.join(rootPath, "apps/web/.env.local") });
dotenv.config({ path: path.join(rootPath, ".env.local") });
dotenv.config({ path: path.join(rootPath, ".env") });

import { neon } from "@neondatabase/serverless";
import { createId } from "@paralleldrive/cuid2";

/**
 * Migración de integridad financiera para ACHouse:
 *
 * Uso:
 *   pnpm --filter @achouse/db exec tsx scripts/migrate-financial-integrity.ts           (dry-run por defecto)
 *   pnpm --filter @achouse/db exec tsx scripts/migrate-financial-integrity.ts --dry-run (solo reporte)
 *   pnpm --filter @achouse/db exec tsx scripts/migrate-financial-integrity.ts --apply   (aplica cambios + CHECK constraints)
 *
 * Pasos de --apply:
 *   1. Agrega columnas aditivas en `transactions`: funding_business_id, due_date, counterparty,
 *      related_transaction_id, loan_id e índices.
 *   2. Backfill de `business_id` para transacciones antiguas vinculadas solo por nombre de categoría.
 *   3. Corrige tarjetas de crédito cuyo balance haya sido guardado con signo positivo erróneo
 *      (solo si coincide exactamente con el límite o si se indica --flip-positive-cards).
 *   4. Inserta transacciones `opening_balance` para cuadrar diferencias entre el saldo guardado
 *      y el saldo histórico calculado (evita perder saldos iniciales al conciliar).
 *   5. Recalcula `available_credit = COALESCE(credit_limit, 0) + balance` en todas las tarjetas.
 *   6. Agrega y valida CHECK constraints acordes a P2:
 *      - chk_asset_non_negative: checking/savings/cash => balance >= 0
 *      - chk_credit_within_limit: credit => (COALESCE(credit_limit, 0) + balance) >= 0
 */

const args = process.argv.slice(2);
const isApply = args.includes("--apply");
const flipPositiveCards = args.includes("--flip-positive-cards");

function toCents(v: any): number {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Math.sign(n) * Number.EPSILON) * 100);
}
function fromCents(c: number): string {
  const safe = Math.round(c);
  if (safe === 0) return "0.00";
  return (safe / 100).toFixed(2);
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString || connectionString.includes("REEMPLAZAR")) {
    console.error("❌ DATABASE_URL no encontrada.");
    process.exit(1);
  }

  const sql = neon(connectionString);
  console.log(
    isApply
      ? "🚀 MODO APPLY: Aplicando migración de integridad financiera..."
      : "🔍 MODO DRY-RUN (sin cambios): Analizando integridad financiera..."
  );

  // ── 1. Lectura de estado actual ────────────────────────────────────────────
  const accounts = await sql`
    SELECT id, household_id, name, type, balance, currency, credit_limit, available_credit, business_id, deleted_at
    FROM accounts
    WHERE deleted_at IS NULL
    ORDER BY household_id, type, name;
  `;

  const transactions = await sql`
    SELECT id, household_id, account_id, to_account_id, category_id, business_id, type, amount, status, concept_type, date, deleted_at, created_by
    FROM transactions
    WHERE deleted_at IS NULL;
  `;

  const businesses = await sql`
    SELECT id, household_id, name
    FROM businesses
    WHERE deleted_at IS NULL;
  `;

  const categories = await sql`
    SELECT id, household_id, name, type
    FROM categories
    WHERE deleted_at IS NULL;
  `;

  const catById = new Map<string, any>(categories.map((c: any) => [c.id, c]));
  const bizByHouseholdAndName = new Map<string, string>();
  for (const b of businesses) {
    bizByHouseholdAndName.set(`${b.household_id}::${String(b.name).toLowerCase().trim()}`, b.id);
  }

  // ── 2. Análisis de cuentas ─────────────────────────────────────────────────
  const accountReport: any[] = [];
  const negativeAssets: any[] = [];
  const suspiciousPositiveCards: any[] = [];
  const cardsOverLimit: any[] = [];

  for (const acc of accounts) {
    const storedCents = toCents(acc.balance);
    const limitCents = Math.max(0, toCents(acc.credit_limit));
    let computedCents = 0;

    for (const tx of transactions) {
      if (tx.status === "pending") continue;
      const amt = Math.abs(toCents(tx.amount));
      if (tx.account_id === acc.id) {
        if (tx.type === "income") computedCents += amt;
        else if (tx.type === "expense" || tx.type === "transfer") computedCents -= amt;
      }
      if (tx.type === "transfer" && tx.to_account_id === acc.id) {
        computedCents += amt;
      }
    }

    const diffCents = storedCents - computedCents;
    const row = {
      id: acc.id,
      name: acc.name,
      type: acc.type,
      currency: acc.currency,
      storedBalance: fromCents(storedCents),
      computedFromTxs: fromCents(computedCents),
      openingDiff: fromCents(diffCents),
      creditLimit: acc.type === "credit" ? fromCents(limitCents) : null,
      storedAvailableCredit: acc.type === "credit" ? fromCents(toCents(acc.available_credit)) : null,
      expectedAvailableCredit: acc.type === "credit" ? fromCents(limitCents + storedCents) : null,
    };
    accountReport.push(row);

    if (acc.type !== "credit" && storedCents < 0) {
      negativeAssets.push(row);
    }
    if (acc.type === "credit") {
      if (storedCents > 0) suspiciousPositiveCards.push(row);
      if (limitCents + storedCents < 0) cardsOverLimit.push(row);
    }
  }

  // ── 3. Análisis de atribución de negocios por nombre ───────────────────────
  const backfillBusinessTxs: Array<{ id: string; businessId: string; categoryName: string }> = [];
  for (const tx of transactions) {
    if (tx.business_id) continue;
    if (!tx.category_id) continue;
    const cat = catById.get(tx.category_id);
    if (!cat) continue;
    const matchedBizId = bizByHouseholdAndName.get(
      `${tx.household_id}::${String(cat.name).toLowerCase().trim()}`
    );
    if (matchedBizId) {
      backfillBusinessTxs.push({
        id: tx.id,
        businessId: matchedBizId,
        categoryName: cat.name,
      });
    }
  }

  const report = {
    mode: isApply ? "apply" : "dry-run",
    timestamp: new Date().toISOString(),
    totals: {
      accounts: accounts.length,
      transactions: transactions.length,
      businesses: businesses.length,
      negativeAssets: negativeAssets.length,
      suspiciousPositiveCards: suspiciousPositiveCards.length,
      cardsOverLimit: cardsOverLimit.length,
      transactionsToBackfillBusinessId: backfillBusinessTxs.length,
      accountsNeedingOpeningBalance: accountReport.filter((r) => toCents(r.openingDiff) !== 0).length,
    },
    negativeAssets,
    suspiciousPositiveCards,
    cardsOverLimit,
    accountReport,
    backfillBusinessPreview: backfillBusinessTxs.slice(0, 20),
  };

  const reportsDir = path.join(rootPath, "backups");
  if (!fs.existsSync(reportsDir)) fs.mkdirSync(reportsDir, { recursive: true });
  const reportFile = path.join(
    reportsDir,
    `financial-integrity-report-${new Date().toISOString().replace(/[:.]/g, "-")}.json`
  );
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2), "utf8");

  console.log("\n📊 RESUMEN DEL ANÁLISIS:");
  console.table(report.totals);
  console.log(`📁 Reporte detallado guardado en: ${reportFile}\n`);

  if (negativeAssets.length > 0) {
    console.log("⚠️ Cuentas activo con saldo NEGATIVO (impedirán chk_asset_non_negative):");
    console.table(negativeAssets.map((a) => ({ name: a.name, type: a.type, stored: a.storedBalance, computed: a.computedFromTxs })));
  }
  if (suspiciousPositiveCards.length > 0) {
    console.log("⚠️ Tarjetas con balance POSITIVO (verificar si es saldo a favor real P2 o deuda con signo invertido D2):");
    console.table(suspiciousPositiveCards.map((a) => ({ name: a.name, stored: a.storedBalance, limit: a.creditLimit })));
  }
  if (cardsOverLimit.length > 0) {
    console.log("⚠️ Tarjetas sobre el límite (impedirán chk_credit_within_limit):");
    console.table(cardsOverLimit.map((a) => ({ name: a.name, stored: a.storedBalance, limit: a.creditLimit })));
  }

  if (!isApply) {
    console.log("✅ Dry-run finalizado sin modificar la base de datos.");
    console.log("   Revise el reporte y ejecute con --apply para aplicar los cambios.");
    return;
  }

  // ── 4. Aplicación de cambios (solo con --apply) ────────────────────────────
  console.log("\n1️⃣ Agregando columnas e índices aditivos en transactions...");
  await sql`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS funding_business_id text;`;
  await sql`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS due_date timestamp with time zone;`;
  await sql`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS counterparty text;`;
  await sql`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS related_transaction_id text;`;
  await sql`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS loan_id text;`;

  await sql`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transactions_funding_business_id_fk') THEN
        ALTER TABLE transactions ADD CONSTRAINT transactions_funding_business_id_fk
        FOREIGN KEY (funding_business_id) REFERENCES businesses(id);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transactions_loan_id_fk') THEN
        ALTER TABLE transactions ADD CONSTRAINT transactions_loan_id_fk
        FOREIGN KEY (loan_id) REFERENCES loans(id);
      END IF;
    END $$;
  `;

  await sql`CREATE INDEX IF NOT EXISTS idx_transactions_funding_business_id ON transactions (funding_business_id);`;
  await sql`CREATE INDEX IF NOT EXISTS idx_transactions_status_due_date ON transactions (household_id, status, due_date);`;
  await sql`CREATE INDEX IF NOT EXISTS idx_transactions_loan_id ON transactions (loan_id);`;
  console.log("  ✅ Columnas e índices listos.");

  console.log("2️⃣ Backfill de business_id por coincidencia histórica de categoría...");
  for (const item of backfillBusinessTxs) {
    await sql`UPDATE transactions SET business_id = ${item.businessId} WHERE id = ${item.id} AND business_id IS NULL;`;
  }
  console.log(`  ✅ ${backfillBusinessTxs.length} transacciones actualizadas con business_id.`);

  if (flipPositiveCards && suspiciousPositiveCards.length > 0) {
    console.log("3️⃣ Invirtiendo signo de tarjetas positivas indicadas con --flip-positive-cards...");
    for (const card of suspiciousPositiveCards) {
      const flipped = fromCents(-toCents(card.storedBalance));
      await sql`UPDATE accounts SET balance = ${flipped}::numeric, updated_at = now() WHERE id = ${card.id};`;
      console.log(`  🔁 ${card.name}: ${card.storedBalance} → ${flipped}`);
    }
  }

  console.log("4️⃣ Preservando saldos iniciales como transacciones opening_balance...");
  let openingCount = 0;
  for (const acc of accounts) {
    const refreshed = await sql`SELECT balance, credit_limit FROM accounts WHERE id = ${acc.id};`;
    const storedCents = toCents(refreshed[0]?.balance);
    let computedCents = 0;
    for (const tx of transactions) {
      if (tx.status === "pending") continue;
      const amt = Math.abs(toCents(tx.amount));
      if (tx.account_id === acc.id) {
        if (tx.type === "income") computedCents += amt;
        else if (tx.type === "expense" || tx.type === "transfer") computedCents -= amt;
      }
      if (tx.type === "transfer" && tx.to_account_id === acc.id) {
        computedCents += amt;
      }
    }
    const diffCents = storedCents - computedCents;
    if (diffCents !== 0) {
      const txType = diffCents > 0 ? "income" : "expense";
      const amtStr = fromCents(Math.abs(diffCents));
      const [minTxRow] = await sql`
        SELECT MIN(date) AS min_date FROM transactions
        WHERE household_id = ${acc.household_id} AND deleted_at IS NULL
          AND (concept_type IS NULL OR concept_type <> 'opening_balance');
      `;
      const openingDate = minTxRow?.min_date
        ? new Date(new Date(minTxRow.min_date).getTime() - 24 * 60 * 60 * 1000).toISOString()
        : "2026-01-01T12:00:00.000Z";
      await sql`
        INSERT INTO transactions (
          id, household_id, account_id, type, amount, currency,
          description, date, status, concept_type, created_by
        ) VALUES (
          ${createId()}, ${acc.household_id}, ${acc.id}, ${txType}, ${amtStr}::numeric, ${acc.currency || "DOP"},
          ${`Saldo de apertura (pre-historial): ${acc.name}`}, ${openingDate}, 'cleared', 'opening_balance', 'system_migration'
        );
      `;
      openingCount += 1;
    }
  }
  console.log(`  ✅ ${openingCount} transacciones opening_balance creadas.`);

  console.log("5️⃣ Recalculando available_credit en tarjetas...");
  await sql`
    UPDATE accounts
    SET available_credit = COALESCE(credit_limit, 0) + balance,
        updated_at = now()
    WHERE type = 'credit' AND deleted_at IS NULL;
  `;
  console.log("  ✅ available_credit actualizado en todas las tarjetas.");

  console.log("6️⃣ Verificando si es seguro activar CHECK constraints...");
  const [checkAsset] = await sql`
    SELECT COUNT(*)::int AS cnt FROM accounts WHERE type <> 'credit' AND balance < 0 AND deleted_at IS NULL;
  `;
  const [checkCredit] = await sql`
    SELECT COUNT(*)::int AS cnt FROM accounts WHERE type = 'credit' AND (COALESCE(credit_limit, 0) + balance) < 0 AND deleted_at IS NULL;
  `;

  if (checkAsset.cnt === 0 && checkCredit.cnt === 0) {
    await sql`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_asset_non_negative') THEN
          ALTER TABLE accounts ADD CONSTRAINT chk_asset_non_negative
          CHECK (type = 'credit' OR balance >= 0) NOT VALID;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_credit_within_limit') THEN
          ALTER TABLE accounts ADD CONSTRAINT chk_credit_within_limit
          CHECK (type <> 'credit' OR (COALESCE(credit_limit, 0) + balance) >= 0) NOT VALID;
        END IF;
      END $$;
    `;
    await sql`ALTER TABLE accounts VALIDATE CONSTRAINT chk_asset_non_negative;`;
    await sql`ALTER TABLE accounts VALIDATE CONSTRAINT chk_credit_within_limit;`;
    console.log("  ✅ CHECK constraints chk_asset_non_negative y chk_credit_within_limit ACTIVADAS y VALIDADAS.");
  } else {
    console.warn(
      `  ⚠️ CHECK constraints NO activadas aún (${checkAsset.cnt} cuentas activo negativas, ${checkCredit.cnt} tarjetas sobre el límite). Corrija esos saldos y vuelva a ejecutar --apply.`
    );
  }

  console.log("\n✨ MIGRACIÓN COMPLETADA.");
}

main().catch((err) => {
  console.error("❌ Error en migración:", err);
  process.exit(1);
});
