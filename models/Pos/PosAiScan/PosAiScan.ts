import { list } from "@keystone-6/core";
import { integer, json, relationship, select, text, timestamp } from "@keystone-6/core/fields";
import { posPlatformOnlyAccess } from "../../../utils/pos/access";
import { POS_AI_SCAN_KIND_OPTIONS, POS_AI_SCAN_STATUS, POS_AI_SCAN_STATUS_OPTIONS, POS_MAX_TAKE } from "../constants";
import { createdAtField, posCompanyField, prismaBlock, updatedAtField } from "../fields";

/**
 * A photo read by Kadesh AI (a shelf or a supplier receipt) and the lines it proposed. Nothing
 * reaches the catalog or the stock until someone reviews it and applies it (`posApplyAiScan`).
 * The photo itself is not kept. Written only by the POS mutations.
 */
export default list({
  // The POS reads it through custom queries (role rules applied); the generated API is Kadesh-only.
  access: posPlatformOnlyAccess,
  graphql: { maxTake: POS_MAX_TAKE },
  ui: { label: "POS · Escaneos con IA", listView: { initialColumns: ["createdAt", "kind", "status", "lineCount", "creditsCharged"] } },
  db: {
    extendPrismaSchema: prismaBlock("@@index([companyId, createdAt])"),
  },
  fields: {
    company: posCompanyField(),
    branch: relationship({ ref: "PosBranch", many: false }),
    staff: relationship({ ref: "PosStaff", many: false }),
    kind: select({ type: "string", options: POS_AI_SCAN_KIND_OPTIONS, validation: { isRequired: true } }),
    status: select({
      type: "string",
      options: POS_AI_SCAN_STATUS_OPTIONS,
      defaultValue: POS_AI_SCAN_STATUS.REVIEW,
      validation: { isRequired: true },
    }),
    /** Proposed lines (at most POS_AI_SCAN_MAX_LINES), already matched against the catalog. */
    lines: json(),
    lineCount: integer({ defaultValue: 0 }),
    /** From a receipt: who sold it, its folio and date, as the AI read them. */
    supplier: text(),
    folio: text(),
    receiptDate: text(),
    receiptTotalCents: integer(),
    /** What the AI said about the photo when it could not read part of it. */
    aiNote: text(),
    creditsCharged: integer({ defaultValue: 0 }),
    appliedAt: timestamp(),
    appliedBy: relationship({ ref: "PosStaff", many: false }),
    createdAt: createdAtField(),
    updatedAt: updatedAtField(),
  },
});
