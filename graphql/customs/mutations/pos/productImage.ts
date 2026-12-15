import { Readable } from "stream";
import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_PERMISSION } from "../../../../models/Pos/permissions";
import { requirePosActor, requirePosPermission } from "../../../../utils/pos/actor";
import { assertPosWritable } from "../../../../utils/pos/app";
import { posPrisma, posRuleError, unwrap } from "../../../../utils/pos/errors";
import { imageExtension as checkImage, readCapped as readUpload, type FileUpload, type ImageExtension as Extension } from "../../../../utils/pos/upload";

/**
 * posSetProductImage: puts, replaces or removes the photo of a product (storage `s3_pos`).
 * The file is read with a 2 MB cap before anything is stored (the panel shrinks it first, so a
 * normal photo weighs ~100–300 KB); it must be a jpg, png or webp. The previous photo is deleted
 * from storage. Queries: 2 (the product, the update).
 */

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const TOO_BIG = "La foto pesa más de 2 MB. Usa una más ligera.";
const BAD_TYPE = "La foto debe ser JPG, PNG o WebP.";
const readCapped = (upload: FileUpload) => readUpload(upload, MAX_IMAGE_BYTES, TOO_BIG);
const imageExtension = (buffer: Buffer) => checkImage(buffer, BAD_TYPE);

const typeDefs = `
  type PosProductImageResult {
    productId: ID!
    imageUrl: String
  }
`;

const definition = `
  posSetProductImage(productId: ID!, image: Upload): PosProductImageResult!
`;

const resolver = {
  posSetProductImage: async (
    _root: unknown,
    args: { productId: string; image?: Promise<FileUpload> | null },
    context: KeystoneContext,
  ) => {
    const actor = await requirePosActor(context);
    requirePosPermission(actor, POS_PERMISSION.CATALOG_EDIT);
    await assertPosWritable(context, actor.companyId);
    const prisma = posPrisma(context);
    const product = unwrap(
      await prisma.posProduct.findFirst({
        where: { id: args.productId, companyId: actor.companyId },
        select: { id: true, image_id: true, image_extension: true },
      }),
    ) as { id: string; image_id: string | null; image_extension: string | null } | null;
    if (!product) throw posRuleError("No encontramos ese producto.", "no_product");

    const images = context.images("s3_pos");
    let stored: { id: string; extension: string; filesize: number; width: number; height: number } | null = null;
    if (args.image) {
      const upload = await args.image;
      const buffer = await readCapped(upload);
      const extension = imageExtension(buffer);
      stored = await images.getDataFromStream(Readable.from(buffer), `producto.${extension}`);
    }

    const updated = await prisma.posProduct.update({
      where: { id: product.id },
      data: {
        image_id: stored?.id ?? null,
        image_extension: stored?.extension ?? null,
        image_filesize: stored?.filesize ?? null,
        image_width: stored?.width ?? null,
        image_height: stored?.height ?? null,
      },
      select: { id: true },
    });
    if (updated instanceof Error) {
      if (stored) await images.deleteAtSource(stored.id, stored.extension as Extension).catch(() => null);
      throw updated;
    }
    if (product.image_id) {
      await images
        .deleteAtSource(product.image_id, (product.image_extension || "jpg") as Extension)
        .catch((error: unknown) => console.error("[pos] could not delete the previous product image:", product.id, error));
    }
    return {
      productId: product.id,
      imageUrl: stored ? await images.getUrl(stored.id, stored.extension as Extension) : null,
    };
  },
};

export default { typeDefs, definition, resolver };
