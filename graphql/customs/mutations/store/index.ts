import setStoreWishlist from "./setStoreWishlist";
import storeProductReviews from "./storeProductReviews";
import placeStoreOrder from "./placeStoreOrder";
import storeOrderActions from "./storeOrderActions";
import recordStoreProductView from "./recordStoreProductView";
import storeSubscriptions from "./storeSubscriptions";

/** Kadesh Pet store, shopper side. See models/Pet/Store/README.md. */
const storeMutations = {
  typeDefs: `
    ${setStoreWishlist.typeDefs}
    ${storeProductReviews.typeDefs}
    ${placeStoreOrder.typeDefs}
    ${storeOrderActions.typeDefs}
    ${recordStoreProductView.typeDefs}
    ${storeSubscriptions.typeDefs}
  `,
  definition: `
    ${setStoreWishlist.definition}
    ${storeProductReviews.definition}
    ${placeStoreOrder.definition}
    ${storeOrderActions.definition}
    ${recordStoreProductView.definition}
    ${storeSubscriptions.definition}
  `,
  resolver: {
    ...setStoreWishlist.resolver,
    ...storeProductReviews.resolver,
    ...placeStoreOrder.resolver,
    ...storeOrderActions.resolver,
    ...recordStoreProductView.resolver,
    ...storeSubscriptions.resolver,
  },
};

export default storeMutations;
