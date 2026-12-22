/**
 * POS permission keys and the four roles every company gets when it activates the POS.
 * A role stores its keys in `PosRole.permissions`; the owner can create more roles.
 * Every key is checked in the back (utils/pos/actor.ts), never only by hiding buttons.
 */

export const POS_PERMISSION = {
  /** Sell and take payments. */
  SALE_CREATE: "sale.create",
  /** Discount up to `PosStaff.maxDiscountPercent`; above it needs a supervisor PIN. */
  SALE_DISCOUNT: "sale.discount",
  /** Sell on credit (fiado) within the customer's limit; over it, a supervisor PIN with customers.edit. */
  SALE_CREDIT: "sale.credit",
  /** Cancel a sale. Without it, a supervisor PIN is needed. */
  SALE_CANCEL: "sale.cancel",
  /** Open, close and cut the shift of a register. */
  SHIFT_MANAGE: "shift.manage",
  /** Close or cut a shift opened by someone else. */
  SHIFT_MANAGE_ANY: "shift.manageAny",
  /** See the expected cash before counting. Without it the cut is blind. */
  CASH_VIEW_EXPECTED: "cash.viewExpected",
  /** Cash in and out of the drawer. Without it, a supervisor PIN is needed. */
  CASH_MOVE: "cash.move",
  /** See costs and profit. */
  COST_VIEW: "cost.view",
  /** Create and edit products, prices, categories and brands. */
  CATALOG_EDIT: "catalog.edit",
  /**
   * Add an unknown product at the register with a name and a price. Without it (or catalog.edit), a
   * supervisor PIN is needed: whoever types the price could otherwise sell anything for $1.
   */
  CATALOG_QUICK_ADD: "catalog.quickAdd",
  /** Stock adjustments, counts and the initial stock of an import. */
  STOCK_EDIT: "stock.edit",
  /** Create and edit customers, their credit limit and balance adjustments; authorize going over a limit. */
  CUSTOMERS_EDIT: "customers.edit",
  /** Reports of the branches the person works in. */
  REPORTS_VIEW: "reports.view",
  /** Services and top-ups: the store's fee, commission and low-balance alerts. Selling them only needs sale.create. */
  SERVICES_MANAGE: "services.manage",
  /** Staff, roles, branches, registers and settings. */
  SETTINGS_MANAGE: "settings.manage",
} as const;

export type PosPermission = (typeof POS_PERMISSION)[keyof typeof POS_PERMISSION];

export const ALL_POS_PERMISSIONS: PosPermission[] = Object.values(POS_PERMISSION);

export const POS_PERMISSION_LABELS: Record<PosPermission, string> = {
  "sale.create": "Vender y cobrar",
  "sale.discount": "Aplicar descuento (hasta su tope)",
  "sale.credit": "Vender fiado (dentro del límite del cliente)",
  "sale.cancel": "Cancelar ventas sin autorización",
  "shift.manage": "Abrir y cerrar turno de su caja",
  "shift.manageAny": "Cerrar turnos de otros",
  "cash.viewExpected": "Ver el efectivo esperado (sin corte a ciegas)",
  "cash.move": "Entradas y salidas de efectivo sin autorización",
  "cost.view": "Ver costos y utilidad",
  "catalog.edit": "Editar productos y precios",
  "catalog.quickAdd": "Dar de alta productos desde la caja sin autorización",
  "stock.edit": "Ajustes de inventario y conteos",
  "customers.edit": "Dar de alta clientes, límites de crédito y ajustes de saldo",
  "reports.view": "Ver reportes",
  "services.manage": "Configurar servicios y recargas (comisión por pago de servicio y avisos de saldo)",
  "settings.manage": "Usuarios, roles y configuración",
};

export const POS_SYSTEM_ROLE = {
  OWNER: "owner",
  MANAGER: "manager",
  CASHIER: "cashier",
  STOCKER: "stocker",
} as const;

export type PosSystemRole = (typeof POS_SYSTEM_ROLE)[keyof typeof POS_SYSTEM_ROLE];

const P = POS_PERMISSION;

/** The matrix of the plan: owner, manager, cashier and stocker. */
export const POS_SYSTEM_ROLES: Array<{
  key: PosSystemRole;
  name: string;
  permissions: PosPermission[];
  maxDiscountPercent: number;
}> = [
  { key: POS_SYSTEM_ROLE.OWNER, name: "Dueño", permissions: ALL_POS_PERMISSIONS, maxDiscountPercent: 100 },
  {
    key: POS_SYSTEM_ROLE.MANAGER,
    name: "Gerente",
    permissions: [
      P.SALE_CREATE,
      P.SALE_DISCOUNT,
      P.SALE_CREDIT,
      P.SALE_CANCEL,
      P.SHIFT_MANAGE,
      P.SHIFT_MANAGE_ANY,
      P.CASH_VIEW_EXPECTED,
      P.CASH_MOVE,
      P.CATALOG_EDIT,
      P.CATALOG_QUICK_ADD,
      P.STOCK_EDIT,
      P.CUSTOMERS_EDIT,
      P.REPORTS_VIEW,
      P.SERVICES_MANAGE,
    ],
    maxDiscountPercent: 100,
  },
  {
    key: POS_SYSTEM_ROLE.CASHIER,
    name: "Cajero",
    permissions: [P.SALE_CREATE, P.SALE_DISCOUNT, P.SALE_CREDIT, P.SHIFT_MANAGE],
    maxDiscountPercent: 10,
  },
  {
    key: POS_SYSTEM_ROLE.STOCKER,
    name: "Almacenista",
    permissions: [P.STOCK_EDIT],
    maxDiscountPercent: 0,
  },
];

export function sanitizePermissions(value: unknown): PosPermission[] {
  if (!Array.isArray(value)) return [];
  const allowed = new Set<string>(ALL_POS_PERMISSIONS);
  return [...new Set(value.filter((v): v is PosPermission => typeof v === "string" && allowed.has(v)))];
}
