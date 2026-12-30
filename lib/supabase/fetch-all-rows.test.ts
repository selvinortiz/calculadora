import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { fetchAllRows } from "./fetch-all-rows";

/** A real Supabase client talking to a stand-in API that enforces `max_rows`. */
function cappedTable(total: number, maxRows: number) {
  const requests: URL[] = [];
  const client = createClient("http://supabase.test", "key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input) => {
        const url = new URL(String(input));
        requests.push(url);
        const offset = Number(url.searchParams.get("offset") || 0);
        const size = Math.min(Number(url.searchParams.get("limit") || total), maxRows, total - offset);
        const rows = Array.from({ length: size }, (_, index) => ({ id: offset + index }));
        return new Response(JSON.stringify(rows), {
          status: size < total ? 206 : 200,
          headers: { "Content-Type": "application/json", "Content-Range": `${size ? `${offset}-${offset + size - 1}` : "*"}/${total}` },
        });
      },
    },
  });
  return {
    requests,
    page: (from: number, to: number) => client.from("installments").select("id", { count: "exact" }).order("id").range(from, to),
  };
}

describe("fetchAllRows", () => {
  it.each([[0, 1_000], [999, 1_000], [1_000, 1_000], [2_345, 1_000], [2_345, 400]])("reads all %i rows under a cap of %i", async (total, cap) => {
    const { data, error } = await fetchAllRows(cappedTable(total, cap).page);
    expect(error).toBeNull();
    expect(data?.map((row) => row.id)).toEqual(Array.from({ length: total }, (_, index) => index));
  });

  it("needs only one request when everything fits", async () => {
    const table = cappedTable(60, 1_000);
    await fetchAllRows(table.page);
    expect(table.requests).toHaveLength(1);
  });

  it("stops at an explicit limit", async () => {
    const { data } = await fetchAllRows(cappedTable(5_000, 1_000).page, 2_500);
    expect(data).toHaveLength(2_500);
  });

  it("reports failures instead of returning partial data", async () => {
    let calls = 0;
    const result = await fetchAllRows(async () => ++calls === 1
      ? { data: [{ id: 1 }], error: null, count: 2 }
      : { data: null, error: { message: "timeout" }, count: null });
    expect(result).toEqual({ data: null, error: { message: "timeout" } });
    expect((await fetchAllRows(async () => ({ data: [], error: null, count: 2 }))).error).not.toBeNull();
  });
});
