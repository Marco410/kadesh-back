/* eslint-disable no-console */
import type { KeystoneContext } from "@keystone-6/core/types";
import { randomUUID } from "crypto";
import { POS_STOCK_MOVEMENT_TYPE } from "../../models/Pos/constants";
import { POS_SYSTEM_ROLE, POS_SYSTEM_ROLES } from "../../models/Pos/permissions";
import { provisionSignupCompany } from "../access/provisionSignupCompany";
import { normalizeSearchText } from "../helpers/normalizeSearchText";
import { activatePos } from "../pos/activation";
import { unwrap } from "../pos/errors";
import { pinLookupFor } from "../pos/pin";
import { applyStockChange } from "../pos/stock";
import { isProductionSeed } from "./environment";
import { ADMIN_EMAIL } from "./user";

const CATEGORIES: Array<{ name: string; icon: string; color: string; items: Array<[string, number]> }> = [
  { name: "Refrescos", icon: "soft-drink", color: "#B91C1C", items: [["Refresco cola 600 ml", 2200], ["Refresco cola 2 L", 4500], ["Agua natural 1 L", 1500], ["Agua mineral 600 ml", 1800], ["Jugo de naranja 1 L", 3200]] },
  { name: "Botanas", icon: "popcorn", color: "#B45309", items: [["Papas saladas 45 g", 1900], ["Cacahuates japoneses 100 g", 2000], ["Palomitas 80 g", 1700], ["Totopos 200 g", 3500], ["Chicharrones 60 g", 1600]] },
  { name: "Abarrotes", icon: "basket", color: "#15803D", items: [["Arroz 1 kg", 3400], ["Frijol negro 1 kg", 4200], ["Aceite 1 L", 4900], ["Azúcar 1 kg", 3100], ["Atún en lata 140 g", 2300]] },
  { name: "Limpieza", icon: "cleaning", color: "#0369A1", items: [["Detergente 1 kg", 4500], ["Cloro 1 L", 2200], ["Jabón de barra", 1500], ["Papel higiénico 4 rollos", 3800], ["Limpiador multiusos 1 L", 3300]] },
  { name: "Mascotas", icon: "pet", color: "#6D28D9", items: [["Croqueta adulto 2 kg", 18900], ["Croqueta cachorro 2 kg", 20900], ["Arena para gato 5 kg", 12900], ["Premio para perro 100 g", 4500], ["Lata para gato 85 g", 2400]] },
];

/**
 * Demo store for Kadesh POS, in the company of the seed's admin account: the POS on (trial), 201
 * products with barcodes and stock, and a PIN per role (owner 4321, manager 9999, cashier 1111,
 * stocker 5555). Nothing sold yet. Runs with `pnpm db:seed` and with `pnpm pos:seed-demo`.
 * If that company already has the POS it is left as is: somebody may be using it. Never in
 * production: the PINs are public.
 */
