import { createHash, randomBytes } from "node:crypto";
import { BusinessMemberRole, BusinessMemberStatus, BusinessInvitationStatus, BusinessStatus, BusinessVerificationStatus, Prisma } from "@prisma/client";
import { prisma } from "../database/prisma";
import { AppError } from "../utils/AppError";

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const makeToken = () => randomBytes(32).toString("base64url");
const slugify = (value: string) => value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);

type Context = { ipAddress?: string; userAgent?: string };
const ownerAdmin = [BusinessMemberRole.OWNER, BusinessMemberRole.ADMINISTRATOR];

async function membershipFor(businessId: string, userId: string) {
  const membership = await prisma.businessMembership.findUnique({
    where: { businessId_userId: { businessId, userId } },
    include: { business: true },
  });
  if (!membership || membership.status !== BusinessMemberStatus.ACTIVE || membership.business.status !== BusinessStatus.ACTIVE) {
    throw AppError.notFound("Business not found", "BUSINESS_NOT_FOUND");
  }
  return membership;
}

function requireRole(role: BusinessMemberRole, allowed: BusinessMemberRole[]) {
  if (!allowed.includes(role)) throw AppError.forbidden("You do not have permission to perform this business action", "BUSINESS_PERMISSION_DENIED");
}

async function logBusiness(businessId: string, actorId: string, action: string, context: Context, metadata?: Prisma.InputJsonValue) {
  await prisma.businessAuditLog.create({
    data: { businessId, actorId, action, ipAddress: context.ipAddress, userAgent: context.userAgent, ...(metadata ? { metadata } : {}) },
  });
}

