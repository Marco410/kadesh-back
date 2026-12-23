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
import productImage from "./productImage";
import customers from "./customers";
import loyalty from "./loyalty";
import aiScan from "./aiScan";
import business from "./business";
import quickKeys from "./quickKeys";
import devices from "./devices";
import services from "./services";
import cardPayments from "./cardPayments";
import returns from "./returns";
import paymentMethods from "./paymentMethods";
import notices from "./notices";
import taxes from "./taxes";
import { POS_LOYALTY_TYPEDEFS } from "../../../../utils/pos/loyalty";
import { POS_AI_SCAN_TYPEDEFS } from "../../../../utils/pos/aiScan";
import { POS_AI_CREDITS_TYPEDEFS } from "../../../../utils/pos/aiCredits";
import { POS_BUSINESS_TYPEDEFS } from "../../../../utils/pos/business";
import { POS_SERVICE_TYPEDEFS } from "../../../../utils/pos/servicePayments";
import { POS_CARD_TYPEDEFS } from "../../../../utils/pos/cardPayments";

/**
 * Kadesh POS, write side. See models/Pos/README.md.
 * The types shared by POS queries and mutations (ticket, catalog item, shift summary) are
 * declared here, once.
 */
const modules = [activate, staff, shifts, checkout, cancelSale, stock, products, productImage, customers, loyalty, aiScan, billing, business, quickKeys, devices, services, cardPayments, returns, taxes, paymentMethods, notices];

const posMutations = {
  typeDefs: `
    ${POS_TICKET_TYPEDEFS}
    ${POS_CATALOG_TYPEDEFS}
    ${POS_SHIFT_SUMMARY_TYPEDEFS}
    ${POS_LOYALTY_TYPEDEFS}
    ${POS_AI_SCAN_TYPEDEFS}
    ${POS_AI_CREDITS_TYPEDEFS}
    ${POS_BUSINESS_TYPEDEFS}
    ${POS_SERVICE_TYPEDEFS}
    ${POS_CARD_TYPEDEFS}
    ${modules.map((m) => m.typeDefs).join("\n")}
  `,
  definition: modules.map((m) => m.definition).join("\n"),
  resolver: Object.assign({}, ...modules.map((m) => m.resolver)),
};

export default posMutations;
