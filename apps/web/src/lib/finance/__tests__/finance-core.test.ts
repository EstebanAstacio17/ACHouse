import { describe, expect, it } from "vitest";
import {
  fromCents,
  getAccountAvailableCents,
  getCreditCardState,
  sumCents,
  toCents,
} from "../money";
import { classifyTransaction, getSignedAmountForAccount } from "../classify";
import {
  assertCreditAvailable,
  assertEditable,
  assertSameCurrency,
  assertSufficientFunds,
  checkBusinessFundWarning,
  FinanceRuleError,
  validateCardPayment,
  validateLoanPaymentSplit,
} from "../rules";
import {
  buildAccountsMap,
  computeBusinessFunds,
  computeHouseholdPosition,
  computePeriodMetrics,
} from "../metrics";

describe("money.ts — aritmética en centavos", () => {
  it("convierte y suma sin errores de punto flotante (0.1 + 0.2 = 0.30)", () => {
    expect(fromCents(sumCents(["0.1", "0.2"]))).toBe("0.30");
    expect(toCents("1,234.56")).toBe(123456);
    expect(toCents(-5000)).toBe(-500000);
    expect(fromCents(-0)).toBe("0.00");
  });

  it("calcula estado de tarjeta al día, con deuda y con saldo a favor (P2)", () => {
    const clean = getCreditCardState({ balance: "0", creditLimit: "10000" });
    expect(clean.debtCents).toBe(0);
    expect(clean.surplusCents).toBe(0);
    expect(clean.availableCents).toBe(1000000);

    const indebted = getCreditCardState({ balance: "-2000", creditLimit: "10000" });
    expect(indebted.debtCents).toBe(200000);
    expect(indebted.surplusCents).toBe(0);
    expect(indebted.availableCents).toBe(800000);

    // P2: sobrepago deja saldo a favor (+5,000) y disponible 15,000
    const surplus = getCreditCardState({ balance: "5000", creditLimit: "10000" });
    expect(surplus.debtCents).toBe(0);
    expect(surplus.surplusCents).toBe(500000);
    expect(surplus.availableCents).toBe(1500000);
  });

  it("calcula disponible por tipo de cuenta", () => {
    expect(
      getAccountAvailableCents({ id: "p", name: "Popular", type: "checking", balance: "3000" })
    ).toBe(300000);
    expect(
      getAccountAvailableCents({
        id: "c",
        name: "Amarilla Belki",
        type: "credit",
        balance: "-7000",
        creditLimit: "10000",
      })
    ).toBe(300000);
  });
});

describe("rules.ts — validaciones bancarias (P2 & P3)", () => {
  const popular = { id: "pop", name: "Popular", type: "checking", balance: "3000", currency: "DOP" };
  const card = {
    id: "tc",
    name: "Tarjeta Amarilla Belki",
    type: "credit",
    balance: "-7000",
    creditLimit: "10000",
    currency: "DOP",
  };

  it("bloquea gasto o transferencia que supere el balance de cuenta activo", () => {
    expect(() => assertSufficientFunds(popular, 300000)).not.toThrow();
    expect(() => assertSufficientFunds(popular, 500000)).toThrow(FinanceRuleError);
    try {
      assertSufficientFunds(popular, 500000);
    } catch (err: any) {
      expect(err.code).toBe("INSUFFICIENT_FUNDS");
    }
  });

  it("P2: bloquea cargo con tarjeta que supere el disponible (3,000 < 5,000)", () => {
    expect(() => assertCreditAvailable(card, 300000)).not.toThrow();
    try {
      assertCreditAvailable(card, 500000);
      expect.fail("Debió lanzar CREDIT_LIMIT_EXCEEDED");
    } catch (err: any) {
      expect(err.code).toBe("CREDIT_LIMIT_EXCEEDED");
    }
  });

  it("P2: permite sobrepagar tarjeta (deuda 5,000, pago 10,000) y devuelve warning de saldo a favor", () => {
    const rich = { id: "rich", name: "Popular", type: "checking", balance: "15000", currency: "DOP" };
    const tcDebt = {
      id: "tc2",
      name: "Tarjeta Amarilla Belki",
      type: "credit",
      balance: "-5000",
      creditLimit: "10000",
      currency: "DOP",
    };
    const warnings = validateCardPayment(rich, tcDebt, 1000000);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].code).toBe("CARD_OVERPAYMENT_SURPLUS");
    expect(warnings[0].meta?.resultingSurplusCents).toBe(500000);
  });

  it("bloquea monedas distintas sin tasa de cambio", () => {
    const usdAcc = { id: "u", name: "USD", type: "checking", balance: "100", currency: "USD" };
    expect(() => assertSameCurrency(popular, usdAcc)).toThrow(FinanceRuleError);
    expect(() => assertSameCurrency(popular, usdAcc, "60.5")).not.toThrow();
  });

  it("bloquea edición o eliminación de transacción reconciliada", () => {
    expect(() => assertEditable({ status: "cleared" })).not.toThrow();
    expect(() => assertEditable({ status: "reconciled", description: "Nómina" })).toThrow(
      FinanceRuleError
    );
  });

  it("P3: fondos por negocio solo advierten y NO bloquean", () => {
    const warning = checkBusinessFundWarning("Copias", 100000, 250000, "DOP", "Imprenta B");
    expect(warning).not.toBeNull();
    expect(warning?.code).toBe("BUSINESS_FUND_LOW");
    expect(warning?.message).toContain("Imprenta B debe a Copias");
    expect(checkBusinessFundWarning("Copias", 500000, 250000, "DOP")).toBeNull();
  });

  it("valida división capital + interés en préstamo", () => {
    expect(() => validateLoanPaymentSplit(500000, 420000, 80000)).not.toThrow();
    expect(() => validateLoanPaymentSplit(500000, 400000, 50000)).toThrow(FinanceRuleError);
  });
});

