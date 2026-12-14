/* eslint-disable no-console */
/**
 * Demo store for Kadesh POS: a company with the POS on, an owner account, a cashier (PIN 1111)
 * and a manager (PIN 9999), 200 products with barcodes and stock, and nothing sold yet.
 * Used for the phase-1 test ("200 products") and for demos.
 *
 *   pnpm pos:seed-demo            # dev database (config/.env.dev)
 *
 * Safe to run again: if the demo owner already exists it only reports. Refuses KADESH_ENV=prod.
 * Owner login: POS_DEMO_EMAIL / POS_DEMO_PASSWORD (defaults below).
 */
import { getContext } from "@keystone-6/core/context";
import * as PrismaModule from "@prisma/client";
import { randomUUID } from "crypto";
import bcrypt from "bcryptjs";
import config from "../keystone";
import { ROLES, Role } from "../models/Role/constants";
import { POS_STOCK_MOVEMENT_TYPE } from "../models/Pos/constants";
import { POS_SYSTEM_ROLE, POS_SYSTEM_ROLES } from "../models/Pos/permissions";
import { provisionSignupCompany } from "../utils/access/provisionSignupCompany";
import { normalizeSearchText } from "../utils/helpers/normalizeSearchText";
import { activatePos } from "../utils/pos/activation";
import { unwrap } from "../utils/pos/errors";
import { pinLookupFor } from "../utils/pos/pin";
import { applyStockChange } from "../utils/pos/stock";

const EMAIL = process.env.POS_DEMO_EMAIL || "pos-demo@kadesh.local";
const PASSWORD = process.env.POS_DEMO_PASSWORD || "posdemo1234";

const CATEGORIES: Array<{ name: string; items: Array<[string, number]> }> = [
  { name: "Refrescos", items: [["Refresco cola 600 ml", 2200], ["Refresco cola 2 L", 4500], ["Agua natural 1 L", 1500], ["Agua mineral 600 ml", 1800], ["Jugo de naranja 1 L", 3200]] },
  { name: "Botanas", items: [["Papas saladas 45 g", 1900], ["Cacahuates japoneses 100 g", 2000], ["Palomitas 80 g", 1700], ["Totopos 200 g", 3500], ["Chicharrones 60 g", 1600]] },
  { name: "Abarrotes", items: [["Arroz 1 kg", 3400], ["Frijol negro 1 kg", 4200], ["Aceite 1 L", 4900], ["Azúcar 1 kg", 3100], ["Atún en lata 140 g", 2300]] },
  { name: "Limpieza", items: [["Detergente 1 kg", 4500], ["Cloro 1 L", 2200], ["Jabón de barra", 1500], ["Papel higiénico 4 rollos", 3800], ["Limpiador multiusos 1 L", 3300]] },
  { name: "Mascotas", items: [["Croqueta adulto 2 kg", 18900], ["Croqueta cachorro 2 kg", 20900], ["Arena para gato 5 kg", 12900], ["Premio para perro 100 g", 4500], ["Lata para gato 85 g", 2400]] },
];

async function main() {
  if (process.env.KADESH_ENV === "prod") throw new Error("El seed de demo del POS no corre en producción.");
  const context = getContext(config, PrismaModule);
  const sudo = context.sudo();
  const prisma = sudo.prisma as any;
  try {
    // Every role of the system, as `pnpm db:seed` does: a database seeded only by this script would
    // otherwise miss "vendedor", and `registerUser` refuses every sign-up without it. Runs before
    // the early return so a second run also repairs a database seeded by an older version.
    for (const { value: name } of ROLES) {
      const found = await sudo.query.Role.findOne({ where: { name }, query: "id" });
      if (!found) await sudo.query.Role.createOne({ data: { name }, query: "id" });
    }
    const existing = (await sudo.query.User.findOne({ where: { email: EMAIL }, query: "id company { id }" })) as any;
    if (existing?.company?.id) {
      const app = unwrap(await prisma.saasCompanyApp.findFirst({ where: { companyId: existing.company.id, app: "pos" }, select: { status: true } }));
      console.log(`♻️  La tienda demo ya existe (${EMAIL}), POS: ${(app as any)?.status ?? "sin activar"}.`);
      return;
    }

    const role = (await sudo.query.Role.findOne({ where: { name: Role.ADMIN_COMPANY }, query: "id" })) as { id: string };

    // Straight to Prisma: the User hooks would send a real welcome email to the demo address.
    const user = unwrap(
      await prisma.user.create({
        data: {
          name: "Dueña",
          lastName: "Demo",
          username: `posdemo${Date.now().toString(36)}`,
          referralCode: `P${randomUUID().replace(/-/g, "").slice(0, 5).toUpperCase()}`,
          email: EMAIL,
          password: await bcrypt.hash(PASSWORD, 10),
          verified: true,
          roles: { connect: [{ id: role.id }] },
        },
        select: { id: true },
      }),
    ) as { id: string };
    const companyId = await provisionSignupCompany(context, user.id, "Abarrotes Demo POS");

    const activation = await activatePos(prisma, { companyId, ownerUserId: user.id, ownerName: "Dueña Demo", branchName: "Matriz" });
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
      unwrap(await prisma.posCategory.create({ data: { id: categoryId, name: cat.name, company: { connect: { id: companyId } } } }));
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
    console.log(`👤 Dueña: ${EMAIL} / ${PASSWORD} (PIN 4321). Cajero PIN 1111, gerente 9999, almacén 5555.`);
  } finally {
    await (prisma.$disconnect?.() ?? Promise.resolve());
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