export async function createPosDemoStore(context: KeystoneContext): Promise<void> {
  if (isProductionSeed()) {
    console.log("♻️  Skipped the Kadesh POS demo store: production.");
    return;
  }
  const sudo = context.sudo();
  const prisma = sudo.prisma as any;
  const admin = (await sudo.query.User.findOne({
    where: { email: ADMIN_EMAIL },
    query: "id name company { id }",
  })) as { id: string; name: string | null; company: { id: string } | null } | null;
  if (!admin) {
    console.warn(`⚠️  Skipped the Kadesh POS demo store: ${ADMIN_EMAIL} does not exist. Run pnpm db:seed.`);
    return;
  }
  const companyId = admin.company?.id ?? (await provisionSignupCompany(context, admin.id, "Kadesh"));

  const activation = await activatePos(prisma, { companyId, ownerUserId: admin.id, ownerName: admin.name || "Dueño", branchName: "Matriz" });
  if (!activation.created) {
    console.log(`♻️  ${ADMIN_EMAIL} already has Kadesh POS (${activation.status}): left as is.`);
    return;
  }
  const branchId = activation.branchId!;
  console.log(`✅ POS activado. Sucursal ${branchId}, caja ${activation.registerId}.`);

  // The owner signs in with email (PIN 4321 to authorize at the register); the rest use only a PIN.
  const staff = [
    { name: "Cajero Demo", role: POS_SYSTEM_ROLE.CASHIER, pin: "1111" },
    { name: "Gerente Demo", role: POS_SYSTEM_ROLE.MANAGER, pin: "9999" },
    { name: "Almacén Demo", role: POS_SYSTEM_ROLE.STOCKER, pin: "5555" },
  ];
  for (const s of staff) {
    unwrap(
      await prisma.posStaff.create({
        data: {
          company: { connect: { id: companyId } },
          displayName: s.name,
          role: { connect: { id: activation.roleIds[s.role] } },
          pinLookup: pinLookupFor(companyId, s.pin),
          pinSetAt: new Date(),
          maxDiscountPercent: POS_SYSTEM_ROLES.find((r) => r.key === s.role)!.maxDiscountPercent,
        },
        select: { id: true },
      }),
    );
  }
  if (activation.ownerStaffId) {
    unwrap(await prisma.posStaff.update({ where: { id: activation.ownerStaffId }, data: { pinLookup: pinLookupFor(companyId, "4321"), pinSetAt: new Date() } }));
  }

  // 200 products: 25 base items × 8 sizes/presentations, plus one bulk product.
  const products: any[] = [];
  const variants: any[] = [];
  const barcodes: any[] = [];
  const stockLines: Array<{ variantId: string; valueMilli: number; unitCostCents: number }> = [];
  let n = 0;
  for (const cat of CATEGORIES) {
    const categoryId = randomUUID();
    unwrap(await prisma.posCategory.create({ data: { id: categoryId, name: cat.name, icon: cat.icon, color: cat.color, company: { connect: { id: companyId } } } }));
    for (const [baseName, basePrice] of cat.items) {
      for (let k = 1; k <= 8; k += 1) {
        n += 1;
        const name = k === 1 ? baseName : `${baseName} (marca ${k})`;
        const productId = randomUUID();
        const variantId = randomUUID();
        const price = basePrice + (k - 1) * 150;
        const cost = Math.round(price * 0.7);
        products.push({ id: productId, companyId, name, nameSearch: normalizeSearchText(name), categoryId, taxBps: cat.name === "Abarrotes" ? 0 : 1600 });
        variants.push({ id: variantId, companyId, productId, sku: `DEMO-${String(n).padStart(4, "0")}`, priceCents: price, costCents: cost });
        barcodes.push({ id: randomUUID(), companyId, variantId, code: `750000${String(n).padStart(7, "0")}` });
        stockLines.push({ variantId, valueMilli: (5 + (n % 20)) * 1000, unitCostCents: cost });
      }
    }
  }
  const bulkProduct = randomUUID();
  const bulkVariant = randomUUID();
  products.push({ id: bulkProduct, companyId, name: "Croqueta a granel", nameSearch: normalizeSearchText("Croqueta a granel"), type: "bulk", unit: "kg", taxBps: 1600 });
  variants.push({ id: bulkVariant, companyId, productId: bulkProduct, sku: "DEMO-GRANEL", priceCents: 6500, costCents: 4200 });
  barcodes.push({ id: randomUUID(), companyId, variantId: bulkVariant, code: "2000000000001" });
  stockLines.push({ variantId: bulkVariant, valueMilli: 25_500, unitCostCents: 4200 });

  unwrap(await prisma.posProduct.createMany({ data: products }));
  unwrap(await prisma.posVariant.createMany({ data: variants }));
  unwrap(await prisma.posBarcode.createMany({ data: barcodes }));
  await applyStockChange(prisma, {
    companyId,
    branchId,
    mode: "add",
    type: POS_STOCK_MOVEMENT_TYPE.INITIAL,
    reason: "import",
    note: "Seed de demo",
    staffId: activation.ownerStaffId,
    markCounted: true,
    lines: stockLines,
  });
  unwrap(await prisma.posStock.updateMany({ where: { branchId }, data: { minMilli: 8000 } }));

  console.log(`✅ ${products.length} productos con código y existencia.`);
  console.log(`👤 Dueño: ${ADMIN_EMAIL} (PIN 4321). Cajero PIN 1111, gerente 9999, almacén 5555.`);
}