describe("Escenario de referencia completo + P1 + Préstamos + Negocios", () => {
  it("P1: compra 2,000 con tarjeta + pago 2,000 desde Popular no duplica el gasto", () => {
    const accounts = [
      { id: "pop", name: "Popular", type: "checking", balance: "1000", currency: "DOP" },
      {
        id: "tc",
        name: "Tarjeta Amarilla Belki",
        type: "credit",
        balance: "0",
        creditLimit: "10000",
        currency: "DOP",
      },
    ];
    const accMap = buildAccountsMap(accounts);
    const txs = [
      {
        id: "t1",
        type: "expense",
        amount: "2000.00",
        status: "cleared",
        accountId: "tc",
        description: "Supermercado",
        currency: "DOP",
      },
      {
        id: "t2",
        type: "transfer",
        amount: "2000.00",
        status: "cleared",
        accountId: "pop",
        toAccountId: "tc",
        conceptType: "card_payment",
        description: "Pago Tarjeta Amarilla Belki",
        currency: "DOP",
      },
    ];

    const pos = computeHouseholdPosition(accounts, [], txs, "DOP");
    expect(pos.primary.ownCashCents).toBe(100000); // límite de tarjeta NO suma al dinero propio
    expect(pos.primary.cardDebtCents).toBe(0);
    expect(pos.primary.availableCreditCents).toBe(1000000);
    expect(pos.primary.netWorthCents).toBe(100000);

    const period = computePeriodMetrics(txs, accMap, "DOP");
    expect(period.primary.pnlExpenseCents).toBe(200000); // SIN doble conteo
    expect(period.primary.cashOutCents).toBe(200000); // Salida real de Popular
    expect(period.primary.cardPaymentsCents).toBe(200000);

    // Efecto con signo por cuenta
    expect(getSignedAmountForAccount(txs[1], "pop")).toBe(-200000);
    expect(getSignedAmountForAccount(txs[1], "tc")).toBe(200000);
  });

  it("P2: saldo a favor por sobrepago suma al patrimonio pero separado del efectivo", () => {
    const accounts = [
      { id: "pop", name: "Popular", type: "checking", balance: "2000", currency: "DOP" },
      {
        id: "tc",
        name: "Tarjeta Amarilla Belki",
        type: "credit",
        balance: "5000",
        creditLimit: "10000",
        currency: "DOP",
      },
    ];
    const pos = computeHouseholdPosition(accounts, [], [], "DOP");
    expect(pos.primary.ownCashCents).toBe(200000);
    expect(pos.primary.cardSurplusCents).toBe(500000);
    expect(pos.primary.cardDebtCents).toBe(0);
    expect(pos.primary.availableCreditCents).toBe(1500000);
    // Patrimonio neto conservado: 2,000 + 5,000 = 7,000
    expect(pos.primary.netWorthCents).toBe(700000);
  });

  it("Préstamo: cuota 5,000 (4,200 capital + 800 interés) solo cuenta interés como gasto P&L", () => {
    const accounts = [
      { id: "pop", name: "Popular", type: "checking", balance: "10000", currency: "DOP" },
    ];
    const accMap = buildAccountsMap(accounts);
    const loanTx = {
      id: "lp1",
      type: "expense",
      amount: "5000.00",
      status: "cleared",
      accountId: "pop",
      conceptType: "loan_payment",
      costBreakdown: { principal: 4200, interest: 800 },
      currency: "DOP",
    };

    const cls = classifyTransaction(loanTx, accMap);
    expect(cls.nature).toBe("debt_payment");
    expect(cls.pnlExpenseCents).toBe(80000);
    expect(cls.principalPaidCents).toBe(420000);
    expect(cls.cashOutCents).toBe(500000);
  });

  it("Desembolso y ajustes contables son neutros en P&L", () => {
    const accMap = buildAccountsMap([
      { id: "pop", name: "Popular", type: "checking", balance: "10000", currency: "DOP" },
    ]);
    const disb = classifyTransaction(
      { type: "income", amount: "50000", status: "cleared", accountId: "pop", conceptType: "loan_disbursement" },
      accMap
    );
    expect(disb.pnlIncomeCents).toBe(0);
    expect(disb.cashInCents).toBe(5000000);

    const open = classifyTransaction(
      { type: "income", amount: "3000", status: "cleared", accountId: "pop", conceptType: "opening_balance" },
      accMap
    );
    expect(open.pnlIncomeCents).toBe(0);
    expect(open.cashInCents).toBe(0);
  });

  it("Trazabilidad entre negocios: gasto de B pagado con fondo de Copias y liquidación", () => {
    const businesses = [
      { id: "copias", name: "Copias", currency: "DOP" },
      { id: "bizB", name: "Empresa B", currency: "DOP" },
    ];
    const accMap = buildAccountsMap([
      { id: "pop", name: "Popular", type: "checking", balance: "5000", currency: "DOP" },
    ]);

    const txs = [
      // Ingreso de Copias: +5,000
      {
        id: "i1",
        type: "income",
        amount: "5000.00",
        status: "cleared",
        accountId: "pop",
        businessId: "copias",
        fundingBusinessId: "copias",
        currency: "DOP",
      },
      // Gasto de Empresa B pagado con fondo de Copias: 1,500
      {
        id: "e1",
        type: "expense",
        amount: "1500.00",
        status: "cleared",
        accountId: "pop",
        businessId: "bizB",
        fundingBusinessId: "copias",
        currency: "DOP",
      },
    ];

    const res1 = computeBusinessFunds(businesses, txs, accMap);
    expect(res1.byBusinessId.copias.pnlIncomeCents).toBe(500000);
    expect(res1.byBusinessId.copias.availableFundCents).toBe(350000);
    expect(res1.byBusinessId.bizB.pnlExpenseCents).toBe(150000);
    expect(res1.byBusinessId.bizB.availableFundCents).toBe(0);
    expect(res1.intercompanyDebts).toEqual([
      {
        fromBusinessId: "bizB",
        fromName: "Empresa B",
        toBusinessId: "copias",
        toName: "Copias",
        currency: "DOP",
        amountCents: 150000,
      },
    ]);

    // Liquidación parcial de B -> Copias por 1,000
    const res2 = computeBusinessFunds(
      businesses,
      [
        ...txs,
        {
          id: "ic1",
          type: "expense",
          amount: "1000.00",
          status: "cleared",
          accountId: "pop",
          businessId: "copias",
          fundingBusinessId: "bizB",
          conceptType: "intercompany",
          currency: "DOP",
        },
      ],
      accMap
    );
    expect(res2.intercompanyDebts[0].amountCents).toBe(50000);
    expect(res2.byBusinessId.copias.availableFundCents).toBe(450000);
    expect(res2.byBusinessId.bizB.availableFundCents).toBe(-100000);
  });

  it("Coherencia integral: tarjeta paga en 0, deuda en negativo, pagos de deuda y cuadre balance === Σ(movimientos)", () => {
    const txs = [
      // Ingreso a cuenta bancaria: +100,000
      {
        id: "tx-inc",
        type: "income",
        amount: "100000.00",
        status: "cleared",
        accountId: "bank",
        currency: "DOP",
      },
      // Gasto directo en banco: -20,000
      {
        id: "tx-exp-bank",
        type: "expense",
        amount: "20000.00",
        status: "cleared",
        accountId: "bank",
        currency: "DOP",
      },
      // Consumo en Tarjeta 1: -15,000 (deuda negativa)
      {
        id: "tx-exp-tc1",
        type: "expense",
        amount: "15000.00",
        status: "cleared",
        accountId: "tc1",
        currency: "DOP",
      },
      // Consumo en Tarjeta 2: -6,000 y luego pagada totalmente desde banco (+6,000 -> queda en 0.00)
      {
        id: "tx-exp-tc2",
        type: "expense",
        amount: "6000.00",
        status: "cleared",
        accountId: "tc2",
        currency: "DOP",
      },
      {
        id: "tx-pay-tc2",
        type: "transfer",
        amount: "6000.00",
        status: "cleared",
        accountId: "bank",
        toAccountId: "tc2",
        conceptType: "card_payment",
        currency: "DOP",
      },
      // Pago de préstamo desde banco: -18,000 (capital puro)
      {
        id: "tx-loan",
        type: "expense",
        amount: "18000.00",
        status: "cleared",
        accountId: "bank",
        conceptType: "loan_payment",
        currency: "DOP",
      },
      // Ajuste contable neutro en banco: -500 (cuadra saldo pero no afecta P&L ni flujo)
      {
        id: "tx-adj",
        type: "expense",
        amount: "500.00",
        status: "cleared",
        accountId: "bank",
        conceptType: "balance_adjustment",
        currency: "DOP",
      },
    ];

    // Derivar balances de cada cuenta estrictamente desde sus transacciones
    const computeBal = (id: string) =>
      txs.reduce((sum, tx) => sum + getSignedAmountForAccount(tx, id), 0);

    const bankBal = computeBal("bank"); // 100,000 - 20,000 - 6,000 - 18,000 - 500 = 55,500
    const tc1Bal = computeBal("tc1"); // -15,000 (deuda en negativo)
    const tc2Bal = computeBal("tc2"); // -6,000 + 6,000 = 0 (pagada totalmente -> 0)

    expect(bankBal).toBe(5550000);
    expect(tc1Bal).toBe(-1500000);
    expect(tc2Bal).toBe(0);

    const accounts = [
      { id: "bank", name: "BanReservas", type: "savings", balance: fromCents(bankBal), currency: "DOP" },
      { id: "tc1", name: "Visa Amarilla", type: "credit", balance: fromCents(tc1Bal), creditLimit: "30000", currency: "DOP" },
      { id: "tc2", name: "Visa Azul", type: "credit", balance: fromCents(tc2Bal), creditLimit: "12000", currency: "DOP" },
    ];

    // 1. Tarjeta 2 pagada totalmente => balance 0, deuda 0, disponible = límite (dinero del banco)
    const tc2State = getCreditCardState(accounts[2]);
    expect(tc2State.balanceCents).toBe(0);
    expect(tc2State.debtCents).toBe(0);
    expect(tc2State.availableCents).toBe(1200000);

    // 2. Tarjeta 1 con deuda => balance -15,000, deuda 15,000, disponible = 15,000
    const tc1State = getCreditCardState(accounts[1]);
    expect(tc1State.balanceCents).toBe(-1500000);
    expect(tc1State.debtCents).toBe(1500000);
    expect(tc1State.availableCents).toBe(1500000);

    // 3. Posición del hogar: dinero propio NO incluye límites bancarios; deuda resta del patrimonio
    const pos = computeHouseholdPosition(accounts, [], txs, "DOP");
    expect(pos.primary.ownCashCents).toBe(5550000);
    expect(pos.primary.cardDebtCents).toBe(1500000);
    expect(pos.primary.availableCreditCents).toBe(2700000);
    expect(pos.primary.netWorthCents).toBe(5550000 - 1500000);

    // 4. Métricas del periodo: P&L vs Flujo de Caja vs Pagos de Deuda
    const period = computePeriodMetrics(txs, buildAccountsMap(accounts), "DOP");
    expect(period.primary.pnlIncomeCents).toBe(10000000);
    expect(period.primary.pnlExpenseCents).toBe(4100000); // 20,000 + 15,000 + 6,000 (sin pago TC ni capital préstamo ni ajuste)
    expect(period.primary.debtPaymentsCents).toBe(2400000); // 18,000 préstamo + 6,000 pago TC
    expect(period.primary.loanPrincipalPaidCents).toBe(1800000);
    expect(period.primary.cardPaymentsCents).toBe(600000);
    expect(period.primary.cashInCents).toBe(10000000);
    expect(period.primary.cashOutCents).toBe(4400000); // 20,000 + 6,000 + 18,000 (salidas reales de banco)
    expect(period.primary.netCashFlowCents).toBe(5600000); // 100,000 - 44,000
  });
});
