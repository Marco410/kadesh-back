import type { Express, Request, Response } from "express";
import express from "express";
import type { KeystoneContext } from "@keystone-6/core/types";
import { POS_ACTIVITY, POS_CARD_ACCOUNT_STATUS } from "../models/Pos/constants";
import { decrypt, encrypt } from "../utils/helpers/encryption";
import { handleOrderNotification } from "../utils/cardPayments/core";
import { getCardProvider, oauthRedirectUri, posCardSettingsUrl } from "../utils/cardPayments/provider";
import { verifyWebhookSignature } from "../utils/cardPayments/signature";
import { expiresAtFrom } from "../utils/cardPayments/tokens";
import { logPosActivity } from "../utils/pos/activity";
import { chargeDeps, clearCardAccountCache } from "../utils/pos/cardPayments";
import { syncReturnRefunds } from "../utils/pos/returns";
import { createRateLimiter } from "../utils/security/rateLimit";

/**
 * Mercado Pago, outside GraphQL:
 *
 * - GET /integrations/mercadopago/callback: where Mercado Pago sends the owner after "Conectar".
 *   The `state` names the business (made by posCardConnectUrl, good for 15 minutes); the code is
 *   exchanged with the PKCE verifier, the tokens are stored encrypted, and the owner goes back to
 *   the POS panel. One Mercado Pago account serves one business (webhooks name the account).
 * - POST /webhooks/mercadopago: order notifications. The signature (MP_WEBHOOK_SECRET) is checked;
 *   the body is only a hint: the order is read again from Mercado Pago with the store's token and
 *   applied idempotently (utils/cardPayments/core.ts). Answers 200 when done or ignored, 500 to make
 *   Mercado Pago retry. Without the secret it answers 503 in production and accepts unsigned
 *   notifications only outside production.
 */

const CALLBACK_PATH = "/integrations/mercadopago/callback";
const WEBHOOK_PATH = "/webhooks/mercadopago";
const perIp = createRateLimiter({ limit: 120, windowMs: 60_000 });

function firstString(value: unknown): string | null {
  if (Array.isArray(value)) return firstString(value[0]);
  return typeof value === "string" && value ? value : null;
}

async function handleCallback(req: Request, res: Response, context: KeystoneContext) {
  const state = firstString(req.query.state);
  const code = firstString(req.query.code);
  const prisma = context.sudo().prisma as any;
  if (!state) return res.redirect(posCardSettingsUrl("error", "state"));
  const account = await prisma.posCardProviderAccount.findFirst({
    where: { oauthState: state },
    select: { id: true, companyId: true, oauthVerifierEnc: true, oauthStateExpiresAt: true, connectedById: true },
  });
  if (!account || !account.oauthStateExpiresAt || account.oauthStateExpiresAt.getTime() < Date.now()) {
    return res.redirect(posCardSettingsUrl("error", "expired"));
  }
  // One use only, whatever happens next.
  await prisma.posCardProviderAccount.update({ where: { id: account.id }, data: { oauthState: null, oauthStateExpiresAt: null } });
  if (!code) return res.redirect(posCardSettingsUrl("error", firstString(req.query.error) ? "denied" : "no_code"));
  const provider = getCardProvider();
  if (!provider) return res.redirect(posCardSettingsUrl("error", "unavailable"));
  try {
    const tokens = await provider.exchangeCode({ code, codeVerifier: decrypt(account.oauthVerifierEnc ?? ""), redirectUri: oauthRedirectUri() });
    const other = await prisma.posCardProviderAccount.findFirst({
      where: { providerUserId: tokens.providerUserId, status: POS_CARD_ACCOUNT_STATUS.CONNECTED, id: { not: account.id } },
      select: { id: true },
    });
    if (other) return res.redirect(posCardSettingsUrl("error", "account_in_use"));
    const label = await provider.accountLabel(tokens.accessToken);
    await prisma.posCardProviderAccount.update({
      where: { id: account.id },
      data: {
        status: POS_CARD_ACCOUNT_STATUS.CONNECTED,
        providerUserId: tokens.providerUserId,
        accountLabel: label,
        liveMode: tokens.liveMode ? "live" : "test",
        accessTokenEnc: encrypt(tokens.accessToken),
        refreshTokenEnc: tokens.refreshToken ? encrypt(tokens.refreshToken) : null,
        tokenExpiresAt: expiresAtFrom(tokens, new Date()),
        tokenVersion: { increment: 1 },
        scope: tokens.scope,
        lastError: null,
        connectedAt: new Date(),
        oauthVerifierEnc: null,
      },
    });
    clearCardAccountCache(account.companyId);
    logPosActivity(context, { companyId: account.companyId, userId: null, staffId: account.connectedById ?? null, staffName: "" }, {
      action: POS_ACTIVITY.CARD_ACCOUNT_CONNECTED,
      summary: `Conectó la cuenta de Mercado Pago${label ? ` ${label}` : ""}`,
    });
    return res.redirect(posCardSettingsUrl("connected"));
  } catch (error) {
    console.error("[mercadopago oauth] exchange failed:", (error as Error)?.message);
    return res.redirect(posCardSettingsUrl("error", "exchange"));
  }
}

