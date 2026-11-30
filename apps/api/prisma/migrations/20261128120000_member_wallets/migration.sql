-- D44: the member wallet. Additive only: new tables, new functions, new triggers; nothing existing
-- is changed. Part 1 is the generated table SQL (prisma migrate diff); parts 2 to 6 are
-- hand-written protections in the style of 20261102000100_database_protections (never regenerate).

-- 1. Tables.
CREATE TYPE "WalletEntryType" AS ENUM ('TOPUP', 'CASHOUT_SENT', 'CASHOUT_RETURNED', 'GROUP_PAYMENT', 'GROUP_PAYOUT');
CREATE TYPE "WalletCheckStatus" AS ENUM ('OK', 'ALERT');

-- CreateTable
CREATE TABLE "Wallet" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" UUID NOT NULL,

    CONSTRAINT "Wallet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletEntry" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "walletId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "type" "WalletEntryType" NOT NULL,
    "amount" INTEGER NOT NULL,
    "groupId" UUID,
    "refType" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "descriptionFr" TEXT NOT NULL,
    "descriptionEn" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "prevHash" TEXT NOT NULL,
    "hash" TEXT NOT NULL,

    CONSTRAINT "WalletEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletPosting" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "entryId" UUID NOT NULL,
    "account" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,

    CONSTRAINT "WalletPosting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletTopUp" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "walletId" UUID NOT NULL,
    "amount" INTEGER NOT NULL,
    "phoneSnapshot" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerRef" TEXT,
    "status" "PaymentStatus" NOT NULL DEFAULT 'CREATED',
    "operator" "Operator",
    "operatorRef" TEXT,
    "settledAt" TIMESTAMPTZ(3),

    CONSTRAINT "WalletTopUp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletCashOut" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "walletId" UUID NOT NULL,
    "amount" INTEGER NOT NULL,
    "phoneSnapshot" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerRef" TEXT,
    "status" "PaymentStatus" NOT NULL DEFAULT 'CREATED',
    "settledAt" TIMESTAMPTZ(3),

    CONSTRAINT "WalletCashOut_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletCheckRun" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ranAt" TIMESTAMPTZ(3) NOT NULL,
    "status" "WalletCheckStatus" NOT NULL,
    "walletsChecked" INTEGER NOT NULL,
    "problems" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "WalletCheckRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Wallet_userId_key" ON "Wallet"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "WalletEntry_hash_key" ON "WalletEntry"("hash");

-- CreateIndex
CREATE INDEX "WalletEntry_groupId_idx" ON "WalletEntry"("groupId");

