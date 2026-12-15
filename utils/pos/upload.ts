import { imageSize } from "image-size";
import { posRuleError } from "./errors";

/** Uploads of the POS (product photos, photos for Kadesh AI): read capped, type checked. */

export type FileUpload = { filename: string; createReadStream: () => NodeJS.ReadableStream };
export type ImageExtension = "jpg" | "png" | "webp";

/** Reads an upload into memory, stopping as soon as it passes `maxBytes`. */
export async function readCapped(upload: FileUpload, maxBytes: number, tooBig: string): Promise<Buffer> {
  const stream = upload.createReadStream();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream as AsyncIterable<Buffer | string>) {
    const piece = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    size += piece.length;
    if (size > maxBytes) {
      (stream as unknown as { destroy?: () => void }).destroy?.();
      throw posRuleError(tooBig, "image_too_big");
    }
    chunks.push(piece);
  }
  return Buffer.concat(chunks);
}

/** jpg, png or webp, by its bytes (not its name); anything else is refused. */
export function imageExtension(buffer: Buffer, badType = "La foto debe ser JPG, PNG o WebP."): ImageExtension {
  try {
    const type = imageSize(buffer).type;
    if (type === "jpg" || type === "png" || type === "webp") return type;
  } catch {
    // falls through to the error below
  }
  throw posRuleError(badType, "image_type");
}