async function handleWebhook(req: Request, res: Response, context: KeystoneContext) {
  const ip = req.ip || "unknown";
  if (!perIp.hit(ip).ok) return res.status(429).send("Too many requests");
  const body = (req.body ?? {}) as Record<string, any>;
  const dataId = firstString(req.query["data.id"]) ?? (body.data?.id != null ? String(body.data.id) : null);
  const type = firstString(req.query.type) ?? (typeof body.type === "string" ? body.type : null);

  const secret = process.env.MP_WEBHOOK_SECRET?.trim() ?? "";
  if (!secret && process.env.NODE_ENV === "production") {
    console.warn("[mercadopago webhook] MP_WEBHOOK_SECRET is missing: notification ignored");
    return res.status(503).send("Webhook sin configurar");
  }
  if (secret) {
    const ok = verifyWebhookSignature({
      secret,
      signatureHeader: firstString(req.headers["x-signature"]),
      requestId: firstString(req.headers["x-request-id"]),
      dataId,
      nowMs: Date.now(),
    });
    if (!ok) return res.status(401).send("Firma inválida");
  }

  if (type !== "order" || !dataId) return res.status(200).json({ received: true, ignored: type });
  const userId = body.user_id != null ? String(body.user_id) : null;
  const provider = getCardProvider();
  if (!provider || !userId) return res.status(200).json({ received: true, ignored: "no_account" });

  const prisma = context.sudo().prisma as any;
  const account = await prisma.posCardProviderAccount.findFirst({
    where: { providerUserId: userId, status: POS_CARD_ACCOUNT_STATUS.CONNECTED },
    select: { companyId: true },
  });
  if (!account?.companyId) return res.status(200).json({ received: true, ignored: "unknown_account" });

  try {
    const charge = await handleOrderNotification(chargeDeps(context, provider), { orderId: dataId, companyId: account.companyId });
    await syncReturnRefunds(context, account.companyId, dataId);
    return res.status(200).json({ received: true, status: charge?.status ?? null });
  } catch (error) {
    console.error("[mercadopago webhook] processing failed:", dataId, (error as Error)?.message);
    return res.status(500).send("Error procesando la notificación");
  }
}

export default function registerMercadoPagoRoutes(app: Express, context: KeystoneContext) {
  app.get(CALLBACK_PATH, (req: Request, res: Response) => {
    handleCallback(req, res, context).catch((error) => {
      console.error("[mercadopago oauth]", error);
      res.redirect(posCardSettingsUrl("error", "server"));
    });
  });
  app.post(WEBHOOK_PATH, express.json({ limit: "64kb" }), (req: Request, res: Response) => {
    handleWebhook(req, res, context).catch((error) => {
      console.error("[mercadopago webhook]", error);
      res.status(500).send("Error");
    });
  });
}
