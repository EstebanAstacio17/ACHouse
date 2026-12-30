import type { Metadata } from "next";
import { AccountsClient } from "@/components/accounts/AccountsClient";
import { getAccounts, getAccountsAuditSummary, getMembers } from "@/lib/actions/entities";
import { getBusinessList } from "@/lib/actions/businesses-projects-loans";
import { getActiveHousehold } from "@/lib/household";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Cuentas" };

export default async function AccountsPage() {
  try {
    const [accs, auditRows, mems, bizs, household] = await Promise.all([
      getAccounts(),
      getAccountsAuditSummary(),
      getMembers(),
      getBusinessList(),
      getActiveHousehold(),
    ]);
    return (
      <AccountsClient
        initialAccounts={accs || []}
        initialAuditRows={auditRows || []}
        initialMembers={mems || []}
        initialBusinesses={bizs || []}
        defaultCurrency={household?.defaultCurrency || "DOP"}
      />
    );
  } catch {
    return <AccountsClient />;
  }
}
