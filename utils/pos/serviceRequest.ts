import type { KeystoneContext } from "@keystone-6/core/types";
import { NOTIFICATION_PRODUCT, NOTIFICATION_TYPE } from "../../models/Notification/constants";
import { POS_PERMISSION, POS_SYSTEM_ROLE, sanitizePermissions } from "../../models/Pos/permissions";
import { getSessionUserId } from "../access/tenant";
import { notify } from "../notifications/notify";
import type { PosActor } from "./actor";
import { posPrisma, posRuleError, unwrap } from "./errors";
import { getServiceProvider } from "../servicePayments/provider";
import { clearServiceAccountCache, DEFAULT_SERVICE_ACCOUNT, loadServiceAccount, servicesAvailable, withCredentials } from "./servicePayments";

/**
 * The request a business sends to turn services and top-ups on, kept in its PosServiceAccount row:
 * asked (`requestedAt`) → Kadesh started the registration (`reviewStartedAt`) → activated
 * (`activatedAt`, set by `adminSavePosPortalAccess`). Two reads by key: the row and the user,
 * and once active one more for whether it can charge.
 */

export type ServiceRequestState = "none" | "requested" | "in_review" | "active" | "paused";

type RequestRow = {
  id: string;
  isActive: boolean;
  requestedAt: Date | null;
  requestName: string | null;
  requestEmail: string | null;
  reviewStartedAt: Date | null;
  activatedAt: Date | null;
};

const REQUEST_SELECT = {
  id: true,
  isActive: true,
  requestedAt: true,
  requestName: true,
  requestEmail: true,
  reviewStartedAt: true,
  activatedAt: true,
} as const;

const MAX_NAME = 120;

export function serviceRequestState(row: Omit<RequestRow, "id" | "requestName" | "requestEmail"> | null): ServiceRequestState {
  if (row?.activatedAt) return servicesAvailable(row) ? "active" : "paused";
  if (!row?.requestedAt) return "none";
  return row.reviewStartedAt ? "in_review" : "requested";
}

/** One space between words. Null when it is not a full name (at least two words). */
export function cleanFullName(value: string | null | undefined): string | null {
  const name = (value ?? "").trim().replace(/\s+/g, " ");
  return name.length <= MAX_NAME && name.split(" ").filter((word) => /\p{L}/u.test(word)).length >= 2 ? name : null;
}

async function loadRow(context: KeystoneContext, companyId: string): Promise<RequestRow | null> {
  return unwrap(await posPrisma(context).posServiceAccount.findUnique({ where: { key: companyId }, select: REQUEST_SELECT })) as RequestRow | null;
}

/** The person's account; a cashier's PIN without its own account uses the one signed in on the device. */
async function loadUser(context: KeystoneContext, actor: PosActor): Promise<{ name: string; email: string }> {
  const userId = actor.userId ?? getSessionUserId(context.session);
  if (!userId) return { name: "", email: "" };
  const user = unwrap(
    await posPrisma(context).user.findUnique({ where: { id: userId }, select: { name: true, lastName: true, secondLastName: true, email: true } }),
  ) as { name: string | null; lastName: string | null; secondLastName: string | null; email: string | null } | null;
  return {
    name: [user?.name, user?.lastName, user?.secondLastName].map((part) => part?.trim()).filter(Boolean).join(" "),
    email: user?.email?.trim() ?? "",
  };
}

/** Whether the register can really charge now: on, with a provider and the store's own credentials. */
export async function canChargeServices(context: KeystoneContext, companyId: string): Promise<boolean> {
  const account = await loadServiceAccount(context, companyId);
  return servicesAvailable(account) && !!getServiceProvider() && !!withCredentials(account);
}

function view(row: RequestRow | null, user: { name: string; email: string }, canCharge = false) {
  const asked = !!row?.requestedAt;
  return {
    state: serviceRequestState(row),
    requestedAt: row?.requestedAt?.toISOString() ?? null,
    reviewStartedAt: row?.reviewStartedAt?.toISOString() ?? null,
    activatedAt: row?.activatedAt?.toISOString() ?? null,
    fullName: (asked ? row?.requestName : null) ?? user.name,
    email: (asked ? row?.requestEmail : null) ?? user.email,
    canCharge,
  };
}

export async function readServiceRequest(context: KeystoneContext, actor: PosActor) {
  const [row, user] = await Promise.all([loadRow(context, actor.companyId), loadUser(context, actor)]);
  if (serviceRequestState(row) !== "active") return view(row, user);
  // The screen reads the app's context next: it must not get the answer cached before the activation.
  clearServiceAccountCache(actor.companyId);
  return view(row, user, await canChargeServices(context, actor.companyId));
}

