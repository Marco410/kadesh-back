import context from "./context";
import catalog from "./catalog";
import sales from "./sales";
import dashboard from "./dashboard";
import billing from "./billing";

/** Kadesh POS, read side. Shared types live in graphql/customs/mutations/pos/index.ts. */
const modules = [context, catalog, sales, dashboard, billing];

const posQueries = {
  typeDefs: modules.map((m) => m.typeDefs).join("\n"),
  definition: modules.map((m) => m.definition).join("\n"),
  resolver: Object.assign({}, ...modules.map((m) => m.resolver)),
};

export default posQueries;
