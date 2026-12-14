import { POS_CATALOG_TYPEDEFS } from "../../../../utils/pos/catalog";
import { POS_SHIFT_SUMMARY_TYPEDEFS } from "../../../../utils/pos/shifts";
import { POS_TICKET_TYPEDEFS } from "../../../../utils/pos/tickets";
import activate from "./activate";
import staff from "./staff";
import shifts from "./shifts";
import checkout from "./checkout";
import cancelSale from "./cancelSale";
import stock from "./stock";
import products from "./products";
import billing from "./billing";

/**
 * Kadesh POS, write side. See models/Pos/README.md.
 * The types shared by POS queries and mutations (ticket, catalog item, shift summary) are
 * declared here, once.
 */
const modules = [activate, staff, shifts, checkout, cancelSale, stock, products, billing];

const posMutations = {
  typeDefs: `
    ${POS_TICKET_TYPEDEFS}
    ${POS_CATALOG_TYPEDEFS}
    ${POS_SHIFT_SUMMARY_TYPEDEFS}
    ${modules.map((m) => m.typeDefs).join("\n")}
  `,
  definition: modules.map((m) => m.definition).join("\n"),
  resolver: Object.assign({}, ...modules.map((m) => m.resolver)),
};

export default posMutations;
