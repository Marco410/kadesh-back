import { list } from "@keystone-6/core";
import { checkbox, text } from "@keystone-6/core/fields";
import { posLedgerAccess } from "../../../utils/pos/access";
import { createdAtField, posCompanyField, updatedAtField } from "../fields";

/**
 * How the business looks in the POS: one per company (`key` = companyId), written only by
 * `posSaveBusinessSettings`. `brandColor` paints the app and the on-screen ticket (null = Kadesh
 * carmine); the rest says what the printed ticket carries. The logo is `SaasCompany.logo` (the
 * same one Negocios shows), set with `posSetBusinessLogo`. Header and footer stay per branch.
 */
export default list({
  access: posLedgerAccess,
  // The key already reads as plural; Keystone needs a different plural for its list query.
  graphql: { plural: "PosBusinessSettingsRecords" },
  ui: { label: "POS · Datos del negocio", listView: { initialColumns: ["company", "brandColor", "legalName", "taxId"] } },
  fields: {
    company: posCompanyField(),
    key: text({ isIndexed: "unique", validation: { isRequired: true } }),
    brandColor: text({ db: { isNullable: true } }),
    /** Razón social, as it goes on the ticket. */
    legalName: text(),
    /** RFC, uppercase. */
    taxId: text(),
    ticketShowLogo: checkbox({ defaultValue: true }),
    ticketShowLegal: checkbox({ defaultValue: false }),
    ticketShowAddress: checkbox({ defaultValue: true }),
    ticketShowPhone: checkbox({ defaultValue: true }),
    /** QR at the foot: the customer's loyalty card when the sale has one. */
    ticketQrLoyalty: checkbox({ defaultValue: true }),
    /** QR at the foot otherwise: a link of the business (WhatsApp, Facebook, website). */
    ticketQrUrl: text(),
    ticketQrLabel: text(),
    createdAt: createdAtField(),
    updatedAt: updatedAtField(),
  },
});
