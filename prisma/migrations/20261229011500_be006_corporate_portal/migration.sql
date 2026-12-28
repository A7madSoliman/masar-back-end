-- BE-006 Corporate Portal hardening:
--   1. Isolate corporate_invite verification tokens per organization_member_id (ON DELETE CASCADE).
--   2. Add lookup indexes for per-member invite invalidation and invite-token acceptance.
--   3. Enforce defense-in-depth CHECK constraints on verification_tokens and organization_members.

-- AlterTable
ALTER TABLE "verification_tokens"
  ADD COLUMN "organization_member_id" UUID;

-- AddForeignKey
ALTER TABLE "verification_tokens"
  ADD CONSTRAINT "verification_tokens_organization_member_id_fkey"
  FOREIGN KEY ("organization_member_id") REFERENCES "organization_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "verification_tokens_organization_member_id_purpose_idx"
  ON "verification_tokens"("organization_member_id", "purpose");

CREATE INDEX "verification_tokens_purpose_token_hash_idx"
  ON "verification_tokens"("purpose", "token_hash");

-- Defense-in-depth CHECK constraints
ALTER TABLE "verification_tokens"
  ADD CONSTRAINT "verification_tokens_corporate_invite_member_check"
  CHECK (
    ("purpose" = 'corporate_invite' AND "organization_member_id" IS NOT NULL)
    OR ("purpose" <> 'corporate_invite' AND "organization_member_id" IS NULL)
  );

ALTER TABLE "organization_members"
  ADD CONSTRAINT "organization_members_invited_email_normalized_check"
  CHECK ("invited_email" = lower(btrim("invited_email")) AND length("invited_email") > 0);

ALTER TABLE "organization_members"
  ADD CONSTRAINT "organization_members_pending_unlinked_check"
  CHECK ("status" <> 'pending' OR ("user_id" IS NULL AND "joined_at" IS NULL));
