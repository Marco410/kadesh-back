import { list } from "@keystone-6/core";
import { checkbox, integer, select, text } from "@keystone-6/core/fields";
import { POS_DEFAULT_TAX_BPS, POS_VAT_MODE, POS_VAT_MODE_OPTIONS } from "../constants";
import { posLedgerAccess } from "../../../utils/pos/access";
import { createdAtField, posCompanyField, updatedAtField } from "../fields";

/**
 * How the business looks in the POS: one per company (`key` = companyId), written only by
 * `posSaveBusinessSettings`. `brandColor` paints the app and the on-screen ticket (null = Kadesh
 * carmine); the rest says what the printed ticket carries. The logo is `SaasCompany.logo` (the
 * same one Negocios shows), set with `posSetBusinessLogo`. Header and footer stay per branch.
 * Taxes (`vatMode`, `defaultVatBps`) are written by `posSaveTaxSettings`; payment methods
 * (`pay*`, `transfer*`) by `posSavePaymentMethods`.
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
    /** itemized | included | none: see POS_VAT_MODE. */
    vatMode: select({ type: "string", options: POS_VAT_MODE_OPTIONS, defaultValue: POS_VAT_MODE.ITEMIZED, validation: { isRequired: true } }),
    /** VAT of new products and imports, in basis points: 1600 or 800. */
    defaultVatBps: integer({ defaultValue: POS_DEFAULT_TAX_BPS, validation: { isRequired: true } }),
    /** What the register offers. Fiado depends on the customer, not on this. */
    payCash: checkbox({ defaultValue: true }),
    /** Card charged outside the POS, typed by hand. */
    payCard: checkbox({ defaultValue: true }),
    /** Card on the register's Mercado Pago terminal, where one is assigned. */
    payCardTerminal: checkbox({ defaultValue: true }),
    payTransfer: checkbox({ defaultValue: true }),
    /** Account the cashier shows to a customer who pays by transfer. Digits only. */
    transferHolder: text(),
    transferBank: text(),
    transferClabe: text(),
    transferCard: text(),
    createdAt: createdAtField(),
    updatedAt: updatedAtField(),
  },
});
