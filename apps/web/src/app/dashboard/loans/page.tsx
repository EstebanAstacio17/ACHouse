import type { Metadata } from "next";
import { LoansClient } from "@/components/loans/LoansClient";
import { getLoans } from "@/lib/actions/businesses-projects-loans";
import { getAccounts, getMembers } from "@/lib/actions/entities";
import { getActiveHousehold } from "@/lib/household";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Préstamos" };

export default async function LoansPage() {
  try {
    const [loans, accounts, members, household] = await Promise.all([
      getLoans(),
      getAccounts(),
      getMembers(),
      getActiveHousehold(),
    ]);

    return (
      <LoansClient
        initialLoans={loans || []}
        initialAccounts={accounts || []}
        initialMembers={members || []}
        defaultCurrency={household?.defaultCurrency || "DOP"}
      />
    );
  } catch {
    return <LoansClient />;
  }
}
