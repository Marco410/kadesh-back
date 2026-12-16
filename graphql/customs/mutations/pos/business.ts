import { Readable } from "stream";
import type { KeystoneContext } from "@keystone-6/core/types";
import { logPosActivity } from "../../../../utils/pos/activity";
import { POS_ACTIVITY } from "../../../../models/Pos/constants";
import { POS_BUSINESS_LOGO_MAX_BYTES } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { BRAND_COLOR_RE, readBusinessInfo } from "../../../../utils/pos/business";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { imageExtension, readCapped, type FileUpload } from "../../../../utils/pos/upload";

/**
 * The business's look in the POS (`settings.manage`):
 * - posSaveBusinessSettings: brand color, razón social, RFC and what the ticket carries.
 *   Queries: 1 upsert + 2 to return it.
 * - posSetBusinessLogo: puts, replaces or removes `SaasCompany.logo` (the same logo Negocios
 *   shows). Read with a 1 MB cap before anything is stored; jpg, png or webp. Queries: 2 + 2.
 */

const typeDefs = `
  input PosBusinessSettingsInput {
    "Null: the Kadesh carmine."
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
  }
`;

const definition = `
  posSaveBusinessSettings(input: PosBusinessSettingsInput!): PosBusinessInfo!
  posSetBusinessLogo(image: Upload): PosBusinessInfo!
`;

/** RFC: 3 (empresa) or 4 (persona física) letters, 6 digits of date, 3 of homoclave. */
const RFC_RE = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;

function cleanUrl(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return "";
  const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw posRuleError("La liga del QR no es válida.", "bad_url");
  }
  if (!/^https?:$/.test(url.protocol) || !url.hostname.includes(".") || withScheme.length > 300) {
    throw posRuleError("La liga del QR no es válida.", "bad_url");
  }
  return url.toString();
}

const resolver = {
  posSaveBusinessSettings: async (_root: unknown, { input }: { input: any }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SETTINGS_MANAGE, "Tu rol no puede cambiar los datos del negocio.");
    await assertPosWritable(context, actor.companyId);

    const brandColor = input.brandColor ? String(input.brandColor) : null;
    if (brandColor && !BRAND_COLOR_RE.test(brandColor)) throw posRuleError("El color no es válido.", "bad_color");
    const legalName = String(input.legalName ?? "").trim().slice(0, 150);
    const taxId = String(input.taxId ?? "").trim().toUpperCase().replace(/[\s-]/g, "");
    if (taxId && !RFC_RE.test(taxId)) throw posRuleError("El RFC no es válido (12 o 13 caracteres).", "bad_rfc");
    const ticketQrUrl = cleanUrl(input.ticketQrUrl);
    const ticketQrLabel = String(input.ticketQrLabel ?? "").trim().slice(0, 60);

    const data = {
      brandColor: brandColor ? brandColor.toUpperCase() : null,
      legalName,
      taxId,
      ticketShowLogo: !!input.ticketShowLogo,
      ticketShowLegal: !!input.ticketShowLegal,
      ticketShowAddress: !!input.ticketShowAddress,
      ticketShowPhone: !!input.ticketShowPhone,
      ticketQrLoyalty: !!input.ticketQrLoyalty,
      ticketQrUrl,
      ticketQrLabel,
    };
    const prisma = posPrisma(context);
    unwrap(
      await prisma.posBusinessSettings.upsert({
        where: { key: actor.companyId },
        create: { ...data, key: actor.companyId, company: { connect: { id: actor.companyId } } },
        update: data,
        select: { id: true },
      }),
    );
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.BUSINESS_CHANGED,
      summary: "Cambió los datos del negocio y del ticket (Mi negocio)",
      metadata: { brandColor: data.brandColor, legalName, taxId },
    });
    return readBusinessInfo(context, prisma, actor.companyId);
  },

  posSetBusinessLogo: async (_root: unknown, args: { image?: Promise<FileUpload> | null }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SETTINGS_MANAGE, "Tu rol no puede cambiar los datos del negocio.");
    await assertPosWritable(context, actor.companyId);
    const prisma = posPrisma(context);
    const company = unwrap(
      await prisma.saasCompany.findUnique({ where: { id: actor.companyId }, select: { id: true, logo_filename: true } }),
    ) as { id: string; logo_filename: string | null } | null;
    if (!company) throw posRuleError("No encontramos el negocio.", "no_company");

    const files = context.files("s3_company_logo");
    let stored: { filename: string; filesize: number } | null = null;
    if (args.image) {
      const upload = await args.image;
      const buffer = await readCapped(upload, POS_BUSINESS_LOGO_MAX_BYTES, "El logo pesa más de 1 MB. Usa uno más ligero.");
      const extension = imageExtension(buffer, "El logo debe ser JPG, PNG o WebP.");
      stored = await files.getDataFromStream(Readable.from(buffer), `logo.${extension}`);
    }

    const updated = await prisma.saasCompany.update({
      where: { id: company.id },
      data: { logo_filename: stored?.filename ?? null, logo_filesize: stored?.filesize ?? null },
      select: { id: true },
    });
    if (updated instanceof Error) {
      if (stored) await files.deleteAtSource(stored.filename).catch(() => null);
      throw updated;
    }
    if (company.logo_filename) {
      await files
        .deleteAtSource(company.logo_filename)
        .catch((error: unknown) => console.error("[pos] could not delete the previous logo:", company.id, error));
    }
    logPosActivity(context, actor, { action: POS_ACTIVITY.BUSINESS_CHANGED, summary: stored ? "Cambió el logo del negocio" : "Quitó el logo del negocio" });
    return readBusinessInfo(context, prisma, actor.companyId);
  },
};

export default { typeDefs, definition, resolver };
