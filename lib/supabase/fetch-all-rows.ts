const PAGE_SIZE = 1_000;

type Page<Row> = {
  data: Row[] | null;
  error: { message: string } | null;
  count: number | null;
};

/**
 * Reads every matching row. Supabase silently caps each response (`max_rows`,
 * 1,000 by default), so a single select is not enough for growing tables.
 *
 * `fetchPage` must request `{ count: "exact" }` and use a unique sort order. The
 * next page starts after the rows actually received, so a lower cap also works.
 */
export async function fetchAllRows<Row>(
  fetchPage: (from: number, to: number) => PromiseLike<Page<Row>>,
  limit = Number.POSITIVE_INFINITY,
): Promise<{ data: Row[]; error: null } | { data: null; error: { message: string } }> {
  const rows: Row[] = [];
  while (rows.length < limit) {
    const { data, error, count } = await fetchPage(
      rows.length,
      Math.min(rows.length + PAGE_SIZE, limit) - 1,
    );
    if (error) return { data: null, error };
    if (count === null) return { data: null, error: { message: "row_count_unavailable" } };
    rows.push(...(data || []));
    if (rows.length >= count) break;
    if (!data?.length) return { data: null, error: { message: "incomplete_result" } };
  }
  return { data: rows, error: null };
}
