import context from "./context";
import catalog from "./catalog";
import sales from "./sales";
import dashboard from "./dashboard";
import billing from "./billing";
import customers from "./customers";
import loyalty from "./loyalty";
import ai from "./ai";
import quickKeys from "./quickKeys";
import activity from "./activity";
import services from "./services";
import cardPayments from "./cardPayments";
import returns from "./returns";
import taxes from "./taxes";
import liveMonitor from "./liveMonitor";
import notices from "./notices";

/** Kadesh POS, read side. Shared types live in graphql/customs/mutations/pos/index.ts. */
const modules = [context, catalog, sales, dashboard, billing, customers, loyalty, ai, quickKeys, activity, services, cardPayments, returns, taxes, liveMonitor, notices];

const posQueries = {
  typeDefs: modules.map((m) => m.typeDefs).join("\n"),
  definition: modules.map((m) => m.definition).join("\n"),
  resolver: Object.assign({}, ...modules.map((m) => m.resolver)),
};

export default posQueries;
