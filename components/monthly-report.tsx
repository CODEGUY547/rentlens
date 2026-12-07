import { useState } from "react";
import { Download } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { formatRentPeriod, localDateISO, splitUnit } from "@/lib/product";
import type { ChargeRow, LandlordSettings, PaymentRow, TenantRow } from "@/lib/types";
import { calculateStatement, readPages } from "./tenant-statement";

type ReportRecords = {
  tenants: Pick<TenantRow, "id" | "full_name" | "unit_name">[];
  charges: Pick<ChargeRow, "id" | "tenant_id" | "due_date" | "description" | "amount" | "status">[];
  payments: Pick<PaymentRow, "id" | "tenant_id" | "paid_at" | "amount" | "receipt_number" | "voided_at">[];
};
type StoredTenant = ReportRecords["tenants"][number] & { properties: { name: string } | null };

export function MonthlyReport({ settings, preview, demoRecords }: {
  settings: LandlordSettings;
  preview: boolean;
  demoRecords: ReportRecords;
}) {
  const today = localDateISO(settings.timezone);
  const currentMonth = today.slice(0, 7);
  const [month, setMonth] = useState(preview ? "2026-10" : currentMonth);
  const [property, setProperty] = useState("");
  const [records, setRecords] = useState<ReportRecords>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const data = preview ? demoRecords : records;
  const properties = [...new Set(data?.tenants.map((tenant) => splitUnit(tenant.unit_name).property))].sort();
  const rows = data ? data.tenants.flatMap((tenant) => {
    const unit = splitUnit(tenant.unit_name);
    if (property && unit.property !== property) return [];
    const statement = calculateStatement({
      charges: data.charges.filter((row) => row.tenant_id === tenant.id),
      payments: data.payments.filter((row) => row.tenant_id === tenant.id),
    }, month, today, settings.timezone);
    const totals = { charged: 0, received: 0, reversed: 0 };
    for (const entry of statement.rows) {
      if (entry.kind === "charge") totals.charged += entry.amount;
      if (entry.kind === "payment") totals.received -= entry.amount;
      if (entry.kind === "reversal") totals.reversed += entry.amount;
    }
    if (!statement.rows.length && !statement.opening) return [];
    return [{ tenant, unit, ...totals, opening: statement.opening, closing: statement.closing }];
  }).sort((a, b) => a.tenant.full_name.localeCompare(b.tenant.full_name)) : [];
  const totals = rows.reduce((sum, row) => ({
    charged: sum.charged + row.charged,
    net: sum.net + row.received - row.reversed,
    outstanding: sum.outstanding + Math.max(0, row.closing),
    credit: sum.credit + Math.max(0, -row.closing),
  }), { charged: 0, net: 0, outstanding: 0, credit: 0 });
  const formatter = new Intl.NumberFormat("en-UG", { style: "currency", currency: settings.currency, maximumFractionDigits: 2 });
  const money = (amount: number) => formatter.format(amount / 100);

  async function loadReport() {
    setLoading(true);
    setFailed(false);
    setRecords(undefined);
    try {
      const db = createClient();
      if (!db) throw new Error("Supabase unavailable");
      const [storedTenants, charges, payments] = await Promise.all([
        readPages((a, b) => db.from("tenants")
          .select("id,full_name,unit_name,properties(name)").order("id").range(a, b)),
        readPages<ReportRecords["charges"][number]>((a, b) => db.from("charges")
          .select("id,tenant_id,due_date,description,amount,status").order("id").range(a, b)),
        readPages<ReportRecords["payments"][number]>((a, b) => db.from("payments")
          .select("id,tenant_id,paid_at,amount,receipt_number,voided_at").order("id").range(a, b)),
      ]);
      const tenants = (storedTenants as unknown as StoredTenant[]).map(({ properties, ...tenant }) => ({
        ...tenant,
        unit_name: `${properties?.name ?? "Property"} · ${tenant.unit_name}`,
      }));
      if (property && !tenants.some((tenant) => splitUnit(tenant.unit_name).property === property)) setProperty("");
      setRecords({ tenants, charges, payments });
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  function exportReport() {
    const csv = [
      ["Month", "Currency", "Tenant", "Property", "Unit", "Opening balance", "Rent charged", "Payments", "Reversals", "Closing balance"],
      ...rows.map(({ tenant, unit, opening, charged, received, reversed, closing }) => [
        month, settings.currency, tenant.full_name, unit.property, unit.unit,
        opening / 100, charged / 100, received / 100, reversed / 100, closing / 100,
      ]),
    ].map((row) => row.map((value) => {
      const safe = typeof value === "string" && /^[\s]*[=+\-@]/.test(value) ? `'${value}` : String(value);
      return `"${safe.replaceAll('"', '""')}"`;
    }).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `rentlens-report-${month}${preview ? "-sample" : ""}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <section className="panel page-panel">
    <div className="panel-head">
      <div><h2>{formatRentPeriod(`${month}-01`)}</h2><p>Rent activity by tenant and property{preview ? " · Sample data" : ""}</p></div>
      {data && <button className="secondary" disabled={!rows.length} onClick={exportReport}><Download /> Export CSV</button>}
    </div>
    <div className="report-filters statement-actions">
      <label>Month <input type="month" value={month} max={currentMonth} required
        onChange={(event) => { if (event.target.validity.valid) setMonth(event.target.value); }} /></label>
      {data && <label>Property <select value={property} onChange={(event) => setProperty(event.target.value)}>
        <option value="">All properties</option>
        {properties.map((name) => <option key={name}>{name}</option>)}
      </select></label>}
      {!preview && <button className="secondary" disabled={loading} onClick={loadReport}>
        {loading ? "Loading…" : failed ? "Try again" : data ? "Refresh report" : "Generate report"}
      </button>}
    </div>
    {failed && <p role="alert">The report couldn’t load. Check your connection and try again.</p>}
    {data && <>
      <dl className="statement-balances report-balances">
        <div><dt>Rent charged</dt><dd>{money(totals.charged)}</dd></div>
        <div><dt>Net collected</dt><dd>{money(totals.net)}</dd></div>
        <div><dt>Outstanding {month === currentMonth ? "to date" : "at month end"}</dt><dd>{money(totals.outstanding)}</dd></div>
        <div><dt>Tenant credit</dt><dd>{money(totals.credit)}</dd></div>
      </dl>
      {rows.length ? <div className="report-table-wrap" tabIndex={0} role="region" aria-label="Tenant report details">
        <table className="statement-table">
          <thead><tr>{["Tenant", "Opening", "Charged", "Paid", "Reversed", "Balance"].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{rows.map((row) => <tr key={row.tenant.id}>
            <th scope="row">{row.tenant.full_name}<small>{row.tenant.unit_name}</small></th>
            <td>{money(row.opening)}</td><td>{money(row.charged)}</td><td>{money(row.received)}</td>
            <td>{money(row.reversed)}</td><td>{money(row.closing)}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p>No balances or activity for this selection.</p>}
      <p className="statement-note">Net collected subtracts reversals. Charges appear on their due date, and waived charges are excluded. The current month includes activity through today.</p>
    </>}
  </section>;
}
