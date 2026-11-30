import type { KeystoneContext } from "@keystone-6/core/types";
import { STORE_ADDRESS_MAX } from "../../models/Pet/Store/constants";
import type { StoreAddressData } from "./address";
import { storePrisma } from "./catalog";

/**
 * Adds an address the person typed to their address book (checkout, a new recurring order),
 * unless it is already there or the book is full. Never fails the caller.
 */
export async function saveAddressFor(context: KeystoneContext, userId: string, address: StoreAddressData): Promise<void> {
  try {
    const prisma = storePrisma(context);
    const existing = await prisma.storeAddress.findMany({
      where: { userId },
      select: { id: true, street: true, exteriorNumber: true, postalCode: true, recipientName: true },
      take: STORE_ADDRESS_MAX,
    });
    if (existing instanceof Error) throw existing;
    const rows = existing as Array<{ street: string; exteriorNumber: string; postalCode: string; recipientName: string }>;
    const same = rows.some(
      (row) =>
        row.street === address.street &&
        row.exteriorNumber === address.exteriorNumber &&
        row.postalCode === address.postalCode &&
        row.recipientName === address.recipientName,
    );
    if (same || rows.length >= STORE_ADDRESS_MAX) return;
    const created = await prisma.storeAddress.create({
      data: { ...address, isDefault: rows.length === 0, user: { connect: { id: userId } } },
    });
    if (created instanceof Error) throw created;
  } catch (error) {
    console.error("[store] could not save the address:", error);
  }
}
