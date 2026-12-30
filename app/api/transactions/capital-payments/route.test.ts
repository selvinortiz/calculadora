import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const LOAN = "00000000-5000-4000-8000-000000000001";
const KEY = "00000000-6000-4000-8000-000000000001";
const state = vi.hoisted(() => ({
  mustChangePassword: false,
  tables: {} as Record<string, unknown>,
  rpc: vi.fn(),
}));

vi.mock("@/lib/current-portal-session", () => ({
  getCurrentPortalSession: async () => ({ userId: "user", organizationId: "org", company: "Org", role: "operator", mustChangePassword: state.mustChangePassword }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ rpc: state.rpc }) }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    from: (table: string) => {
      const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: state.tables[table] ?? null, error: null }) };
      return query;
    },
  }),
}));

import { POST } from "./route";

const body = {
  idempotencyKey: KEY, loanId: LOAN, expectedLoanVersion: 1, transactionMode: "standalone", paymentNumber: 6, capitalPayment: 5_000,
  lastPaymentDate: "2026-06-30", transactionDate: "2026-07-05", nextPaymentDate: "2026-07-31", balanceSource: "calculated", statementCapital: null,
  paymentMethod: "Efectivo", paymentReference: "", receivedBy: "Ana", notes: "",
};

function post(overrides: Record<string, unknown> = {}, organizationId = "org") {
  return POST(new Request("http://localhost:3000/api/transactions/capital-payments", {
    method: "POST",
    headers: { origin: "http://localhost:3000", host: "localhost:3000", "sec-fetch-site": "same-origin", "x-organization-id": organizationId },
    body: JSON.stringify({ ...body, ...overrides }),
  }) as NextRequest);
}

describe("POST /api/transactions/capital-payments", () => {
  beforeEach(() => {
    state.mustChangePassword = false;
    state.rpc.mockReset();
    state.tables = {
      loans: { id: LOAN, version: 2, account_reference: "Lote 1", annual_rate: 7, current_schedule_version_id: "schedule-2" },
      transactions: { id: "transaction", loan_id: LOAN, document_number: "REC-000001", effective_date: "2026-07-05" },
      capital_payment_details: { transaction_mode: "standalone", payment_number: 6, last_payment_date: "2026-06-30", next_payment_date: "2026-07-31", balance_source: "calculated", capital_payment_cents: 500_000, current_capital_cents: 4_000_000 },
      schedule_versions: { id: "schedule-2" },
    };
  });

  it("returns the registered payment when a request is retried", async () => {
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: { transactionId: "transaction", loanId: LOAN, documentNumber: "REC-000001", loanVersion: 2, scheduleVersionId: "schedule-2", idempotentReplay: true } });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("does not present a changed amount as already registered", async () => {
    const response = await post({ capitalPayment: 6_000 });
    expect(response.status).toBe(409);
    expect((await response.json()).message).toContain("REC-000001");
  });

  it("still reports a genuine conflict", async () => {
    delete state.tables.transactions;
    const response = await post();
    expect(response.status).toBe(409);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("rejects a payment from a tab showing another organization", async () => {
    const response = await post({ expectedLoanVersion: 2 }, "other-org");
    expect(response.status).toBe(409);
    expect((await response.json()).message).toContain("organización");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("requires the temporary password to be changed first", async () => {
    state.mustChangePassword = true;
    const response = await post();
    expect(response.status).toBe(403);
    expect((await response.json()).message).toContain("contraseña temporal");
  });
});
