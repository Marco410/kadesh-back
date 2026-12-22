import { POS_CARD_ACCOUNT_STATUS, POS_CARD_TOKEN_REFRESH_BEFORE_MS } from "../../models/Pos/constants";
import { CardProviderError, type CardProvider, type CardTokens } from "./types";

/**
 * Access tokens of the stores' accounts. Each lasts 180 days and is renewed, before a call, when
 * fewer than 15 days remain: no scheduled job. The refresh token works once, so the renewal is
 * written only if nobody renewed in between (`tokenVersion`); the loser reads the winner's token.
 * A refused refresh (invalid_grant) disconnects the account: the panel asks to connect again and
 * card payments go back to being typed by hand.
 */

export type StoredAccount = {
  id: string;
  companyId: string;
  status: string;
  providerUserId: string | null;
  accessTokenEnc: string | null;
  refreshTokenEnc: string | null;
  tokenExpiresAt: Date | null;
  tokenVersion: number;
};

export interface AccountRepo {
  findByCompany(companyId: string): Promise<StoredAccount | null>;
  /** Writes the new tokens only if `tokenVersion` is still `expectedVersion`. */
  saveTokens(id: string, expectedVersion: number, data: { accessTokenEnc: string; refreshTokenEnc: string | null; tokenExpiresAt: Date; scope: string | null }): Promise<boolean>;
  disconnect(id: string, reason: string): Promise<void>;
}

export type TokenDeps = {
  repo: AccountRepo;
  provider: CardProvider;
  encrypt(value: string): string;
  decrypt(value: string): string;
  now(): Date;
};

export class CardAccountError extends Error {
  constructor(message: string, readonly reason: string) {
    super(message);
    this.name = "CardAccountError";
  }
}

export function expiresAtFrom(tokens: CardTokens, now: Date): Date {
  return new Date(now.getTime() + tokens.expiresIn * 1000);
}

export async function getAccessToken(deps: TokenDeps, companyId: string): Promise<string> {
  const account = await deps.repo.findByCompany(companyId);
  if (!account || account.status !== POS_CARD_ACCOUNT_STATUS.CONNECTED || !account.accessTokenEnc) {
    throw new CardAccountError("Conecta tu cuenta de Mercado Pago en Configuración → Cobro con tarjeta.", "not_connected");
  }
  const now = deps.now();
  const expiresAt = account.tokenExpiresAt?.getTime() ?? 0;
  if (expiresAt - now.getTime() > POS_CARD_TOKEN_REFRESH_BEFORE_MS) return deps.decrypt(account.accessTokenEnc);

  if (!account.refreshTokenEnc) {
    if (expiresAt > now.getTime()) return deps.decrypt(account.accessTokenEnc);
    await deps.repo.disconnect(account.id, "La autorización de Mercado Pago venció.");
    throw new CardAccountError("La conexión con Mercado Pago venció. Vuelve a conectarla en Configuración → Cobro con tarjeta.", "expired");
  }
  let tokens: CardTokens;
  try {
    tokens = await deps.provider.refreshTokens(deps.decrypt(account.refreshTokenEnc));
  } catch (error) {
    if (error instanceof CardProviderError && error.definitive) {
      // Someone else may have just used the same refresh token: their token is good.
      const again = await deps.repo.findByCompany(companyId);
      if (again && again.tokenVersion !== account.tokenVersion && again.accessTokenEnc) return deps.decrypt(again.accessTokenEnc);
      await deps.repo.disconnect(account.id, "Mercado Pago ya no acepta la autorización de esta cuenta.");
      throw new CardAccountError("Mercado Pago desconectó la cuenta. Vuelve a conectarla en Configuración → Cobro con tarjeta.", "revoked");
    }
    // Provider down: the old token still works while it has not expired.
    if (expiresAt > now.getTime()) return deps.decrypt(account.accessTokenEnc);
    throw new CardAccountError("No pudimos renovar la conexión con Mercado Pago. Intenta en un momento.", "refresh_unavailable");
  }
  const saved = await deps.repo.saveTokens(account.id, account.tokenVersion, {
    accessTokenEnc: deps.encrypt(tokens.accessToken),
    refreshTokenEnc: tokens.refreshToken ? deps.encrypt(tokens.refreshToken) : account.refreshTokenEnc,
    tokenExpiresAt: expiresAtFrom(tokens, now),
    scope: tokens.scope,
  });
  if (!saved) {
    const again = await deps.repo.findByCompany(companyId);
    if (again?.accessTokenEnc) return deps.decrypt(again.accessTokenEnc);
  }
  return tokens.accessToken;
}
