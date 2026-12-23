-- Each balance now has a list of accounts to deposit to. The single account already typed becomes the first of its list.
ALTER TABLE "PosServiceAccount" ADD COLUMN IF NOT EXISTS "rechargesDepositAccounts" JSONB DEFAULT '[]',
ADD COLUMN IF NOT EXISTS "servicesDepositAccounts" JSONB DEFAULT '[]';

UPDATE "PosServiceAccount"
SET "rechargesDepositAccounts" = jsonb_build_array(jsonb_build_object('bank', "depositRechargesBank", 'holder', "depositRechargesHolder", 'clabe', "depositRechargesClabe"))
WHERE "depositRechargesClabe" IS NOT NULL AND COALESCE("rechargesDepositAccounts", '[]') = '[]';

UPDATE "PosServiceAccount"
SET "servicesDepositAccounts" = jsonb_build_array(jsonb_build_object('bank', "depositServicesBank", 'holder', "depositServicesHolder", 'clabe', "depositServicesClabe"))
WHERE "depositServicesClabe" IS NOT NULL AND COALESCE("servicesDepositAccounts", '[]') = '[]';
