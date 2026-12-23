/**
 * Icon and color that stand in for the photo of a product at the register. Categories, brands
 * and products each may have their own; empty means "not chosen". The icon is a key of the
 * front's table (`soft-drink`), so only its format is checked here: adding an icon never needs
 * a change in the back, and the front shows a neutral one for a key it does not know.
 */

const ICON_RE = /^[a-z0-9-]{1,40}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

type Visual = { icon?: string | null; color?: string | null };

/** What is wrong with the icon or color being saved, or null. Empty values clear the choice. */
export function visualError({ icon, color }: Visual): string | null {
  if (icon && !ICON_RE.test(icon)) return "El icono no es válido.";
  if (color && !COLOR_RE.test(color)) return "El color no es válido.";
  return null;
}

/** `validateInput` of the lists that have only these two fields to check. */
export function validateVisualInput({ operation, resolvedData, addValidationError }: any): void {
  if (operation === "delete") return;
  const error = visualError(resolvedData);
  if (error) addValidationError(error);
}

/** Icon and color, each on its own, from the first that has it: product, category, brand. */
export function resolveVisual(...sources: Array<Visual | null | undefined>): { icon: string | null; color: string | null } {
  return {
    icon: sources.find((s) => s?.icon)?.icon ?? null,
    color: sources.find((s) => s?.color)?.color ?? null,
  };
}
