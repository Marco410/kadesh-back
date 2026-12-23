import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_ACTIVITY } from "../../../../models/Pos/constants";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { logPosActivity } from "../../../../utils/pos/activity";
import { requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { readBusinessInfo } from "../../../../utils/pos/business";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { isValidCardNumber, isValidClabe } from "../../../../utils/pos/paymentMethods";

/**
 * Configuración → Métodos de pago (`settings.manage`): what the register offers and the account
 * customers transfer to. The activity log keeps who changed the account and its last 4 digits,
 * never the whole number. Queries: 1 to compare + 1 upsert + 2 to return.
 */

const typeDefs = `
  input PosPaymentMethodsInput {
    payCash: Boolean!
    "Card charged outside the POS, typed by hand."
    payCard: Boolean!
    "Card on the register's Mercado Pago terminal (only where one is assigned)."
    payCardTerminal: Boolean!
    payTransfer: Boolean!
    transferHolder: String
    transferBank: String
    "18 digits; spaces are ignored."
    transferClabe: String
    "15 or 16 digits; spaces are ignored."
    transferCard: String
  }
`;

const definition = `
  posSavePaymentMethods(input: PosPaymentMethodsInput!): PosBusinessInfo!
`;

const text = (value: unknown) => String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 100);
const digits = (value: unknown) => String(value ?? "").replace(/[\s-]/g, "");
const ending = (value: string) => (value ? `terminada en ${value.slice(-4)}` : "ninguna");

const resolver = {
  posSavePaymentMethods: async (_root: unknown, { input }: { input: any }, context: KeystoneContext) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.SETTINGS_MANAGE, "Tu rol no puede cambiar los métodos de pago.");
    await assertPosWritable(context, actor.companyId);

    const data = {
      payCash: !!input.payCash,
      payCard: !!input.payCard,
      payCardTerminal: !!input.payCardTerminal,
      payTransfer: !!input.payTransfer,
      transferHolder: text(input.transferHolder),
      transferBank: text(input.transferBank),
      transferClabe: digits(input.transferClabe),
      transferCard: digits(input.transferCard),
    };
    // The terminal alone is not enough: registers without one could not charge.
    if (!data.payCash && !data.payCard && !data.payTransfer) {
      throw posRuleError("Deja activo al menos efectivo, tarjeta o transferencia.", "no_methods");
    }
    if (data.transferClabe && !isValidClabe(data.transferClabe)) throw posRuleError("La CLABE no es válida. Revisa sus 18 dígitos.", "bad_clabe");
    if (data.transferCard && !isValidCardNumber(data.transferCard)) throw posRuleError("El número de tarjeta no es válido. Revísalo.", "bad_card");
    // Offering transfers without saying where to send the money leaves the cashier with nothing to show.
    if (data.payTransfer && !data.transferClabe && !data.transferCard) {
      throw posRuleError("Para aceptar transferencias escribe la CLABE o el número de tarjeta.", "missing_account");
    }
    if ((data.transferClabe || data.transferCard) && (!data.transferHolder || !data.transferBank)) {
      throw posRuleError("Escribe el banco y a nombre de quién está la cuenta.", "missing_account_data");
    }

    const prisma = posPrisma(context);
    const before = unwrap(
      await prisma.posBusinessSettings.findUnique({ where: { key: actor.companyId }, select: { transferClabe: true, transferCard: true } }),
    ) as { transferClabe: string; transferCard: string } | null;
    unwrap(
      await prisma.posBusinessSettings.upsert({
        where: { key: actor.companyId },
        create: { ...data, key: actor.companyId, company: { connect: { id: actor.companyId } } },
        update: data,
        select: { id: true },
      }),
    );

    const on = [
      data.payCash && "efectivo",
      data.payCard && "tarjeta",
      data.payCardTerminal && "terminal Mercado Pago",
      data.payTransfer && "transferencia",
    ].filter(Boolean);
    const changes = [
      (before?.transferClabe ?? "") !== data.transferClabe && `CLABE ${ending(data.transferClabe)}`,
      (before?.transferCard ?? "") !== data.transferCard && `tarjeta para transferencias ${ending(data.transferCard)}`,
    ].filter(Boolean);
    logPosActivity(context, actor, {
      action: POS_ACTIVITY.PAYMENT_METHODS_CHANGED,
      summary: `Cambió los métodos de pago: ${on.join(", ")}${changes.length ? `. Nueva cuenta: ${changes.join(", ")}` : ""}`,
      metadata: { payCash: data.payCash, payCard: data.payCard, payCardTerminal: data.payCardTerminal, payTransfer: data.payTransfer },
    });
    return readBusinessInfo(context, prisma, actor.companyId);
  },
};

export default { typeDefs, definition, resolver };
