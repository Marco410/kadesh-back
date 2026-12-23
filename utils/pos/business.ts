import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_DEFAULT_TAX_BPS, POS_VAT_MODE } from "../../models/Pos/constants";
import { unwrap } from "./errors";
import { PAYMENT_METHODS_SELECT, type PaymentMethodSettings } from "./paymentMethods";

/**
 * The business's look in the POS (`PosBusinessSettings` + the company's name and logo). Read with
 * `posContext` when the app opens, and returned by the mutations that change it.
 * Queries: 2, in parallel (settings, company).
 */

export const POS_BUSINESS_TYPEDEFS = `
  type PosBusinessInfo {
    name: String!
    logoUrl: String
    brandColor: String
    legalName: String
    taxId: String
    ticketShowLogo: Boolean!
    ticketShowLegal: Boolean!
    ticketShowAddress: Boolean!
    ticketShowPhone: Boolean!
    ticketQrLoyalty: Boolean!
    ticketQrUrl: String
    ticketQrLabel: String
    "itemized | included | none: whether the business charges VAT and the ticket breaks it down."
    vatMode: String!
    "VAT of new products, in basis points (1600 or 800)."
    defaultVatBps: Int!
    "Payment methods the register offers (fiado depends on the customer)."
    payCash: Boolean!
    payCard: Boolean!
    payCardTerminal: Boolean!
    payTransfer: Boolean!
    "Account customers transfer to; null while it is not set."
    transferHolder: String
    transferBank: String
    transferClabe: String
    transferCard: String
  }
`;

export const BUSINESS_SETTINGS_SELECT = {
  brandColor: true,
  legalName: true,
  taxId: true,
  ticketShowLogo: true,
  ticketShowLegal: true,
  ticketShowAddress: true,
  ticketShowPhone: true,
  ticketQrLoyalty: true,
  ticketQrUrl: true,
  ticketQrLabel: true,
  vatMode: true,
  defaultVatBps: true,
  ...PAYMENT_METHODS_SELECT,
  transferHolder: true,
  transferBank: true,
  transferClabe: true,
  transferCard: true,
} as const;

export const BRAND_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

type SettingsRow = PaymentMethodSettings & {
  brandColor: string | null;
  legalName: string;
  taxId: string;
  ticketShowLogo: boolean;
  ticketShowLegal: boolean;
  ticketShowAddress: boolean;
  ticketShowPhone: boolean;
  ticketQrLoyalty: boolean;
  ticketQrUrl: string;
  ticketQrLabel: string;
  vatMode: string;
  defaultVatBps: number;
  transferHolder: string;
  transferBank: string;
  transferClabe: string;
  transferCard: string;
};

export async function logoUrl(context: KeystoneContext, filename: string | null | undefined): Promise<string | null> {
  if (!filename) return null;
  try {
    return await context.files("s3_company_logo").getUrl(filename);
  } catch {
    return null;
  }
}

export function businessInfo(
  company: { name: string | null; logo_filename: string | null } | null,
  settings: SettingsRow | null,
  url: string | null,
) {
  return {
    name: company?.name || "Mi negocio",
    logoUrl: url,
    brandColor: settings?.brandColor && BRAND_COLOR_RE.test(settings.brandColor) ? settings.brandColor : null,
    legalName: settings?.legalName || null,
    taxId: settings?.taxId || null,
    ticketShowLogo: settings?.ticketShowLogo ?? true,
    ticketShowLegal: settings?.ticketShowLegal ?? false,
    ticketShowAddress: settings?.ticketShowAddress ?? true,
    ticketShowPhone: settings?.ticketShowPhone ?? true,
    ticketQrLoyalty: settings?.ticketQrLoyalty ?? true,
    ticketQrUrl: settings?.ticketQrUrl || null,
    ticketQrLabel: settings?.ticketQrLabel || null,
    vatMode: settings?.vatMode || POS_VAT_MODE.ITEMIZED,
    defaultVatBps: settings?.defaultVatBps ?? POS_DEFAULT_TAX_BPS,
    payCash: settings?.payCash ?? true,
    payCard: settings?.payCard ?? true,
    payCardTerminal: settings?.payCardTerminal ?? true,
    payTransfer: settings?.payTransfer ?? true,
    transferHolder: settings?.transferHolder || null,
    transferBank: settings?.transferBank || null,
    transferClabe: settings?.transferClabe || null,
    transferCard: settings?.transferCard || null,
  };
}

export async function readBusinessInfo(context: KeystoneContext, prisma: any, companyId: string) {
  const [company, settings] = await Promise.all([
    prisma.saasCompany.findUnique({ where: { id: companyId }, select: { name: true, logo_filename: true } }),
    prisma.posBusinessSettings.findUnique({ where: { key: companyId }, select: BUSINESS_SETTINGS_SELECT }),
  ]);
  const c = unwrap(company) as { name: string | null; logo_filename: string | null } | null;
  return businessInfo(c, unwrap(settings) as SettingsRow | null, await logoUrl(context, c?.logo_filename));
}

/** The VAT a new product gets when none is given (Configuración → Impuestos). Queries: 1. */
export async function defaultVatBps(prisma: any, companyId: string): Promise<number> {
  const row = unwrap(await prisma.posBusinessSettings.findUnique({ where: { key: companyId }, select: { defaultVatBps: true } })) as { defaultVatBps: number } | null;
  return row?.defaultVatBps ?? POS_DEFAULT_TAX_BPS;
}
