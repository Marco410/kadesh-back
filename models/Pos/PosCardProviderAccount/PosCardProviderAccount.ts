import { list } from "@keystone-6/core";
import { integer, relationship, select, text, timestamp } from "@keystone-6/core/fields";
import { posPlatformOnlyAccess } from "../../../utils/pos/access";
import { POS_CARD_ACCOUNT_STATUS, POS_CARD_ACCOUNT_STATUS_OPTIONS, POS_CARD_PROVIDER, POS_CARD_PROVIDER_OPTIONS, POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField, updatedAtField } from "../fields";

/**
 * The Mercado Pago account a business connected with OAuth, to charge cards on its own Point
 * terminals. One per business (`key` = company id). The money goes straight to the store's
 * Mercado Pago account: Kadesh never receives it.
 *
 * Tokens are stored encrypted (AES-256-GCM, utils/helpers/encryption.ts) and never leave the back.
 * The access token lasts 180 days; it is renewed before calling Mercado Pago when fewer than 15
 * days remain (utils/cardPayments/tokens.ts). `tokenVersion` goes up with each renewal, so two
 * requests renewing at once cannot both use the single-use refresh token.
 *
 * `oauthState`/`oauthVerifier` hold a "Conectar" in progress (PKCE) for 15 minutes.
 * Written only by the POS mutations, the OAuth callback and the webhook.
 */
export default list({
  access: posPlatformOnlyAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: {
    label: "POS · Cobro con tarjeta (cuentas)",
    labelField: "key",
    listView: { initialColumns: ["company", "provider", "status", "providerUserId", "tokenExpiresAt"] },
  },
  fields: {
    company: posCompanyField(),
    key: text({ isIndexed: "unique", validation: { isRequired: true } }),
    provider: select({ type: "string", options: POS_CARD_PROVIDER_OPTIONS, defaultValue: POS_CARD_PROVIDER.MERCADOPAGO, validation: { isRequired: true } }),
    status: select({ type: "string", options: POS_CARD_ACCOUNT_STATUS_OPTIONS, defaultValue: POS_CARD_ACCOUNT_STATUS.DISCONNECTED, validation: { isRequired: true } }),
    /** Mercado Pago's user id of the store: webhooks name the account by it. */
    providerUserId: text({ isIndexed: true, db: { isNullable: true } }),
    /** The Mercado Pago account's e-mail or nickname, shown to the owner. */
    accountLabel: text({ db: { isNullable: true } }),
    liveMode: select({ type: "string", options: [{ label: "Producción", value: "live" }, { label: "Prueba", value: "test" }], defaultValue: "live" }),
    accessTokenEnc: text({ db: { isNullable: true }, ui: { itemView: { fieldMode: "hidden" }, listView: { fieldMode: "hidden" } }, graphql: { omit: true } }),
    refreshTokenEnc: text({ db: { isNullable: true }, ui: { itemView: { fieldMode: "hidden" }, listView: { fieldMode: "hidden" } }, graphql: { omit: true } }),
    tokenExpiresAt: timestamp({ db: { isNullable: true } }),
    tokenVersion: integer({ defaultValue: 0, validation: { isRequired: true } }),
    scope: text({ db: { isNullable: true } }),
    oauthState: text({ isIndexed: "unique", db: { isNullable: true }, graphql: { omit: true } }),
    oauthVerifierEnc: text({ db: { isNullable: true }, graphql: { omit: true } }),
    oauthStateExpiresAt: timestamp({ db: { isNullable: true }, graphql: { omit: true } }),
    /** Why it disconnected (a refused token), shown in the panel. */
    lastError: text({ db: { isNullable: true } }),
    connectedAt: timestamp({ db: { isNullable: true } }),
    connectedBy: relationship({ ref: "PosStaff", many: false }),
    createdAt: createdAtField(),
    updatedAt: updatedAtField(),
  },
});