export const businessService = {
  async organisationContextForUser(userId: string, activeOrganisationId?: string) {
    const rows = await prisma.businessMembership.findMany({
      where: { userId, status: { not: BusinessMemberStatus.REMOVED } },
      include: { business: true },
      orderBy: { createdAt: "asc" },
    });
    const selected = activeOrganisationId
      ? rows.find(({ business, status }) => business.id === activeOrganisationId && status === BusinessMemberStatus.ACTIVE && business.status === BusinessStatus.ACTIVE)
      : undefined;
    if (activeOrganisationId && !selected) {
      throw AppError.forbidden("The selected organisation is not an active membership of this MAX Account", "ORGANISATION_CONTEXT_NOT_AVAILABLE");
    }
    return {
      userId,
      activeOrganisationId: selected?.business.id ?? null,
      organisations: rows.map(({ id, business, role, status, createdAt }) => ({
        id: business.id,
        businessId: business.businessId,
        name: business.displayName,
        legalName: business.legalName,
        organisationType: business.businessType.trim().toUpperCase() === "EDUCATION" ? "EDUCATION" : "BUSINESS",
        businessType: business.businessType,
        status: business.status,
        verificationStatus: business.verificationStatus,
        logoUrl: business.logoUrl,
        membership: {
          id,
          role,
          status,
          isActive: status === BusinessMemberStatus.ACTIVE && business.status === BusinessStatus.ACTIVE,
          joinedAt: createdAt,
        },
      })),
    };
  },

  async uploadOrganisationLogo(businessId: string, userId: string, contentType: string, base64Data: string, context: Context) {
    const membership = await membershipFor(businessId, userId);
    requireRole(membership.role, ownerAdmin);
    const normalizedType = contentType.toLowerCase().trim();
    const allowed = new Set(["image/png", "image/jpeg", "image/webp"]);
    if (!allowed.has(normalizedType)) throw AppError.badRequest("Organisation logo must be PNG, JPEG, or WebP", "UNSUPPORTED_LOGO_TYPE");
    const dataUrlType = base64Data.match(/^data:([^;]+);base64,/i)?.[1]?.toLowerCase();
    if (dataUrlType && dataUrlType !== normalizedType) throw AppError.badRequest("Logo content type does not match the uploaded data", "LOGO_CONTENT_TYPE_MISMATCH");
    const clean = base64Data.replace(/^data:[^;]+;base64,/i, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 === 1) throw AppError.badRequest("Logo data must be valid base64", "INVALID_LOGO_DATA");
    const data = Buffer.from(clean, "base64");
    if (!data.length || data.length > 512 * 1024) throw AppError.badRequest("Organisation logo must be 512 KB or smaller", "LOGO_TOO_LARGE");
    const validSignature =
      (normalizedType === "image/png" && data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) ||
      (normalizedType === "image/jpeg" && data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) ||
      (normalizedType === "image/webp" && data.length >= 12 && data.toString("ascii",0,4) === "RIFF" && data.toString("ascii",8,12) === "WEBP");
    if (!validSignature) throw AppError.badRequest("Uploaded data is not a valid PNG, JPEG, or WebP image", "INVALID_LOGO_CONTENT");
    const logoUrl = `${(process.env.PUBLIC_AUTH_URL || "https://auth.max-ai.name.ng").replace(/\/$/, "")}/api/v1/businesses/${encodeURIComponent(businessId)}/logo`;
    await prisma.$transaction(async (tx) => {
      await tx.businessLogo.upsert({
        where: { businessId },
        create: { businessId, data, contentType: normalizedType },
        update: { data, contentType: normalizedType },
      });
      await tx.business.update({ where: { id: businessId }, data: { logoUrl } });
    });
    await logBusiness(businessId, userId, "ORGANISATION_LOGO_UPLOADED", context, { contentType: normalizedType, bytes: data.length });
    return { logoUrl };
  },

  async removeOrganisationLogo(businessId: string, userId: string, context: Context) {
    const membership = await membershipFor(businessId, userId);
    requireRole(membership.role, ownerAdmin);
    await prisma.$transaction(async (tx) => {
      await tx.businessLogo.deleteMany({ where: { businessId } });
      await tx.business.update({ where: { id: businessId }, data: { logoUrl: null } });
    });
    await logBusiness(businessId, userId, "ORGANISATION_LOGO_REMOVED", context);
    return { removed: true };
  },

  async publicOrganisationLogo(businessId: string) {
    const logo = await prisma.businessLogo.findUnique({
      where: { businessId },
      include: { business: { select: { status: true } } },
    });
    if (!logo || logo.business.status !== BusinessStatus.ACTIVE) return null;
    return { data: Buffer.from(logo.data), contentType: logo.contentType };
  },
  async listForUser(userId: string) {
    const rows = await prisma.businessMembership.findMany({
      where: { userId, status: BusinessMemberStatus.ACTIVE, business: { status: BusinessStatus.ACTIVE } },
      include: { business: true },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(({ id, business, role, status, createdAt }) => ({
      ...this.safeBusiness(business),
      role,
      membershipId: id,
      membershipStatus: status,
      isActive: status === BusinessMemberStatus.ACTIVE && business.status === BusinessStatus.ACTIVE,
      joinedAt: createdAt,
    }));
  },

  async create(userId: string, input: {
    legalName: string; displayName: string; handle?: string; email: string; phone: string;
    country: string; address: string; businessType: string; websiteUrl?: string; logoUrl?: string; description?: string; registrationNumber?: string;
  }, context: Context) {
    const handle = slugify(input.handle || input.displayName);
    if (handle.length < 3) throw AppError.badRequest("Choose a business handle with at least 3 letters or numbers", "INVALID_BUSINESS_HANDLE");
    if (await prisma.business.findUnique({ where: { handle } })) throw AppError.conflict("That business handle is already in use", "BUSINESS_HANDLE_TAKEN");
    const normalizedLegalName = input.legalName.trim();
    const country = input.country.trim().toUpperCase();
    const duplicateByOwner = await prisma.business.findFirst({
      where: { ownerId: userId, country, legalName: { equals: normalizedLegalName, mode: "insensitive" }, status: { not: BusinessStatus.DEACTIVATED } },
      select: { id: true },
    });
    if (duplicateByOwner) throw AppError.conflict("You already own a business with this legal name in that country. Add another property to the existing business instead.", "DUPLICATE_BUSINESS");
    if (input.registrationNumber?.trim()) {
      const duplicateRegistration = await prisma.business.findFirst({
        where: { country, registrationNumber: { equals: input.registrationNumber.trim(), mode: "insensitive" }, status: { not: BusinessStatus.DEACTIVATED } },
        select: { id: true },
      });
      if (duplicateRegistration) throw AppError.conflict("A business with that registration number already exists in this country.", "DUPLICATE_BUSINESS_REGISTRATION");
    }
    const rawVerificationToken = makeToken();
    const businessId = `maxbiz_${randomBytes(10).toString("hex")}`;
    const business = await prisma.$transaction(async (tx) => {
      const created = await tx.business.create({
        data: {
          businessId, handle, legalName: input.legalName.trim(), displayName: input.displayName.trim(),
          email: input.email.trim().toLowerCase(), phone: input.phone.trim(), country, address: input.address.trim(),
          businessType: input.businessType.trim(), websiteUrl: input.websiteUrl?.trim() || null, logoUrl: input.logoUrl?.trim() || null,
          description: input.description?.trim() || null, registrationNumber: input.registrationNumber?.trim() || null,
          ownerId: userId, verificationStatus: "PENDING", emailVerificationTokenHash: tokenHash(rawVerificationToken),
          emailVerificationExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          memberships: { create: { userId, role: BusinessMemberRole.OWNER } },
        },
      });
      await tx.businessAuditLog.create({ data: { businessId: created.id, actorId: userId, action: "BUSINESS_CREATED", ipAddress: context.ipAddress, userAgent: context.userAgent, metadata: { handle, businessId } } });
      return created;
    });
    return { business: this.safeBusiness(business), verificationToken: rawVerificationToken };
  },

  safeBusiness<T extends Record<string, any>>(business: T) {
    const { emailVerificationTokenHash, emailVerificationExpiresAt, ...safe } = business;
    return safe;
  },

  async getPublicProfileByHandle(handle: string) {
    const business = await prisma.business.findFirst({
      where: {
        handle,
        status: BusinessStatus.ACTIVE,
        publicProfileEnabled: true,
        publicProfilePublishedAt: { not: null },
      },
      select: {
        businessId: true,
        handle: true,
        displayName: true,
        businessType: true,
        country: true,
        websiteUrl: true,
        logoUrl: true,
        description: true,
        publicProfileTagline: true,
        publicProfileMission: true,
        publicProfileLaunchDate: true,
        publicProfileServices: true,
        publicProfileSocialLinks: true,
        publicProfilePublishedAt: true,
      },
    });
    return business;
  },

  async get(businessId: string, userId: string) {
    const membership = await membershipFor(businessId, userId);
    return { ...this.safeBusiness(membership.business), role: membership.role, membership: { id: membership.id, status: membership.status, isActive: true, joinedAt: membership.createdAt } };
  },

  async update(businessId: string, userId: string, input: {
    legalName?: string; displayName?: string; address?: string | null; email?: string; phone?: string; country?: string;
    businessType?: string; websiteUrl?: string | null; logoUrl?: string | null; description?: string | null; registrationNumber?: string | null;
    publicProfileEnabled?: boolean; publicProfileTagline?: string | null; publicProfileMission?: string | null;
    publicProfileLaunchDate?: string | null; publicProfileServices?: string[]; publicProfileSocialLinks?: Prisma.InputJsonValue | null;
  }, context: Context) {
    const membership = await membershipFor(businessId, userId);
    requireRole(membership.role, ownerAdmin);
    const data: Prisma.BusinessUpdateInput = {};
    const requiresReverification =
      (input.legalName !== undefined && input.legalName.trim() !== membership.business.legalName) ||
      (input.displayName !== undefined && input.displayName.trim() !== membership.business.displayName) ||
      (input.address !== undefined && (input.address?.trim() || null) !== membership.business.address) ||
      (input.country !== undefined && input.country.trim().toUpperCase() !== membership.business.country) ||
      (input.businessType !== undefined && input.businessType.trim() !== membership.business.businessType) ||
      (input.registrationNumber !== undefined && (input.registrationNumber?.trim() || null) !== membership.business.registrationNumber);
    if (requiresReverification) data.verificationStatus = BusinessVerificationStatus.PENDING;
    let verificationToken: string | undefined;
    if (input.legalName !== undefined) data.legalName = input.legalName.trim();
    if (input.displayName !== undefined) data.displayName = input.displayName.trim();
    if (input.address !== undefined) data.address = input.address?.trim() || null;
    if (input.email !== undefined) {
      const nextEmail = input.email.trim().toLowerCase();
      if (nextEmail !== membership.business.email) {
        verificationToken = makeToken();
        data.email = nextEmail;
        data.emailVerifiedAt = null;
        data.emailVerificationTokenHash = tokenHash(verificationToken);
        data.emailVerificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
      }
    }
    if (input.phone !== undefined) data.phone = input.phone.trim();
    if (input.country !== undefined) data.country = input.country.trim().toUpperCase();
    if (input.address !== undefined) data.address = input.address?.trim() || null;
    if (input.businessType !== undefined) data.businessType = input.businessType.trim();
    if (input.websiteUrl !== undefined) data.websiteUrl = input.websiteUrl?.trim() || null;
    if (input.logoUrl !== undefined) data.logoUrl = input.logoUrl?.trim() || null;
    if (input.description !== undefined) data.description = input.description?.trim() || null;
    if (input.registrationNumber !== undefined) data.registrationNumber = input.registrationNumber?.trim() || null;
    if (input.publicProfileEnabled !== undefined) {
      data.publicProfileEnabled = input.publicProfileEnabled;
      data.publicProfilePublishedAt = input.publicProfileEnabled ? (membership.business.publicProfilePublishedAt ?? new Date()) : null;
    }
    if (input.publicProfileTagline !== undefined) data.publicProfileTagline = input.publicProfileTagline?.trim() || null;
    if (input.publicProfileMission !== undefined) data.publicProfileMission = input.publicProfileMission?.trim() || null;
    if (input.publicProfileLaunchDate !== undefined) data.publicProfileLaunchDate = input.publicProfileLaunchDate ? new Date(`${input.publicProfileLaunchDate}T00:00:00.000Z`) : null;
    if (input.publicProfileServices !== undefined) data.publicProfileServices = input.publicProfileServices.map((service) => service.trim()).filter(Boolean);
    if (input.publicProfileSocialLinks !== undefined) data.publicProfileSocialLinks = input.publicProfileSocialLinks ?? Prisma.JsonNull;
    const updated = await prisma.business.update({ where: { id: businessId }, data });
    await logBusiness(businessId, userId, "BUSINESS_PROFILE_UPDATED", context, { requiresReverification });
    return { business: this.safeBusiness(updated), verificationToken };
  },

  async resendEmailVerification(businessId: string, userId: string, context: Context) {
    const membership = await membershipFor(businessId, userId);
    requireRole(membership.role, ownerAdmin);
    if (membership.business.emailVerifiedAt) throw AppError.conflict("This business email is already verified", "BUSINESS_EMAIL_ALREADY_VERIFIED");
    const verificationToken = makeToken();
    const business = await prisma.business.update({
      where: { id: businessId },
      data: { emailVerificationTokenHash: tokenHash(verificationToken), emailVerificationExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) },
    });
    await logBusiness(businessId, userId, "BUSINESS_EMAIL_VERIFICATION_RESENT", context);
    return { business: this.safeBusiness(business), verificationToken };
  },

  async verifyEmail(businessId: string, token: string, context: Context) {
    const business = await prisma.business.findUnique({ where: { id: businessId } });
    if (!business || !business.emailVerificationTokenHash || !business.emailVerificationExpiresAt ||
      business.emailVerificationExpiresAt <= new Date() || business.emailVerificationTokenHash !== tokenHash(token)) {
      throw AppError.badRequest("This business email verification link is invalid or has expired", "BUSINESS_EMAIL_TOKEN_INVALID");
    }
    const claimed = await prisma.business.updateMany({
      where: {
        id: businessId,
        emailVerificationTokenHash: tokenHash(token),
        emailVerificationExpiresAt: { gt: new Date() },
        emailVerifiedAt: null,
      },
      data: { emailVerifiedAt: new Date(), emailVerificationTokenHash: null, emailVerificationExpiresAt: null },
    });
    if (claimed.count !== 1) throw AppError.conflict("This business email verification link has already been used", "BUSINESS_EMAIL_TOKEN_USED");
    const updated = await prisma.business.findUnique({ where: { id: businessId } });
    if (!updated) throw AppError.notFound("Business not found", "BUSINESS_NOT_FOUND");
    await logBusiness(businessId, business.ownerId, "BUSINESS_EMAIL_VERIFIED", context);
    return this.safeBusiness(updated);
  },

  async listMembers(businessId: string, userId: string) {
    const membership = await membershipFor(businessId, userId);
    requireRole(membership.role, [BusinessMemberRole.OWNER, BusinessMemberRole.ADMINISTRATOR, BusinessMemberRole.MANAGER, BusinessMemberRole.VIEWER, BusinessMemberRole.MEMBER, BusinessMemberRole.DEVELOPER]);
    return prisma.businessMembership.findMany({
      where: { businessId, status: { not: BusinessMemberStatus.REMOVED } },
      select: { id: true, role: true, status: true, createdAt: true, updatedAt: true, user: { select: { id: true, username: true, fullName: true, displayName: true, email: true, avatarUrl: true } } },
      orderBy: [{ role: "asc" }, { createdAt: "asc" }],
    });
  },

  async invite(businessId: string, userId: string, input: { email: string; role: BusinessMemberRole }, context: Context) {
    const membership = await membershipFor(businessId, userId);
    requireRole(membership.role, ownerAdmin);
    if (input.role === BusinessMemberRole.OWNER) throw AppError.badRequest("Use the ownership-transfer flow to assign an owner", "OWNER_TRANSFER_REQUIRED");
    if (membership.role === BusinessMemberRole.ADMINISTRATOR && input.role === BusinessMemberRole.ADMINISTRATOR) {
      throw AppError.forbidden("Only the business owner can invite another administrator", "BUSINESS_PERMISSION_DENIED");
    }
    const email = input.email.trim().toLowerCase();
    const existingUser = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (existingUser) {
      const existingMembership = await prisma.businessMembership.findUnique({ where: { businessId_userId: { businessId, userId: existingUser.id } } });
      if (existingMembership && existingMembership.status !== BusinessMemberStatus.REMOVED) throw AppError.conflict("This person is already a member of the business", "BUSINESS_MEMBER_EXISTS");
    }
    const prior = await prisma.businessInvitation.findFirst({ where: { businessId, email, status: BusinessInvitationStatus.PENDING, expiresAt: { gt: new Date() } } });
    if (prior) throw AppError.conflict("An active invitation already exists for this email address", "BUSINESS_INVITATION_EXISTS");
    const token = makeToken();
    const invitation = await prisma.businessInvitation.create({
      data: { businessId, email, role: input.role, tokenHash: tokenHash(token), invitedById: userId, expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) },
    });
    await logBusiness(businessId, userId, "BUSINESS_MEMBER_INVITED", context, { invitationId: invitation.id, email, role: input.role });
    return { invitation, inviteToken: token };
  },

  async acceptInvitation(userId: string, token: string, context: Context) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, status: true, verificationStatus: true } });
    if (!user || user.status !== "ACTIVE" || user.verificationStatus !== "VERIFIED") throw AppError.forbidden("Accepting a business invitation requires an active, email-verified MAX Account.", "BUSINESS_INVITATION_EMAIL_NOT_VERIFIED");

    const invitation = await prisma.businessInvitation.findUnique({ where: { tokenHash: tokenHash(token) }, include: { business: true } });
    if (!invitation || invitation.business.status !== BusinessStatus.ACTIVE) {
      throw AppError.badRequest("This business invitation is invalid, revoked, or expired", "BUSINESS_INVITATION_INVALID");
    }
    if (user.email.toLowerCase() !== invitation.email.toLowerCase()) throw AppError.forbidden("Sign in with the MAX Account invited at this email address", "BUSINESS_INVITATION_EMAIL_MISMATCH");

    // Accept is intentionally idempotent: React Strict Mode, browser retries, or
    // two open tabs can submit the same one-time link more than once. If this
    // exact invited account already has the active membership, return success.
    if (invitation.status === BusinessInvitationStatus.ACCEPTED) {
      const existing = await prisma.businessMembership.findUnique({
        where: { businessId_userId: { businessId: invitation.businessId, userId } },
      });
      if (existing?.status === BusinessMemberStatus.ACTIVE) {
        return { membership: existing, business: this.safeBusiness(invitation.business) };
      }
      throw AppError.badRequest("This business invitation is invalid, revoked, or expired", "BUSINESS_INVITATION_INVALID");
    }
    if (invitation.status !== BusinessInvitationStatus.PENDING || invitation.expiresAt <= new Date()) {
      throw AppError.badRequest("This business invitation is invalid, revoked, or expired", "BUSINESS_INVITATION_INVALID");
    }

    const result = await prisma.$transaction(async (tx) => {
      const updatedInvitation = await tx.businessInvitation.updateMany({
        where: { id: invitation.id, status: BusinessInvitationStatus.PENDING, expiresAt: { gt: new Date() } },
        data: { status: BusinessInvitationStatus.ACCEPTED, acceptedAt: new Date() },
      });

      if (updatedInvitation.count !== 1) {
        // A concurrent request may have won the one-time acceptance race.
        // Treat it as success only when the same invited user is now an active
        // member; revoked/expired invitations and other accounts still fail.
        const [currentInvitation, existingMembership] = await Promise.all([
          tx.businessInvitation.findUnique({ where: { id: invitation.id } }),
          tx.businessMembership.findUnique({ where: { businessId_userId: { businessId: invitation.businessId, userId } } }),
        ]);
        if (currentInvitation?.status === BusinessInvitationStatus.ACCEPTED && existingMembership?.status === BusinessMemberStatus.ACTIVE) {
          return existingMembership;
        }
        throw AppError.conflict("This invitation has already been used", "BUSINESS_INVITATION_ALREADY_USED");
      }

      const member = await tx.businessMembership.upsert({
        where: { businessId_userId: { businessId: invitation.businessId, userId } },
        create: { businessId: invitation.businessId, userId, role: invitation.role, status: BusinessMemberStatus.ACTIVE },
        update: { role: invitation.role, status: BusinessMemberStatus.ACTIVE },
      });
      await tx.businessAuditLog.create({ data: { businessId: invitation.businessId, actorId: userId, action: "BUSINESS_INVITATION_ACCEPTED", ipAddress: context.ipAddress, userAgent: context.userAgent, metadata: { invitationId: invitation.id, role: invitation.role } } });
      return member;
    });
    return { membership: result, business: this.safeBusiness(invitation.business) };
  },

  async listInvitations(businessId: string, userId: string) {
    const membership = await membershipFor(businessId, userId);
    requireRole(membership.role, ownerAdmin);
    return prisma.businessInvitation.findMany({
      where: { businessId, status: BusinessInvitationStatus.PENDING, expiresAt: { gt: new Date() } },
      select: { id: true, email: true, role: true, status: true, expiresAt: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    });
  },

  async revokeInvitation(businessId: string, invitationId: string, userId: string, context: Context) {
    const membership = await membershipFor(businessId, userId);
    requireRole(membership.role, ownerAdmin);
    const result = await prisma.businessInvitation.updateMany({
      where: { id: invitationId, businessId, status: BusinessInvitationStatus.PENDING },
      data: { status: BusinessInvitationStatus.REVOKED, revokedAt: new Date() },
    });
    if (!result.count) throw AppError.notFound("Pending invitation not found", "BUSINESS_INVITATION_NOT_FOUND");
    await logBusiness(businessId, userId, "BUSINESS_INVITATION_REVOKED", context, { invitationId });
    return { revoked: true };
  },

  async updateMember(businessId: string, membershipId: string, userId: string, role: BusinessMemberRole, context: Context) {
    const actor = await membershipFor(businessId, userId);
    requireRole(actor.role, ownerAdmin);
    const target = await prisma.businessMembership.findFirst({ where: { id: membershipId, businessId, status: { not: BusinessMemberStatus.REMOVED } } });
    if (!target) throw AppError.notFound("Business member not found", "BUSINESS_MEMBER_NOT_FOUND");
    if (target.role === BusinessMemberRole.OWNER || role === BusinessMemberRole.OWNER) throw AppError.badRequest("Use the ownership-transfer flow to change the owner", "OWNER_TRANSFER_REQUIRED");
    if (actor.role !== BusinessMemberRole.OWNER && (target.role === BusinessMemberRole.ADMINISTRATOR || role === BusinessMemberRole.ADMINISTRATOR)) throw AppError.forbidden("Only the owner can manage administrator roles", "BUSINESS_PERMISSION_DENIED");
    const updated = await prisma.$transaction(async (tx) => {
      const member = await tx.businessMembership.update({ where: { id: membershipId }, data: { role } });
      await tx.oAuthAccessToken.updateMany({ where: { businessId, userId: target.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.oAuthRefreshToken.updateMany({ where: { businessId, userId: target.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.businessAuditLog.create({ data: { businessId, actorId: userId, action: "BUSINESS_MEMBER_ROLE_CHANGED", ipAddress: context.ipAddress, userAgent: context.userAgent, metadata: { membershipId, role } } });
      return member;
    });
    return updated;
  },

  async removeMember(businessId: string, membershipId: string, userId: string, context: Context) {
    const actor = await membershipFor(businessId, userId);
    requireRole(actor.role, ownerAdmin);
    const target = await prisma.businessMembership.findFirst({ where: { id: membershipId, businessId, status: { not: BusinessMemberStatus.REMOVED } } });
    if (!target) throw AppError.notFound("Business member not found", "BUSINESS_MEMBER_NOT_FOUND");
    if (target.role === BusinessMemberRole.OWNER) throw AppError.badRequest("The final owner cannot be removed. Transfer ownership first.", "BUSINESS_OWNER_REQUIRED");
    if (actor.role !== BusinessMemberRole.OWNER && target.role === BusinessMemberRole.ADMINISTRATOR) throw AppError.forbidden("Only the owner can remove an administrator", "BUSINESS_PERMISSION_DENIED");
    const updated = await prisma.$transaction(async (tx) => {
      const member = await tx.businessMembership.update({ where: { id: membershipId }, data: { status: BusinessMemberStatus.REMOVED } });
      await tx.oAuthAccessToken.updateMany({ where: { businessId, userId: target.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.oAuthRefreshToken.updateMany({ where: { businessId, userId: target.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.businessAuditLog.create({ data: { businessId, actorId: userId, action: "BUSINESS_MEMBER_REMOVED", ipAddress: context.ipAddress, userAgent: context.userAgent, metadata: { membershipId } } });
      return member;
    });
    return updated;
  },

  async transferOwnership(businessId: string, targetMembershipId: string, userId: string, context: Context) {
    const actor = await membershipFor(businessId, userId);
    requireRole(actor.role, [BusinessMemberRole.OWNER]);
    const target = await prisma.businessMembership.findFirst({ where: { id: targetMembershipId, businessId, status: BusinessMemberStatus.ACTIVE } });
    if (!target) throw AppError.notFound("Active business member not found", "BUSINESS_MEMBER_NOT_FOUND");
    if (target.userId === userId) throw AppError.badRequest("You already own this business", "ALREADY_BUSINESS_OWNER");
    await prisma.$transaction(async (tx) => {
      await tx.business.update({ where: { id: businessId }, data: { ownerId: target.userId } });
      await tx.businessMembership.update({ where: { id: actor.id }, data: { role: BusinessMemberRole.ADMINISTRATOR } });
      await tx.businessMembership.update({ where: { id: target.id }, data: { role: BusinessMemberRole.OWNER } });
      await tx.businessAppConnection.updateMany({ where: { businessId, status: "ACTIVE" }, data: { status: "REVOKED", revokedAt: new Date() } });
      await tx.oAuthAccessToken.updateMany({ where: { businessId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.oAuthRefreshToken.updateMany({ where: { businessId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.businessAuditLog.create({ data: { businessId, actorId: userId, action: "BUSINESS_OWNERSHIP_TRANSFERRED", ipAddress: context.ipAddress, userAgent: context.userAgent, metadata: { fromUserId: userId, toUserId: target.userId } } });
    });
    return { transferred: true };
  },

  async listApps(businessId: string, userId: string) {
    await membershipFor(businessId, userId);
    return prisma.businessAppConnection.findMany({
      where: { businessId, status: "ACTIVE" },
      include: {
        client: { select: { clientId: true, name: true, isActive: true } },
        authorizedBy: { select: { id: true, username: true, displayName: true, email: true } },
      },
      orderBy: { connectedAt: "desc" },
    });
  },

  async revokeApp(businessId: string, connectionId: string, userId: string, context: Context) {
    const membership = await membershipFor(businessId, userId);
    requireRole(membership.role, ownerAdmin);
    const connection = await prisma.businessAppConnection.findFirst({ where: { id: connectionId, businessId, status: "ACTIVE" } });
    if (!connection) throw AppError.notFound("Connected MAX product not found", "BUSINESS_APP_NOT_FOUND");
    await prisma.$transaction(async (tx) => {
      await tx.businessAppConnection.update({ where: { id: connectionId }, data: { status: "REVOKED", revokedAt: new Date() } });
      await tx.oAuthAccessToken.updateMany({ where: { businessId, clientId: connection.clientId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.oAuthRefreshToken.updateMany({ where: { businessId, clientId: connection.clientId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.oAuthAuthorizationCode.deleteMany({ where: { businessId, clientId: connection.clientId } });
      await tx.businessAuditLog.create({ data: { businessId, actorId: userId, action: "BUSINESS_APP_DISCONNECTED", ipAddress: context.ipAddress, userAgent: context.userAgent, metadata: { clientId: connection.clientId, connectionId } } });
    });
    return { disconnected: true };
  },

  async listAuditLogs(businessId: string, userId: string) {
    const membership = await membershipFor(businessId, userId);
    requireRole(membership.role, ownerAdmin);
    return prisma.businessAuditLog.findMany({ where: { businessId }, orderBy: { createdAt: "desc" }, take: 100 });
  },
};
