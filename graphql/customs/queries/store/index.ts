import storeCatalog from "./storeCatalog";
import myStoreWishlist from "./myStoreWishlist";
import storeOrders from "./storeOrders";
import storeSubscriptions from "./storeSubscriptions";

/** Kadesh Pet store, shopper side. See models/Pet/Store/README.md. */
const storeQueries = {
  typeDefs: `
    ${storeCatalog.typeDefs}
    ${myStoreWishlist.typeDefs}
    ${storeOrders.typeDefs}
    ${storeSubscriptions.typeDefs}
  `,
  definition: `
    ${storeCatalog.definition}
    ${myStoreWishlist.definition}
    ${storeOrders.definition}
    ${storeSubscriptions.definition}
  `,
  resolver: {
    ...storeCatalog.resolver,
    ...myStoreWishlist.resolver,
    ...storeOrders.resolver,
    ...storeSubscriptions.resolver,
  },
};

export default storeQueries;
