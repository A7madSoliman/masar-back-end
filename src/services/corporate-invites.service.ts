import { env } from "../config/env.js";
import type { Env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import type { CorporateRole, MemberStatus } from "../generated/prisma/enums.js";
import type { CorporateContext } from "../types/express.js";
import { AppError } from "../utils/app-error.js";
import {
  generateRandomToken,
  hashCorporateInviteToken,
} from "../utils/crypto.js";
import {
  createDemoAccountRestrictedError,
  isProtectedDemoEmail,
} from "../utils/demo-account.js";
import {
  INVITE_TOKEN_REGEX,
  type InviteCorporateMemberBody,
} from "../validators/corporate.validator.js";
import type { ActiveOrganizationMembershipDto } from "./auth.service.js";
import {
  computeMemberSummary,
  createInvalidTransitionError,
  isPrismaUniqueError,
  lockMemberInOrg,
  lockOrgAndVerifyAdmin,
  mapMemberDto,
  MEMBER_DTO_SELECT,
  type CorporateMemberDto,
  type CorporateMemberSummaryDto,
  type MemberDtoRow,
} from "./corporate-members.service.js";
import type { SupportedEmailLocale } from "../utils/email-sanitize.js";
import { redactMailError } from "./mail/mail-transport.js";
import type { MailTransport } from "./mail/mail-transport.js";
import {
  createDefaultCorporateInviteDispatcher,
  createEmailDeliveryUnavailableError,
  type CorporateInviteDispatcher,
} from "./notification.service.js";

export const DEFAULT_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_INVITE_RESEND_COOLDOWN_MS = 60 * 1000;

export interface CorporateInvitesServiceOptions {
  nodeEnv?: Env["NODE_ENV"];
  now?: () => Date;
  otpPepper?: string;
  inviteTtlMs?: number;
  inviteResendCooldownMs?: number;
  inviteDispatcher?: CorporateInviteDispatcher;
  mailTransport?: MailTransport;
  frontendOrigin?: string;
  protectedDemoEmails?: ReadonlySet<string>;
}

function createInvalidInviteError(): AppError {
  return new AppError({
    statusCode: 400,
    code: "INVALID_OR_EXPIRED_INVITE",
    message: "Invitation token is invalid or has expired",
  });
}

function mapDuplicateMemberError(status: MemberStatus): AppError {
  if (status === "active") {
    return new AppError({
      statusCode: 409,
      code: "MEMBER_ALREADY_ACTIVE",
      message: "This email already belongs to an active organization member",
    });
  }
  if (status === "pending") {
    return new AppError({
      statusCode: 409,
      code: "MEMBER_ALREADY_PENDING",
      message: "An invitation is already pending for this email",
    });
  }
  return new AppError({
    statusCode: 409,
    code: "MEMBER_ALREADY_DISABLED",
    message:
      "This email belongs to a disabled member; reactivate them instead of inviting again",
  });
}

export function createCorporateInvitesService(
  options: CorporateInvitesServiceOptions = {},
) {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const getNow = options.now ?? (() => new Date());
  const otpPepper = options.otpPepper ?? env.OTP_PEPPER;
  const inviteTtlMs = options.inviteTtlMs ?? DEFAULT_INVITE_TTL_MS;
  const inviteResendCooldownMs =
    options.inviteResendCooldownMs ?? DEFAULT_INVITE_RESEND_COOLDOWN_MS;
  const protectedDemoEmails =
    options.protectedDemoEmails ?? env.PROTECTED_DEMO_EMAILS;
  const inviteDispatcher =
    options.inviteDispatcher ??
    createDefaultCorporateInviteDispatcher(nodeEnv, {
      mailTransport: options.mailTransport,
      frontendOrigin: options.frontendOrigin,
    });

  async function dispatchInvite(
    payload: Parameters<CorporateInviteDispatcher>[0],
    throwOnError: boolean,
  ): Promise<void> {
    try {
      await inviteDispatcher(payload);
    } catch (err) {
      console.error("[corporate-mail]", {
        event: "corporate_invite_dispatch_failed",
        organizationId: payload.organizationId,
        memberId: payload.memberId,
        isResend: payload.isResend,
        ...redactMailError(err),
      });
      if (throwOnError) throw createEmailDeliveryUnavailableError();
    }
  }

  async function inviteMember(
    ctx: CorporateContext,
    actorUserId: string,
    input: InviteCorporateMemberBody,
    opts?: { locale?: SupportedEmailLocale; actorEmail?: string },
  ): Promise<{
    member: CorporateMemberDto;
    summary: CorporateMemberSummaryDto;
  }> {
    if (
      isProtectedDemoEmail(ctx.invitedEmail, protectedDemoEmails) ||
      isProtectedDemoEmail(opts?.actorEmail, protectedDemoEmails)
    ) {
      throw createDemoAccountRestrictedError(
        "Sending corporate invitations is disabled for the shared portfolio demo account",
      );
    }

    if (isProtectedDemoEmail(input.email, protectedDemoEmails)) {
      throw createDemoAccountRestrictedError(
        "Sending corporate invitations to a protected portfolio demo account is not permitted",
      );
    }

    const result = await prisma.$transaction(async (tx) => {
      const { organizationName } = await lockOrgAndVerifyAdmin(tx, ctx);
      const now = getNow();

      const existing = await tx.organizationMember.findUnique({
        where: {
          organizationId_invitedEmail: {
            organizationId: ctx.organizationId,
            invitedEmail: input.email,
          },
        },
        select: { status: true },
      });
      if (existing) throw mapDuplicateMemberError(existing.status);

      let created: MemberDtoRow;
      try {
        created = await tx.organizationMember.create({
          data: {
            organizationId: ctx.organizationId,
            userId: null,
            invitedEmail: input.email,
            displayName: input.fullName ?? null,
            role: input.role,
            status: "pending",
            invitedByUserId: actorUserId,
            invitedAt: now,
            joinedAt: null,
          },
          select: MEMBER_DTO_SELECT,
        });
      } catch (err) {
        if (isPrismaUniqueError(err)) {
          throw mapDuplicateMemberError("pending");
        }
        throw err;
      }

      const rawToken = generateRandomToken(32);
      const tokenHash = hashCorporateInviteToken({
        email: input.email,
        token: rawToken,
        pepper: otpPepper,
      });
      const expiresAt = new Date(now.getTime() + inviteTtlMs);

      await tx.verificationToken.create({
        data: {
          userId: null,
          organizationMemberId: created.id,
          email: input.email,
          purpose: "corporate_invite",
          tokenHash,
          expiresAt,
          createdAt: now,
        },
      });

      const summary = await computeMemberSummary(tx, ctx.organizationId);
      return {
        member: mapMemberDto(created, 0, summary.activeAdmins),
        summary,
        dispatch: {
          email: input.email,
          organizationId: ctx.organizationId,
          organizationName,
          memberId: created.id,
          role: created.role,
          token: rawToken,
          expiresAt,
          isResend: false,
          locale: opts?.locale,
        },
      };
    });

    await dispatchInvite(result.dispatch, false);
    return { member: result.member, summary: result.summary };
  }

  async function resendInvite(
    ctx: CorporateContext,
    actorUserId: string,
    memberId: string,
    opts?: { locale?: SupportedEmailLocale; actorEmail?: string },
  ): Promise<{ member: CorporateMemberDto; expiresAt: string }> {
    if (
      isProtectedDemoEmail(ctx.invitedEmail, protectedDemoEmails) ||
      isProtectedDemoEmail(opts?.actorEmail, protectedDemoEmails)
    ) {
      throw createDemoAccountRestrictedError(
        "Resending corporate invitations is disabled for the shared portfolio demo account",
      );
    }

    const result = await prisma.$transaction(async (tx) => {
      const { organizationName } = await lockOrgAndVerifyAdmin(tx, ctx);
      const member = await lockMemberInOrg(tx, ctx.organizationId, memberId);

      if (isProtectedDemoEmail(member.invitedEmail, protectedDemoEmails)) {
        throw createDemoAccountRestrictedError(
          "Resending corporate invitations to a protected portfolio demo account is not permitted",
        );
      }

      if (member.status !== "pending") {
        throw createInvalidTransitionError(
          "Only pending invitations can be resent",
        );
      }

      const now = getNow();
      if (inviteResendCooldownMs > 0) {
        const latestToken = await tx.verificationToken.findFirst({
          where: {
            organizationMemberId: member.id,
            purpose: "corporate_invite",
          },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true },
        });
        if (
          latestToken &&
          now.getTime() - latestToken.createdAt.getTime() <
            inviteResendCooldownMs
        ) {
          throw new AppError({
            statusCode: 429,
            code: "INVITE_RESEND_COOLDOWN",
            message: "Please wait before resending this invitation",
          });
        }
      }

      await tx.verificationToken.updateMany({
        where: {
          organizationMemberId: member.id,
          purpose: "corporate_invite",
          consumedAt: null,
        },
        data: { consumedAt: now },
      });

      const rawToken = generateRandomToken(32);
      const tokenHash = hashCorporateInviteToken({
        email: member.invitedEmail,
        token: rawToken,
        pepper: otpPepper,
      });
      const expiresAt = new Date(now.getTime() + inviteTtlMs);

      await tx.verificationToken.create({
        data: {
          userId: null,
          organizationMemberId: member.id,
          email: member.invitedEmail,
          purpose: "corporate_invite",
          tokenHash,
          expiresAt,
          createdAt: now,
        },
      });

      const updated = await tx.organizationMember.update({
        where: { id: member.id },
        data: { invitedAt: now, invitedByUserId: actorUserId },
        select: MEMBER_DTO_SELECT,
      });

      const summary = await computeMemberSummary(tx, ctx.organizationId);
      return {
        member: mapMemberDto(updated, 0, summary.activeAdmins),
        expiresAt: expiresAt.toISOString(),
        dispatch: {
          email: updated.invitedEmail,
          organizationId: ctx.organizationId,
          organizationName,
          memberId: updated.id,
          role: updated.role,
          token: rawToken,
          expiresAt,
          isResend: true,
          locale: opts?.locale,
        },
      };
    });

    await dispatchInvite(result.dispatch, true);
    return { member: result.member, expiresAt: result.expiresAt };
  }

  async function cancelInvite(
    ctx: CorporateContext,
    memberId: string,
  ): Promise<{
    cancelledMemberId: string;
    summary: CorporateMemberSummaryDto;
  }> {
    return prisma.$transaction(async (tx) => {
      await lockOrgAndVerifyAdmin(tx, ctx);
      const member = await lockMemberInOrg(tx, ctx.organizationId, memberId);

      if (member.status !== "pending") {
        throw createInvalidTransitionError(
          "Only pending invitations can be cancelled",
        );
      }

      await tx.verificationToken.deleteMany({
        where: {
          organizationMemberId: member.id,
          purpose: "corporate_invite",
        },
      });
      await tx.organizationMember.delete({ where: { id: member.id } });

      const summary = await computeMemberSummary(tx, ctx.organizationId);
      return { cancelledMemberId: member.id, summary };
    });
  }

  async function acceptInvitation(
    actorUserId: string,
    rawToken: string,
  ): Promise<{ membership: ActiveOrganizationMembershipDto }> {
    if (!INVITE_TOKEN_REGEX.test(rawToken)) {
      throw createInvalidInviteError();
    }

    return prisma.$transaction(async (tx) => {
      // Strict lock order: users -> organizations -> organization_members -> verification_tokens.
      const userRows = await tx.$queryRaw<
        Array<{ id: string; email: string; email_verified_at: Date | null }>
      >`
        SELECT id, email, email_verified_at FROM users WHERE id = ${actorUserId}::uuid FOR UPDATE
      `;
      const user = userRows[0];
      if (!user) {
        throw new AppError({
          statusCode: 401,
          code: "UNAUTHORIZED",
          message: "Authentication required",
        });
      }
      if (user.email_verified_at === null) {
        throw new AppError({
          statusCode: 403,
          code: "EMAIL_VERIFICATION_REQUIRED",
          message: "Please verify your email address before accepting invites",
        });
      }

      const normalizedEmail = user.email.trim().toLowerCase();
      const tokenHash = hashCorporateInviteToken({
        email: normalizedEmail,
        token: rawToken,
        pepper: otpPepper,
      });

      const candidateToken = await tx.verificationToken.findFirst({
        where: {
          purpose: "corporate_invite",
          email: normalizedEmail,
          tokenHash,
          consumedAt: null,
          expiresAt: { gt: getNow() },
          organizationMemberId: { not: null },
        },
        select: {
          id: true,
          organizationMemberId: true,
          organizationMember: { select: { organizationId: true } },
        },
      });
      if (
        !candidateToken?.organizationMemberId ||
        !candidateToken.organizationMember
      ) {
        throw createInvalidInviteError();
      }

      const orgId = candidateToken.organizationMember.organizationId;
      const memberId = candidateToken.organizationMemberId;

      const orgRows = await tx.$queryRaw<Array<{ id: string; name: string }>>`
        SELECT id, name FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE
      `;
      const org = orgRows[0];
      if (!org) throw createInvalidInviteError();

      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM organization_members WHERE id = ${memberId}::uuid FOR UPDATE
      `;

      const now = getNow();
      const [freshToken, member] = await Promise.all([
        tx.verificationToken.findUnique({
          where: { id: candidateToken.id },
          select: { consumedAt: true, expiresAt: true },
        }),
        tx.organizationMember.findUnique({
          where: { id: memberId },
          select: {
            id: true,
            organizationId: true,
            userId: true,
            invitedEmail: true,
            role: true,
            status: true,
          },
        }),
      ]);

      if (
        !freshToken ||
        freshToken.consumedAt !== null ||
        freshToken.expiresAt.getTime() <= now.getTime() ||
        !member ||
        member.status !== "pending" ||
        member.userId !== null ||
        member.invitedEmail !== normalizedEmail
      ) {
        throw createInvalidInviteError();
      }

      const existingMembership = await tx.organizationMember.findFirst({
        where: { organizationId: orgId, userId: user.id },
        select: { id: true },
      });
      if (existingMembership) {
        throw mapDuplicateMemberError("active");
      }

      let activated: {
        id: string;
        organizationId: string;
        role: CorporateRole;
        joinedAt: Date | null;
      };
      try {
        activated = await tx.organizationMember.update({
          where: { id: member.id },
          data: { userId: user.id, status: "active", joinedAt: now },
          select: {
            id: true,
            organizationId: true,
            role: true,
            joinedAt: true,
          },
        });
      } catch (err) {
        if (isPrismaUniqueError(err)) throw mapDuplicateMemberError("active");
        throw err;
      }

      await tx.verificationToken.updateMany({
        where: {
          organizationMemberId: member.id,
          purpose: "corporate_invite",
          consumedAt: null,
        },
        data: { consumedAt: now },
      });

      return {
        membership: {
          memberId: activated.id,
          organizationId: activated.organizationId,
          organizationName: org.name,
          role: activated.role,
          status: "active",
          joinedAt: activated.joinedAt?.toISOString() ?? null,
        },
      };
    });
  }

  return {
    inviteMember,
    resendInvite,
    cancelInvite,
    acceptInvitation,
  };
}

export type CorporateInvitesService = ReturnType<
  typeof createCorporateInvitesService
>;