/**
 * Saves the request with the email of the signed-in account. While it is still open, sending it
 * again corrects the name and keeps its date and progress.
 */
export async function saveServiceRequest(context: KeystoneContext, actor: PosActor, fullName: string) {
  const requestName = cleanFullName(fullName);
  if (!requestName) throw posRuleError("Escribe tu nombre completo: nombre y apellido.", "bad_name");
  const [current, user] = await Promise.all([loadRow(context, actor.companyId), loadUser(context, actor)]);
  if (current?.activatedAt) throw posRuleError("Servicios y recargas ya está activado en este negocio.", "already_active");
  if (!user.email) throw posRuleError("Tu cuenta no tiene correo. Escríbenos a soporte.", "no_email");

  const isNew = !current?.requestedAt;
  const data = { requestName, requestEmail: user.email, ...(isNew ? { requestedAt: new Date() } : {}) };
  const row = unwrap(
    await posPrisma(context).posServiceAccount.upsert({
      where: { key: actor.companyId },
      create: { key: actor.companyId, company: { connect: { id: actor.companyId } }, ...DEFAULT_SERVICE_ACCOUNT, ...data },
      update: data,
      select: REQUEST_SELECT,
    }),
  ) as RequestRow;
  clearServiceAccountCache(actor.companyId);
  return { request: view(row, user), isNew, accountId: row.id };
}

/**
 * Tells the platform admins in the bell, with the link to the company's Kadesh POS tab in Negocios.
 * Only for a new request, never for a corrected name. Never throws: call it without awaiting.
 * Two reads (company, admins) and one insert with a row per admin.
 */
export async function notifyServiceRequest(
  context: KeystoneContext,
  input: { companyId: string; accountId: string; fullName: string; email: string },
): Promise<void> {
  try {
    const company = unwrap(
      await posPrisma(context).saasCompany.findUnique({ where: { id: input.companyId }, select: { name: true } }),
    ) as { name: string | null } | null;
    await notify(context, {
      audience: "platform_admins",
      product: "saas",
      type: NOTIFICATION_TYPE.POS_SERVICES_REQUESTED,
      title: `${company?.name?.trim() || "Un negocio"} pidió activar servicios y recargas`,
      body: `${input.fullName} · ${input.email}`,
      entityType: "PosServiceAccount",
      entityId: input.accountId,
      url: `/panel/clientes/admin?${new URLSearchParams({ tab: "clientes", empresa: input.companyId, detalle: "pos" })}`,
    });
  } catch (error) {
    console.error("[pos] service request notice failed:", input.companyId, error);
  }
}

const MAX_NOTIFIED_STAFF = 50;

/**
 * Tells the store, in the POS bell, that Kadesh activated services: whoever sent the request and
 * everyone who manages services (owner and managers). It only says "you can charge" when that is
 * true. Never throws: call it without awaiting. Four reads and one insert with a row per person.
 */
export async function notifyServicesActivated(context: KeystoneContext, companyId: string): Promise<void> {
  try {
    const prisma = posPrisma(context);
    const [account, staff, canCharge] = await Promise.all([
      loadRow(context, companyId),
      prisma.posStaff
        .findMany({
          where: { companyId, isActive: true, userId: { not: null } },
          select: { userId: true, role: { select: { key: true, permissions: true } } },
          take: MAX_NOTIFIED_STAFF,
        })
        .then(unwrap) as Promise<Array<{ userId: string; role: { key: string | null; permissions: unknown } | null }>>,
      canChargeServices(context, companyId),
    ]);
    const requester = account?.requestEmail
      ? (unwrap(await prisma.user.findFirst({ where: { email: account.requestEmail, companyId }, select: { id: true } })) as { id: string } | null)
      : null;
    const managers = staff.filter(
      ({ role }) => role?.key === POS_SYSTEM_ROLE.OWNER || sanitizePermissions(role?.permissions).includes(POS_PERMISSION.SERVICES_MANAGE),
    );
    await notify(context, {
      audience: [...managers.map((row) => row.userId), ...(requester ? [requester.id] : [])],
      product: NOTIFICATION_PRODUCT.POS,
      type: NOTIFICATION_TYPE.POS_SERVICES_ACTIVATED,
      title: "Servicios y recargas ya está activo",
      body: canCharge
        ? "Ya puedes cobrar recibos, recargas y paquetes en tu caja."
        : "Tu negocio quedó dado de alta. Falta conectar el cobro en tu caja.",
      entityType: "PosServiceAccount",
      entityId: account?.id,
      url: "/panel/configuracion/servicios",
    });
  } catch (error) {
    console.error("[pos] services activated notice failed:", companyId, error);
  }
}
