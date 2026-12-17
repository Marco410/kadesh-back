/** True when the seed points at production by any of its signals: demo data must never go there. */
export function isProductionSeed(): boolean {
  const env = process.env.ENVIROMENT?.trim().toLowerCase();
  return (
    env === "prod" ||
    env === "production" ||
    process.env.KADESH_ENV === "prod" ||
    /^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY ?? "")
  );
}
