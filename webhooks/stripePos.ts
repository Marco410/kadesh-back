import type { KeystoneContext } from "@keystone-6/core/types";
import { ACTIVITY_SOURCE } from "../models/ActivityEvent/constants";
import {
  applyPosSubscription,
  findPosAppRow,
  findPosAppRowBySubscription,
  recordPosInvoice,
  retrieveSubscription,
} from "../utils/pos/billing";

/**
 * Stripe events of a Kadesh POS subscription (its id is on a `SaasCompanyApp` row). Each handler
 * returns `true` when the event was the POS's, so `webhooks/stripe.ts` stops there and the
 * Negocios handlers never see it. Idempotent: payments are keyed by invoice, state only writes
 * when it changes.
 *
 * Queries: 1 (find the row) for events of other products; 2–4 for POS events.
 */

type AnyObject = Record<string, any>;

function eventDate(event: AnyObject): Date {
  return typeof event.created === "number" ? new Date(event.created * 1000) : new Date();
}

/** `invoice.paid` / `invoice.payment_failed`. The state comes from the subscription itself. */
export async function handlePosInvoice(
  context: KeystoneContext,
  event: AnyObject,
  stripeSubscriptionId: string | null,
): Promise<boolean> {
  const row = await findPosAppRowBySubscription(context, stripeSubscriptionId);
  if (!row || !stripeSubscriptionId) return false;
  const invoice = event.data?.object as AnyObject;
  const failed = event.type === "invoice.payment_failed";
  const occurredAt = eventDate(event);
  const subscription = await retrieveSubscription(stripeSubscriptionId);
  await applyPosSubscription(context, row, subscription, { source: ACTIVITY_SOURCE.WEBHOOK, occurredAt, reason: event.type });
  // Recorded with the row as it is now: a plan change's charge belongs to the new plan.
  const fresh = (row.companyId ? await findPosAppRow(context, row.companyId) : null) ?? row;
  await recordPosInvoice(context, fresh, invoice, { failed, source: ACTIVITY_SOURCE.WEBHOOK, occurredAt });
  return true;
}

/** `customer.subscription.updated` / `.deleted`. */
export async function handlePosSubscriptionChange(context: KeystoneContext, event: AnyObject): Promise<boolean> {
  const subscription = event.data?.object as AnyObject;
  const row = await findPosAppRowBySubscription(context, subscription?.id ?? null);
  if (!row) return false;
  await applyPosSubscription(context, row, subscription, {
    source: ACTIVITY_SOURCE.WEBHOOK,
    occurredAt: eventDate(event),
    reason: event.type,
    deleted: event.type === "customer.subscription.deleted",
  });
  return true;
}
