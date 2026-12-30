import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import Decimal from "decimal.js";
import { calculatePaymentSchedule, calculateSimpleInterestQuote } from "@/lib/finance";
import { CALCULATION_VERSION, DOCUMENT_SNAPSHOT_VERSION, centsToMoney, moneyToCents, persistSchedule, type MutationResult, type PostCapitalPaymentCommand, type PostedTransaction } from "@/lib/domain";
import { isForAnotherOrganization, ORGANIZATION_CHANGED_MESSAGE } from "@/lib/active-organization";
import { getCurrentPortalSession } from "@/lib/current-portal-session";
import { isIsoDate, isRecord, isSameOrigin, isUuid, mapDatabaseMutationError, mutationError, PASSWORD_CHANGE_REQUIRED_MESSAGE } from "@/lib/mutation-response";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return mutationError("forbidden", "Solicitud no permitida.");
  const session = await getCurrentPortalSession();
  const supabase = await createSupabaseServerClient();
  const admin = createSupabaseAdminClient();
  if (!supabase || !admin) return mutationError("unavailable", "El servicio no está disponible.");
  if (!session) return mutationError("unauthorized", "Inicia sesión nuevamente.");
  if (session.mustChangePassword) return mutationError("forbidden", PASSWORD_CHANGE_REQUIRED_MESSAGE);
  if (isForAnotherOrganization(request, session)) return mutationError("conflict", ORGANIZATION_CHANGED_MESSAGE);
  let body: unknown;
  try { body = await request.json(); } catch { return mutationError("validation", "Datos inválidos."); }
  if (!isRecord(body) || !isUuid(body.idempotencyKey) || !isUuid(body.loanId)) return mutationError("validation", "Selecciona un financiamiento registrado.");
  if (body.replacesTransactionId && session.role !== "owner") return mutationError("forbidden", "Solo el propietario puede registrar reemplazos.");
  const paymentNumber = Number(body.paymentNumber), expectedLoanVersion = Number(body.expectedLoanVersion), capitalPayment = Number(body.capitalPayment);
  const transactionMode = body.transactionMode === "combined" ? "combined" : body.transactionMode === "standalone" ? "standalone" : null;
  const balanceSource = body.balanceSource === "statement" ? "statement" : body.balanceSource === "calculated" ? "calculated" : null;
  if (!Number.isInteger(paymentNumber) || paymentNumber < 1 || !Number.isInteger(expectedLoanVersion) || !Number.isFinite(capitalPayment) || capitalPayment <= 0 || !transactionMode || !balanceSource || !isIsoDate(body.transactionDate) || !isIsoDate(body.nextPaymentDate) || body.nextPaymentDate <= body.transactionDate || (body.lastPaymentDate !== null && (!isIsoDate(body.lastPaymentDate) || body.lastPaymentDate > body.transactionDate))) return mutationError("validation", "Revisa las fechas y los datos del abono.");
  if (!validText(body.paymentMethod, 80) || !validText(body.paymentReference, 120) || !validText(body.receivedBy, 80) || !validText(body.notes, 1000)) return mutationError("validation", "Uno de los textos supera la longitud permitida.");

  const { data: loan } = await supabase.from("loans").select("id,customer_id,account_reference,annual_rate,version,current_schedule_version_id,customers!loans_customer_id_fkey(name)").eq("id", body.loanId).eq("organization_id", session.organizationId).eq("status", "active").maybeSingle();
  if (!loan || !loan.current_schedule_version_id) return mutationError("validation", "El financiamiento ya no está activo.");
  if (loan.version !== expectedLoanVersion) {
    // Posting bumps the loan version, so a retry whose first response was lost
    // arrives here with the old version even though its payment was registered.
    const replay = await findRegisteredPayment(supabase, session.organizationId, body.idempotencyKey);
    if (replay === "unavailable") return mutationError("unavailable", "No fue posible comprobar el registro. Intenta de nuevo.");
    if (!replay || replay.loanId !== loan.id) return mutationError("conflict", "El financiamiento cambió en otra sesión. Recarga e intenta de nuevo.");
    const sameRequest = replay.paymentNumber === paymentNumber
      && replay.capitalPaymentCents === moneyToCents(capitalPayment)
      && replay.transactionDate === body.transactionDate
      && replay.nextPaymentDate === body.nextPaymentDate
      && replay.lastPaymentDate === body.lastPaymentDate
      && replay.transactionMode === transactionMode
      && replay.balanceSource === balanceSource
      && (balanceSource !== "statement" || replay.currentCapitalCents === toCentsOrNull(body.statementCapital));
    if (!sameRequest) return mutationError("conflict", `El abono ${replay.documentNumber} ya se registró con otros datos. Revisa el financiamiento antes de continuar.`);
    return NextResponse.json<MutationResult<PostedTransaction>>({ ok: true, data: {
      transactionId: replay.transactionId, loanId: loan.id, documentNumber: replay.documentNumber,
      loanVersion: loan.version, scheduleVersionId: replay.scheduleVersionId, idempotentReplay: true,
    } }, { headers: { "Cache-Control": "no-store" } });
  }
  const replacesTransactionId = await validateReplacement(supabase, body.replacesTransactionId, session.organizationId, loan.id);
  if (replacesTransactionId === false) return mutationError("validation", "El registro reemplazado debe ser un abono anulado de este financiamiento.");
  const { data: schedule } = await supabase.from("schedule_versions").select("id,principal_cents,remaining_months,regular_payment_cents,first_payment_number").eq("id", loan.current_schedule_version_id).eq("status", "active").maybeSingle();
  const { data: installments } = await supabase.from("installments").select("payment_number,payment_cents,interest_cents,remaining_principal_cents").eq("schedule_version_id", loan.current_schedule_version_id).order("payment_number");
  const appliedRow = installments?.find((row) => row.payment_number === paymentNumber);
  const futureRows = installments?.filter((row) => row.payment_number > paymentNumber) || [];
  if (!schedule || !appliedRow || futureRows.length === 0) return mutationError("validation", "La cuota indicada no pertenece al plan vigente o no deja cuotas futuras.");

  const statementCapital = Number(body.statementCapital);
  const currentCapital = balanceSource === "statement" ? statementCapital : centsToMoney(appliedRow.remaining_principal_cents);
  if (!Number.isFinite(currentCapital) || currentCapital < 0 || (balanceSource === "statement" && moneyToCents(currentCapital) > schedule.principal_cents)) return mutationError("validation", "Revisa el capital pendiente del estado de cuenta.");
  if (new Decimal(capitalPayment).greaterThan(currentCapital)) return mutationError("validation", "El abono no puede superar el capital pendiente.");
  const newCapital = new Decimal(currentCapital).minus(capitalPayment).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
  const remainingMonths = futureRows.length;
  const quote = calculateSimpleInterestQuote(newCapital, Number(loan.annual_rate), remainingMonths);
  const rows = calculatePaymentSchedule({ principal: quote.principal, interestTotal: quote.interestTotal, months: remainingMonths, firstDueDate: body.nextPaymentDate, firstPaymentNumber: paymentNumber + 1 });
  const originalFutureInterestCents = futureRows.reduce((sum, row) => sum + row.interest_cents, 0);
  const customerValue = loan.customers as unknown;
  const customer = (Array.isArray(customerValue) ? customerValue[0] : customerValue) as { name?: string } | null;
  const details = { transactionMode, paymentNumber, transactionDate: body.transactionDate, lastPaymentDate: body.lastPaymentDate, nextPaymentDate: body.nextPaymentDate, balanceSource, capitalPayment, currentCapital, newCapital, originalFutureInterest: centsToMoney(originalFutureInterestCents), newFutureInterest: quote.interestTotal, newScheduledBalance: quote.total, regularPayment: centsToMoney(appliedRow.payment_cents) };
  const paymentMethod = requiredText(body.paymentMethod, 80);
  const receivedBy = requiredText(body.receivedBy, 80);
  if (!paymentMethod || !receivedBy) return mutationError("validation", "Indica la forma de pago y quién recibe.");
  const command: PostCapitalPaymentCommand = {
    idempotencyKey: body.idempotencyKey, organizationId: session.organizationId, loanId: loan.id, expectedLoanVersion,
    transactionMode, paymentNumber, transactionDate: body.transactionDate, lastPaymentDate: body.lastPaymentDate, nextPaymentDate: body.nextPaymentDate, balanceSource,
    capitalPaymentCents: moneyToCents(capitalPayment), regularPaymentCents: moneyToCents(centsToMoney(appliedRow.payment_cents)),
    currentCapitalCents: moneyToCents(currentCapital), newCapitalCents: moneyToCents(newCapital), originalFutureInterestCents: moneyToCents(centsToMoney(originalFutureInterestCents)),
    newFutureInterestCents: moneyToCents(quote.interestTotal), newScheduledBalanceCents: moneyToCents(quote.total), newMonthlyPaymentCents: moneyToCents(quote.monthly), newFinalPaymentCents: moneyToCents(quote.finalPayment), remainingMonths,
    schedule: persistSchedule(rows), paymentMethod, paymentReference: text(body.paymentReference, 120), receivedBy, notes: text(body.notes, 1000),
    snapshot: { version: DOCUMENT_SNAPSHOT_VERSION, calculationVersion: CALCULATION_VERSION, documentKind: "capital_payment_record", issuedAt: `${body.transactionDate}T00:00:00.000Z`, organizationName: session.company, customerName: customer?.name || "Cliente", accountReference: loan.account_reference, payload: { details: { ...details, paymentMethod, paymentReference: text(body.paymentReference, 120), receivedBy, notes: text(body.notes, 1000) }, revisedQuote: quote, revisedSchedule: rows, notice: "Las cuotas ordinarias se administran por separado." } },
    ...(replacesTransactionId ? { replacesTransactionId } : {}),
  };
  const { data, error } = await admin.rpc("server_post_capital_payment", { actor_id: session.userId, command });
  if (error) return mapDatabaseMutationError(error);
  return NextResponse.json<MutationResult<PostedTransaction>>({ ok: true, data: data as PostedTransaction }, { headers: { "Cache-Control": "no-store" } });
}
function text(value: unknown, max: number) { const result = typeof value === "string" ? value.trim() : ""; if (result.length > max) throw new RangeError("text_too_long"); return result; }
function validText(value: unknown, max: number) { return typeof value !== "string" || value.trim().length <= max; }
function requiredText(value: unknown, max: number) { const result = text(value, max); return result || null; }
function toCentsOrNull(value: unknown) { try { return moneyToCents(Number(value)); } catch { return null; } }
async function findRegisteredPayment(supabase: NonNullable<Awaited<ReturnType<typeof createSupabaseServerClient>>>, organizationId: string, idempotencyKey: string) {
  const { data: transaction, error } = await supabase.from("transactions").select("id,loan_id,document_number,effective_date").eq("organization_id", organizationId).eq("idempotency_key", idempotencyKey).eq("type", "capital_payment").eq("status", "posted").maybeSingle();
  if (error) return "unavailable" as const;
  if (!transaction) return null;
  const [detailsResult, scheduleResult] = await Promise.all([
    supabase.from("capital_payment_details").select("transaction_mode,payment_number,last_payment_date,next_payment_date,balance_source,capital_payment_cents,current_capital_cents").eq("transaction_id", transaction.id).maybeSingle(),
    supabase.from("schedule_versions").select("id").eq("source_transaction_id", transaction.id).maybeSingle(),
  ]);
  const details = detailsResult.data;
  if (detailsResult.error || scheduleResult.error || !details || !scheduleResult.data) return "unavailable" as const;
  return {
    transactionId: transaction.id, loanId: transaction.loan_id, documentNumber: transaction.document_number, transactionDate: transaction.effective_date,
    scheduleVersionId: scheduleResult.data.id, transactionMode: details.transaction_mode, paymentNumber: details.payment_number, lastPaymentDate: details.last_payment_date,
    nextPaymentDate: details.next_payment_date, balanceSource: details.balance_source, capitalPaymentCents: details.capital_payment_cents, currentCapitalCents: details.current_capital_cents,
  };
}
async function validateReplacement(supabase: NonNullable<Awaited<ReturnType<typeof createSupabaseServerClient>>>, value: unknown, organizationId: string, loanId: string): Promise<string | null | false> {
  if (value === undefined || value === null || value === "") return null;
  if (!isUuid(value)) return false;
  const { data } = await supabase.from("transactions").select("id").eq("id", value).eq("organization_id", organizationId).eq("loan_id", loanId).eq("type", "capital_payment").eq("status", "voided").maybeSingle();
  return data?.id || false;
}
