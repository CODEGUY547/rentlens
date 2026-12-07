import { useState } from "react";
import { FileText, Printer } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { demoCharges, demoPayments } from "@/lib/demo-data";
import { currentMonthKey, formatRentPeriod, localDateISO } from "@/lib/product";
import type { ChargeRow, LandlordSettings, PaymentRow } from "@/lib/types";

type Charge = Pick<ChargeRow, "id" | "due_date" | "description" | "amount" | "status">;
type Payment = Pick<PaymentRow, "id" | "paid_at" | "amount" | "receipt_number" | "voided_at">;
type Records = { charges: Charge[]; payments: Payment[] };
type Entry = { id: string; date: string; label: string; amount: number; kind: "charge" | "payment" | "reversal" };

export async function readPages<T>(fetchPage: (start: number, end: number) => PromiseLike<{
  data: T[] | null;
  error: { message: string } | null;
}>) {
  const rows: T[] = [];
  const pageSize = 200;
  for (let start = 0; ; start += pageSize) {
    const { data, error } = await fetchPage(start, start + pageSize - 1);
    if (error || !data) throw new Error(error?.message ?? "No response");
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}

export function calculateStatement(records: Records, month: string, today: string, timezone: string) {
  const entries: Entry[] = records.charges
    .filter((charge) => charge.status !== "waived")
    .map((charge) => ({
      id: charge.id, date: charge.due_date, label: charge.description, kind: "charge",
      amount: Math.round(Number(charge.amount) * 100),
    }));

  for (const payment of records.payments) {
    const amount = Math.round(Number(payment.amount) * 100);
    const date = localDateISO(timezone, new Date(payment.paid_at));
    entries.push({ id: payment.id, date, label: `Payment · ${payment.receipt_number}`, amount: -amount, kind: "payment" });
    if (payment.voided_at) {
      const reversed = localDateISO(timezone, new Date(payment.voided_at));
      entries.push({
        id: `reversal-${payment.id}`, date: reversed < date ? date : reversed,
        label: `Reversal · ${payment.receipt_number}`, amount, kind: "reversal",
      });
    }
  }

  entries.sort((a, b) => a.date.localeCompare(b.date));
  const opening = entries.filter((entry) => entry.date.slice(0, 7) < month)
    .reduce((total, entry) => total + entry.amount, 0);
  let closing = opening;
  const rows = entries.filter((entry) => entry.date.startsWith(month) && entry.date <= today)
    .map((entry) => ({ ...entry, balance: closing += entry.amount }));

  return { opening, closing, rows };
}

export function TenantStatement({ tenantId, tenantName, unit, businessName, settings, preview }: {
  tenantId: string;
  tenantName: string;
  unit: string;
  businessName: string;
  settings: LandlordSettings;
  preview: boolean;
}) {
  const today = localDateISO(settings.timezone);
  const latestMonth = currentMonthKey(settings.timezone);
  const [month, setMonth] = useState(latestMonth);
  const [records, setRecords] = useState<Records>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const statement = records && calculateStatement(records, month, today, settings.timezone);
  const format = new Intl.NumberFormat("en-UG", { style: "currency", currency: settings.currency });
  const money = (amount: number) => format.format(amount / 100);

  async function loadStatement() {
    setLoading(true);
    setError(false);
    try {
      if (preview) {
        setRecords({
          charges: demoCharges.filter((charge) => charge.tenant_id === tenantId),
          payments: demoPayments.filter((payment) => payment.tenant_id === tenantId),
        });
        return;
      }
      const supabase = createClient();
      if (!supabase) throw new Error("Supabase unavailable");
      const [charges, payments] = await Promise.all([
        readPages<Charge>((start, end) => supabase.from("charges")
          .select("id,due_date,description,amount,status").eq("tenant_id", tenantId)
          .order("id").range(start, end)),
        readPages<Payment>((start, end) => supabase.from("payments")
          .select("id,paid_at,amount,receipt_number,voided_at").eq("tenant_id", tenantId)
          .order("id").range(start, end)),
      ]);
      setRecords({ charges, payments });
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  return <section className="tenant-statement" aria-labelledby="statement-heading">
    <div className="statement-toolbar">
      <h3 id="statement-heading"><FileText size={18} /> Monthly statement</h3>
      {!statement && <button type="button" className="secondary" disabled={loading} onClick={loadStatement}>
        {loading ? "Loading…" : error ? "Try again" : "View statement"}
      </button>}
      {statement && <div className="statement-actions">
        <input aria-label="Statement month" type="month" required max={latestMonth} value={month}
          onChange={(event) => {
            if (event.target.validity.valid) setMonth(event.target.value);
          }} />
        <button type="button" className="secondary" onClick={() => window.print()}><Printer size={16} /> Print / save PDF</button>
      </div>}
    </div>
    {error && <p role="alert">Couldn’t load the statement. Check your connection and try again.</p>}
    {statement && <div className="statement-document">
      <div className="statement-identity">
        <small>{businessName}{preview && " · Sample data"}</small>
        <h4>{tenantName}</h4>
        <p>{unit} · {formatRentPeriod(`${month}-01`)}</p>
      </div>
      <dl className="statement-balances">
        <div><dt>Opening balance</dt><dd>{money(statement.opening)}</dd></div>
        <div><dt>{month === latestMonth ? "Balance to date" : "Closing balance"}</dt><dd>{money(statement.closing)}</dd></div>
      </dl>
      {statement.rows.length ? <table className="statement-table">
        <thead><tr><th scope="col">Activity</th><th scope="col">Amount</th><th scope="col">Balance</th></tr></thead>
        <tbody>{statement.rows.map((entry) => <tr key={entry.id}>
          <th scope="row">{entry.label}<small>{entry.date}</small></th>
          <td>{money(entry.amount)}</td><td>{money(entry.balance)}</td>
        </tr>)}</tbody>
      </table> : <p>No statement activity this month.</p>}
      <p className="statement-note">Charges appear on their due date. Waived charges are excluded. Negative balances represent credit, so the statement can differ from the outstanding rent shown on the dashboard.</p>
    </div>}
  </section>;
}