-- CreateIndex
CREATE UNIQUE INDEX "WalletEntry_walletId_seq_key" ON "WalletEntry"("walletId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "WalletEntry_type_refType_refId_key" ON "WalletEntry"("type", "refType", "refId");

-- CreateIndex
CREATE INDEX "WalletPosting_entryId_idx" ON "WalletPosting"("entryId");

-- CreateIndex
CREATE INDEX "WalletPosting_account_idx" ON "WalletPosting"("account");

-- CreateIndex
CREATE UNIQUE INDEX "WalletTopUp_providerRef_key" ON "WalletTopUp"("providerRef");

-- CreateIndex
CREATE INDEX "WalletTopUp_walletId_status_idx" ON "WalletTopUp"("walletId", "status");

-- CreateIndex
CREATE INDEX "WalletTopUp_status_createdAt_idx" ON "WalletTopUp"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WalletCashOut_providerRef_key" ON "WalletCashOut"("providerRef");

-- CreateIndex
CREATE INDEX "WalletCashOut_walletId_status_idx" ON "WalletCashOut"("walletId", "status");

-- CreateIndex
CREATE INDEX "WalletCashOut_status_createdAt_idx" ON "WalletCashOut"("status", "createdAt");

-- CreateIndex
CREATE INDEX "WalletCheckRun_ranAt_idx" ON "WalletCheckRun"("ranAt");

-- AddForeignKey
ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletEntry" ADD CONSTRAINT "WalletEntry_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletPosting" ADD CONSTRAINT "WalletPosting_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "WalletEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletTopUp" ADD CONSTRAINT "WalletTopUp_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletCashOut" ADD CONSTRAINT "WalletCashOut_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 2. The wallet ledger is append-only for every role, the schema owner included (spec 2.5, D2).
-- Same function and stable SQLSTATE (NJL01) as the groups' ledger.
CREATE TRIGGER "WalletEntry_append_only"
  BEFORE UPDATE OR DELETE ON "WalletEntry"
  FOR EACH ROW EXECUTE FUNCTION njangi_forbid_change();
CREATE TRIGGER "WalletEntry_no_truncate"
  BEFORE TRUNCATE ON "WalletEntry"
  FOR EACH STATEMENT EXECUTE FUNCTION njangi_forbid_change();
CREATE TRIGGER "WalletPosting_append_only"
  BEFORE UPDATE OR DELETE ON "WalletPosting"
  FOR EACH ROW EXECUTE FUNCTION njangi_forbid_change();
CREATE TRIGGER "WalletPosting_no_truncate"
  BEFORE TRUNCATE ON "WalletPosting"
  FOR EACH STATEMENT EXECUTE FUNCTION njangi_forbid_change();

-- 3. Wallet chain (D44): seq is the wallet's previous seq + 1, starting at 1, and prevHash is the
-- previous hash, or SHA-256("njangitrust:wallet:" + userId) for the first entry. The hash itself
-- is verified by the daily wallet check and by the service.
CREATE OR REPLACE FUNCTION njangi_check_wallet_chain() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  previous_seq integer;
  previous_hash text;
  owner_id uuid;
BEGIN
  SELECT "seq", "hash" INTO previous_seq, previous_hash
    FROM "WalletEntry"
    WHERE "walletId" = NEW."walletId"
    ORDER BY "seq" DESC
    LIMIT 1;
  IF NOT FOUND THEN
    SELECT "userId" INTO owner_id FROM "Wallet" WHERE "id" = NEW."walletId";
    IF NEW."seq" <> 1 THEN
      RAISE EXCEPTION 'Wallet seq of wallet % must start at 1, got %', NEW."walletId", NEW."seq"
        USING ERRCODE = 'NJL02';
    END IF;
    IF NEW."prevHash" <> encode(sha256(convert_to('njangitrust:wallet:' || owner_id::text, 'UTF8')), 'hex') THEN
      RAISE EXCEPTION 'First entry of wallet % must chain to the genesis hash', NEW."walletId"
        USING ERRCODE = 'NJL02';
    END IF;
  ELSE
    IF NEW."seq" <> previous_seq + 1 THEN
      RAISE EXCEPTION 'Wallet seq of wallet % must be %, got %', NEW."walletId", previous_seq + 1, NEW."seq"
        USING ERRCODE = 'NJL02';
    END IF;
    IF NEW."prevHash" <> previous_hash THEN
      RAISE EXCEPTION 'Wallet entry % of wallet % does not chain to the previous hash', NEW."seq", NEW."walletId"
        USING ERRCODE = 'NJL02';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "WalletEntry_chain"
  BEFORE INSERT ON "WalletEntry"
  FOR EACH ROW EXECUTE FUNCTION njangi_check_wallet_chain();

-- 4. Double entry and no overdraft, both checked when the database transaction commits, after all
-- postings of the entry are written (2.5 invariant 1). The wallet account is a liability: its
-- postings sum to zero or below (credit), so a positive sum would be money the member does not have.
CREATE OR REPLACE FUNCTION njangi_check_wallet_postings() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  total bigint;
  held bigint;
BEGIN
  SELECT COALESCE(SUM("amount"), 0) INTO total
    FROM "WalletPosting"
    WHERE "entryId" = NEW."entryId";
  IF total <> 0 THEN
    RAISE EXCEPTION 'Postings of wallet entry % sum to %, not zero', NEW."entryId", total
      USING ERRCODE = 'NJL03';
  END IF;
  IF NEW."account" LIKE 'wallet:user:%' THEN
    SELECT COALESCE(SUM("amount"), 0) INTO held
      FROM "WalletPosting"
      WHERE "account" = NEW."account";
    IF held > 0 THEN
      RAISE EXCEPTION 'Wallet % would go below zero', NEW."account"
        USING ERRCODE = 'NJW01';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "WalletPosting_balanced"
  AFTER INSERT ON "WalletPosting"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION njangi_check_wallet_postings();

-- 5. Value checks and one-of constraints.
ALTER TABLE "WalletPosting" ADD CONSTRAINT "WalletPosting_amount_not_zero" CHECK ("amount" <> 0);
ALTER TABLE "WalletEntry" ADD CONSTRAINT "WalletEntry_seq_positive" CHECK ("seq" >= 1);
ALTER TABLE "WalletEntry" ADD CONSTRAINT "WalletEntry_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "WalletEntry" ADD CONSTRAINT "WalletEntry_ref_not_empty"
  CHECK ("refType" <> '' AND "refId" <> '');
-- One Mobile Money operation is at most 1 000 000 FCFA (owner, 2026-11-28).
ALTER TABLE "WalletTopUp" ADD CONSTRAINT "WalletTopUp_amount_range"
  CHECK ("amount" > 0 AND "amount" <= 1000000);
ALTER TABLE "WalletCashOut" ADD CONSTRAINT "WalletCashOut_amount_range"
  CHECK ("amount" > 0 AND "amount" <= 1000000);
ALTER TABLE "WalletCheckRun" ADD CONSTRAINT "WalletCheckRun_walletsChecked_non_negative"
  CHECK ("walletsChecked" >= 0);
-- One cash-out in progress per wallet (an EXPIRED one, answer lost, still counts).
CREATE UNIQUE INDEX "WalletCashOut_one_in_progress"
  ON "WalletCashOut" ("walletId") WHERE "status" IN ('CREATED', 'PENDING', 'EXPIRED');

-- 6. Privileges (D2): the API's role may read and insert wallet ledger rows, never change,
-- delete or truncate them. Guarded so it runs where the role doesn't exist (CI). The default
-- privileges of the first migration already gave the other wallet tables read and write.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'njangi_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "Wallet", "WalletTopUp", "WalletCashOut", "WalletCheckRun"
      TO njangi_app;
    GRANT SELECT, INSERT ON "WalletEntry", "WalletPosting" TO njangi_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON "WalletEntry", "WalletPosting" FROM njangi_app;
    REVOKE TRUNCATE ON "Wallet", "WalletTopUp", "WalletCashOut", "WalletCheckRun" FROM njangi_app;
  END IF;
END
$$;
