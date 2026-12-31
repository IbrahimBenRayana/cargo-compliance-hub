import { Router, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { emailField } from '../schemas/common.js';
import logger from '../config/logger.js';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import { seesRollout } from '../services/rollout.js';
import { authMiddleware, AuthRequest, REFRESH_COOKIE, verifyRefreshToken } from '../middleware/auth.js';
import { writeAuditLog, getRequestMeta } from '../services/auditLog.js';
import { record } from '../services/history/record.js';
import { endMembership } from '../services/approvals/team.js';
import { authLimiter } from '../middleware/rateLimiter.js';
import { sendWelcomeEmail, sendVerificationCodeEmail, sendPasswordResetEmail } from '../services/email.js';
import { peekPasswordSetupToken, consumePasswordSetupToken, issuePasswordSetupToken, RESET_TOKEN_TTL_MS } from '../services/passwordSetup.js';
import { notify } from '../services/notifications.js';
import {
  requestVerificationCode,
  confirmVerificationCode,
  getResendState,
  VERIFICATION_CONSTANTS,
} from '../services/emailVerification.js';

const router = Router();

// ─── Refresh-token cookie helpers ─────────────────────────
// Pre-Phase-6 the refresh token round-tripped through the JSON body and
// was persisted in localStorage on the SPA — so any XSS gave an attacker
// a 7-day login. Moving it to an httpOnly cookie scoped to the refresh
// endpoint closes that window. SameSite=Lax (not Strict) so the cookie
// survives the return navigation from external redirects — notably the
// Stripe Checkout flow (app → checkout.stripe.com → app/upgrade/success):
// with Strict the cookie was withheld right after that cross-site return,
// so the post-payment page couldn't refresh its in-memory access token and
// every billing call 401'd. CSRF is still covered: Lax keeps the cookie off
// cross-site subresource/POST requests, the path scope keeps it off every
// other endpoint, and the /refresh route additionally Origin-checks.
const REFRESH_COOKIE_PATH = '/api/v1/auth/refresh';
const REFRESH_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function setRefreshCookie(res: Response, token: string): void {
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    // Secure attribute requires HTTPS — required in prod, would break
    // dev over plain HTTP (browsers reject Secure cookies on http://).
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: REFRESH_COOKIE_PATH,
    maxAge: REFRESH_COOKIE_MAX_AGE_MS,
  });
}

function clearRefreshCookie(res: Response): void {
  // Attributes must match the ones used to SET the cookie or the browser
  // won't recognise the clear command.
  res.clearCookie(REFRESH_COOKIE, {
    path: REFRESH_COOKIE_PATH,
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
  });
}

// ─── Zod Schemas ──────────────────────────────────────────
const registerSchema = z.object({
  email: emailField,
  password: z.string().min(8, 'Password must be at least 8 characters'),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  companyName: z.string().optional(), // Optional when joining via invite
  iorNumber: z.string().optional(),
  inviteToken: z.string().optional(), // Invite token to join an existing org
});

const loginSchema = z.object({
  email: emailField,
  password: z.string().min(1),
});

/**
 * Whether this user still has onboarding to do. Only an owner or admin can
 * finish it (PATCH /organization/onboarding), so for anyone else it is never
 * pending: the app would hold them on a page they can't leave.
 */
function onboardingDoneFor(org: { onboardingCompleted: boolean }, role: string): boolean {
  return org.onboardingCompleted || (role !== 'owner' && role !== 'admin');
}

// ─── Token Helpers ────────────────────────────────────────
export function generateAccessToken(user: { id: string; email: string; orgId: string; role: string }) {
  return jwt.sign(
    { sub: user.id, email: user.email, orgId: user.orgId, role: user.role },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.JWT_ACCESS_EXPIRES_IN as any }
  );
}

export function generateRefreshToken(userId: string) {
  return jwt.sign(
    { sub: userId, type: 'refresh' },
    env.JWT_REFRESH_SECRET,
    { expiresIn: env.JWT_REFRESH_EXPIRES_IN as any }
  );
}

// Partial-auth token issued after a correct password when the account has MFA.
// It ONLY authorizes the /auth/mfa/* challenge endpoints — the `typ: 'mfa'`
// claim is explicitly rejected by authMiddleware (type-confusion guard), so it
// can never be replayed as a full access token. Short-lived (5 min) with a jti
// for traceability. Signed with JWT_ACCESS_SECRET so mfa.ts can verify it with
// the same secret while asserting typ === 'mfa'.
export function generateMfaToken(userId: string) {
  return jwt.sign(
    { sub: userId, typ: 'mfa', jti: randomUUID() },
    env.JWT_ACCESS_SECRET,
    { expiresIn: '5m' }
  );
}

/**
 * May an invitation reuse this existing user row?
 *
 * Holding a valid invitation token does not prove inbox control: an owner or
 * admin can copy the link of any invitation they create, for any address. So a
 * row is reused only when no other company loses an account by it:
 *   - same company: a teammate who never verified, or one who was removed and
 *     invited again;
 *   - another company: only a signup its own creator abandoned (never verified,
 *     alone in a company that was never set up, has no plan and no filings).
 *     Staff-provisioned companies always have a plan and a setup link, so an
 *     owner who hasn't set their password yet can't be taken. Support frees any
 *     other address from /admin (Find a user).
 */
async function invitationMayReuse(
  existing: { id: string; orgId: string; role: string; emailVerified: boolean; isActive: boolean; isPlatformAdmin: boolean },
  invitedToOrgId: string,
): Promise<boolean> {
  if (existing.emailVerified && existing.isActive) return false;
  if (existing.orgId === invitedToOrgId) return true;
  if (existing.emailVerified || !existing.isActive || existing.role !== 'owner' || existing.isPlatformAdmin) return false;
  const [org, setupLinks] = await Promise.all([
    prisma.organization.findUnique({
      where: { id: existing.orgId },
      select: {
        onboardingCompleted: true,
        subscription: { select: { id: true } },
        _count: { select: { users: true, filings: true, abiDocuments: true } },
      },
    }),
    prisma.passwordSetupToken.count({ where: { userId: existing.id } }),
  ]);
  return !!org && !org.onboardingCompleted && !org.subscription && setupLinks === 0
    && org._count.users === 1 && org._count.filings === 0 && org._count.abiDocuments === 0;
}

// ─── POST /api/v1/auth/register ───────────────────────────
router.post('/register', authLimiter, async (req: Request, res: Response): Promise<void> => {
  try {
    const data = registerSchema.parse(req.body);

    const passwordHash = await bcrypt.hash(data.password, 12);

    // Check if registering via invite
    let invitation: any = null;
    if (data.inviteToken) {
      invitation = await prisma.orgInvitation.findUnique({
        where: { token: data.inviteToken },
        include: { organization: true },
      });
      if (!invitation || invitation.status !== 'pending') {
        res.status(400).json({ error: 'Invalid or expired invitation' });
        return;
      }
      if (invitation.expiresAt < new Date()) {
        await prisma.orgInvitation.update({ where: { id: invitation.id }, data: { status: 'expired' } });
        res.status(400).json({ error: 'Invitation has expired' });
        return;
      }
      if (invitation.email.toLowerCase() !== data.email.toLowerCase()) {
        res.status(400).json({ error: 'This invitation was sent to a different email address' });
        return;
      }
    } else {
      // Self-service signup is disabled. Accounts are provisioned by MyCargoLens
      // staff after a demo (POST /api/v1/admin/organizations). Only invite-based
      // registration — an existing client adding a teammate — is allowed here.
      res.status(403).json({
        error: 'Self-service signup is disabled. Request a demo to get started.',
        code: 'signup_disabled',
      });
      return;
    }

    // Duplicate handling — deliberately AFTER invitation validation.
    //
    // A previously abandoned signup (registered but never verified — e.g. the
    // pre-#161 invitees stranded on the blank MFA loop) leaves a stale user
    // row. When a VALID invitation matches that address and no other company
    // would lose an account (invitationMayReuse), the new registration takes
    // the row over instead of failing.
    //
    // Any other conflict returns a GENERIC message: confirming that an email
    // is registered is an account-enumeration primitive (lets an attacker
    // collect valid logins to brute-force), so we never do it.
    // Case-insensitive on purpose: a legacy row saved with different casing
    // must still be found here rather than colliding at insert time.
    const existing = await prisma.user.findFirst({
      where: { email: { equals: data.email, mode: 'insensitive' } },
    });
    // Takeover also applies to a deactivated member (team "delete" is a
    // soft-deactivate that preserves filing attribution): revoke + re-invite
    // of the same address is an explicit re-onboarding intent.
    const takeoverUserId =
      existing && invitation && (await invitationMayReuse(existing, invitation.orgId))
        ? existing.id
        : null;
    if (existing && !takeoverUserId) {
      // With a VALID invitation token we say which case it is, so a real
      // invitee knows what to do. Every other-workspace case (active, not yet
      // verified, deactivated) gets the same words, so the account's state is
      // not revealed. Without a token, stay deliberately vague
      // (anti-enumeration).
      const error = invitation
        ? existing.orgId === invitation.orgId
          ? 'You are already a member of this team. Sign in with your existing password instead.'
          : 'This email is already attached to a MyCargoLens account in another workspace, so it cannot join this team. Sign in with that account, or ask MyCargoLens support to release the email.'
        : 'We could not create an account with these details. If you already have an account, sign in instead.';
      res.status(400).json({ error, code: 'registration_unavailable' });
      return;
    }

    // Create org + user (or join existing org) in a transaction
    const result = await prisma.$transaction(async (tx) => {
      let org;
      let role = 'owner';
      if (takeoverUserId) {
        await endMembership(tx, existing!.orgId, takeoverUserId, { userId: takeoverUserId, ...getRequestMeta(req) }, 'Registered again', { lastHolder: true });
      }

      if (invitation) {
        // Joining an existing org via invite
        org = invitation.organization;
        role = invitation.role;

        // Invalidate invitation after use — delete it so the token cannot be replayed
        await tx.orgInvitation.delete({ where: { id: invitation.id } });
      } else {
        // Creating a new org
        org = await tx.organization.create({
          data: {
            name: data.companyName!,
            iorNumber: data.iorNumber ?? null,
          },
        });
      }

      // New accounts start unverified — a 6-digit code is sent below and
      // the frontend gates writes (filing submit, ABI submit, billing
      // checkout) on emailVerified=true via the requireVerifiedEmail
      // middleware. New accounts must also enroll in MFA at first login —
      // the requireMfaEnrolled gate 403s sensitive writes until they do.
      const userData = {
        orgId: org.id,
        email: data.email,
        passwordHash,
        firstName: data.firstName,
        lastName: data.lastName,
        role,
        emailVerified: false,
        mfaEnforced: true,
      };
      // A setup or reset link issued before the takeover must not open the
      // account afterwards.
      if (takeoverUserId) {
        await tx.passwordSetupToken.updateMany({
          where: { userId: takeoverUserId, consumedAt: null },
          data: { consumedAt: new Date() },
        });
      }
      const user = takeoverUserId
        ? // Abandoned-signup takeover: fresh credentials and a clean security
          // posture on the stale, never-verified row.
          await tx.user.update({
            where: { id: takeoverUserId },
            data: { ...userData, isActive: true, isPlatformAdmin: false, mfaEnabled: false, mfaSecretEnc: null, refreshToken: null },
          })
        : await tx.user.create({ data: userData });
      await record(tx, { orgId: org.id, userId: user.id, via: 'APP', ...getRequestMeta(req) }, {
        action: 'user.registered', entityType: 'user', entityId: user.id,
        details: { email: user.email, ...(invitation ? { invitationId: invitation.id, role } : { companyName: org.name }) },
      });

      return { org, user };
    });

    const accessToken = generateAccessToken({
      id: result.user.id,
      email: result.user.email,
      orgId: result.org.id,
      role: result.user.role,
    });

    const refreshToken = generateRefreshToken(result.user.id);

    // Save refresh token
    await prisma.user.update({
      where: { id: result.user.id },
      data: { refreshToken },
    });

    // Refresh token now goes back in an httpOnly cookie (audit Phase 6)
    // instead of in the JSON body. The SPA never sees it from JavaScript.
    setRefreshCookie(res, refreshToken);

    res.status(201).json({
      user: {
        id: result.user.id,
        email: result.user.email,
        firstName: result.user.firstName,
        lastName: result.user.lastName,
        role: result.user.role,
        isPlatformAdmin: result.user.isPlatformAdmin,
        emailVerified: result.user.emailVerified,
        organization: {
          id: result.org.id,
          name: result.org.name,
          onboardingCompleted: onboardingDoneFor(result.org, result.user.role),
        },
      },
      accessToken,
    });

    // Fire-and-forget: issue + email a fresh 6-digit verification code.
    // bypassCooldown because this is the very first request post-signup;
    // a normal cooldown check would always pass anyway (no prior tokens
    // exist) but being explicit avoids a roundtrip and a possible race.
    (async () => {
      try {
        const { code, expiresAt } = await requestVerificationCode(
          result.user.id,
          { bypassCooldown: true },
        );
        const expiresInMin = Math.max(1, Math.round((expiresAt.getTime() - Date.now()) / 60_000));
        await sendVerificationCodeEmail({
          to: result.user.email,
          firstName: result.user.firstName,
          code,
          expiresInMin,
        });
      } catch {
        // Non-fatal — the user can hit /resend from the verify page.
      }
    })();

    // Send welcome email (fire-and-forget)
    sendWelcomeEmail({
      to: result.user.email,
      firstName: result.user.firstName || 'there',
      organizationName: result.org.name,
    }).catch(() => {});

    // Phase 3: when someone joins via invite, ping the org admins so they
    // know the seat was taken. Skip for first-org-creation (no admins
    // existed yet, would be a self-notification).
    if (invitation) {
      const fullName = `${result.user.firstName || ''} ${result.user.lastName || ''}`.trim() || result.user.email;
      notify({
        kind:     'team_member_joined',
        audience: { orgId: result.org.id, roles: ['ADMIN', 'OWNER'] },
        title:    'New Team Member',
        message:  `${fullName} joined the team as ${result.user.role}.`,
        linkUrl:  '/team',
        metadata: { newUserId: result.user.id, role: result.user.role, email: result.user.email },
      }).catch(() => {});
    }
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Validation failed', details: err.flatten() });
      return;
    }
    throw err;
  }
});

// ─── GET /api/v1/auth/invitation/:token ───────────────────
// Public invitation lookup for the /register?invite= page: possession of
// the (unguessable) token is the credential. Lets the form prefill and
// lock the invited email so the invitee cannot register a different one.
router.get('/invitation/:token', authLimiter, async (req: Request, res: Response): Promise<void> => {
  try {
    const invitation = await prisma.orgInvitation.findUnique({
      where: { token: String(req.params.token) },
      include: {
        organization: { select: { name: true } },
        invitedBy: { select: { firstName: true, lastName: true, email: true } },
      },
    });
    if (!invitation || invitation.status !== 'pending' || invitation.expiresAt < new Date()) {
      res.status(404).json({ error: 'Invitation not found or expired' });
      return;
    }
    res.json({
      email: invitation.email,
      role: invitation.role,
      organizationName: invitation.organization.name,
      inviterName:
        `${invitation.invitedBy.firstName ?? ''} ${invitation.invitedBy.lastName ?? ''}`.trim() ||
        invitation.invitedBy.email,
      expiresAt: invitation.expiresAt,
    });
  } catch (err) {
    logger.error({ err: (err as Error).message }, '[Auth] Error looking up invitation');
    res.status(500).json({ error: 'Failed to look up invitation' });
  }
});

// ─── POST /api/v1/auth/login ──────────────────────────────
router.post('/login', authLimiter, async (req: Request, res: Response): Promise<void> => {
  try {
    const data = loginSchema.parse(req.body);

    const user = await prisma.user.findUnique({
      where: { email: data.email },
      include: { organization: true },
    });

    // A removed member is deactivated, not deleted: answer as for an unknown
    // email, so they get no session and the removal isn't revealed.
    if (!user || !user.isActive) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    // Locked-account check — return the SAME 401 "Invalid email or
    // password" we use for missing accounts and wrong passwords. Pre-fix
    // we returned 423 with the lock expiry, which gave attackers both an
    // existence oracle (email is registered ⇒ 423; not registered ⇒ 401)
    // AND a trivial account-DoS (5 wrong attempts locks any known email
    // for 15 minutes). Silently failing during the window stops both.
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const valid = await bcrypt.compare(data.password, user.passwordHash);
    if (!valid) {
      // Increment failed attempts
      const failedAttempts = user.failedAttempts + 1;
      const updates: any = { failedAttempts };

      if (failedAttempts >= 5) {
        updates.lockedUntil = new Date(Date.now() + 15 * 60 * 1000); // 15 min
      }

      await prisma.user.update({ where: { id: user.id }, data: updates });

      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    // Password is correct. If the account has MFA enabled, STOP here: issue no
    // session tokens, set no cookie, and don't reset failedAttempts / lastLoginAt
    // yet — the login only completes once the second factor is proven at
    // POST /auth/mfa/verify (which exchanges the mfaToken below for real tokens).
    if (user.mfaEnabled) {
      const meta = getRequestMeta(req);
      writeAuditLog({
        orgId: user.orgId, userId: user.id,
        action: 'user.login_mfa_pending', entityType: 'user', entityId: user.id,
        ...meta,
      });

      res.json({
        mfaRequired: true,
        mfaToken: generateMfaToken(user.id),
        methods: ['totp', 'recovery', 'email'],
      });
      return;
    }

    // Reset failed attempts on success
    const accessToken = generateAccessToken({
      id: user.id,
      email: user.email,
      orgId: user.orgId,
      role: user.role,
    });

    const refreshToken = generateRefreshToken(user.id);

    await prisma.user.update({
      where: { id: user.id },
      data: {
        failedAttempts: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
        refreshToken,
      },
    });

    // Refresh token → httpOnly cookie (audit Phase 6).
    setRefreshCookie(res, refreshToken);

    res.json({
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        isPlatformAdmin: user.isPlatformAdmin,
        mfaEnabled: user.mfaEnabled,
        mfaSetupRequired: user.mfaEnforced && !user.mfaEnabled,
        organization: {
          id: user.organization.id,
          name: user.organization.name,
          onboardingCompleted: onboardingDoneFor(user.organization, user.role),
        },
      },
      accessToken,
    });

    // Audit log
    const meta = getRequestMeta(req);
    writeAuditLog({
      orgId: user.orgId, userId: user.id,
      action: 'user.login', entityType: 'user', entityId: user.id,
      ...meta,
    });

    // Existing-user MFA nudge: on a full (non-MFA) login, drop a one-time
    // in-app notification prompting the user to turn on 2FA. dedupeKey makes
    // notify() idempotent — a given user is prompted at most once, ever.
    // Fire-and-forget and defensively wrapped so it can never break login.
    if (!user.mfaEnabled) {
      notify({
        kind: 'security_mfa_prompt',
        audience: { orgId: user.orgId, userIds: [user.id] },
        title: 'Protect your account with two-factor authentication',
        message:
          'Add an extra layer of security to your MyCargoLens account. Turn on 2FA to require a code from your authenticator app when you sign in.',
        linkUrl: '/settings?tab=profile',
        dedupeKey: `security_mfa_prompt_${user.id}`,
      }).catch(() => { /* never throw into the login path */ });
    }
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Validation failed', details: err.flatten() });
      return;
    }
    throw err;
  }
});

// ─── POST /api/v1/auth/refresh ────────────────────────────
// Audit Phase 6: the refresh token now arrives in the mcl_refresh httpOnly
// cookie (set by /login + /register), NOT in the JSON body. With SameSite=Lax
// (needed so the cookie survives the return from Stripe Checkout) the Origin
// check below is the primary CSRF defence — the refresh endpoint is the most
// security-sensitive in the app, so we reject any request whose Origin isn't
// our SPA.
router.post('/refresh', async (req: Request, res: Response): Promise<void> => {
  try {
    // Primary CSRF check (with SameSite=Lax the cookie can ride along on a
    // top-level cross-site GET navigation, so we don't rely on SameSite alone
    // here): reject any request whose Origin doesn't match our SPA. Allow no
    // Origin (curl / native clients) only when the cookie is absent — those
    // callers can't be CSRF victims either way.
    const origin = req.get('origin');
    if (origin && env.FRONTEND_URL && origin !== env.FRONTEND_URL) {
      res.status(403).json({ error: 'Cross-origin refresh refused' });
      return;
    }

    const refreshToken: string | undefined =
      (req.cookies && req.cookies[REFRESH_COOKIE]) || undefined;
    if (!refreshToken) {
      res.status(401).json({ error: 'No refresh cookie' });
      return;
    }

    let decoded: { sub: string };
    try {
      decoded = verifyRefreshToken(refreshToken);
    } catch (err) {
      // Clear the cookie so the client doesn't keep retrying with a token
      // the server can't accept.
      clearRefreshCookie(res);
      res.status(401).json({ error: err instanceof jwt.TokenExpiredError ? 'Refresh token expired, please login again' : 'Invalid refresh token' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: decoded.sub },
      include: { organization: true },
    });

    if (!user || user.refreshToken !== refreshToken || !user.isActive) {
      clearRefreshCookie(res);
      res.status(401).json({ error: 'Invalid refresh token' });
      return;
    }

    // Rotate tokens — every refresh issues a new refresh token and
    // invalidates the previous one (the DB column stores the latest
    // valid token; an attacker reusing an old one fails the equality
    // check above).
    const newAccessToken = generateAccessToken({
      id: user.id,
      email: user.email,
      orgId: user.orgId,
      role: user.role,
    });

    const newRefreshToken = generateRefreshToken(user.id);
    await prisma.user.update({
      where: { id: user.id },
      data: { refreshToken: newRefreshToken },
    });

    setRefreshCookie(res, newRefreshToken);

    res.json({
      accessToken: newAccessToken,
    });
  } catch (err) {
    // Ours, not theirs: clearing the cookie would sign the person out.
    logger.error({ err }, '[Auth] Could not refresh a session');
    res.status(503).json({ error: 'We could not check your session. Please try again.' });
  }
});

// ─── POST /api/v1/auth/logout ─────────────────────────────
router.post('/logout', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  await prisma.user.update({
    where: { id: req.user!.id },
    data: { refreshToken: null },
  });
  // Clear the browser-side cookie too; without this the cookie persists
  // (now pointing at a NULL DB column, so it's already useless, but tidy
  // up so DevTools doesn't show a stale credential).
  clearRefreshCookie(res);
  res.json({ message: 'Logged out' });
});

// ─── GET /api/v1/auth/me ──────────────────────────────────
router.get('/me', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    include: { organization: true },
  });

  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  res.json({
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role,
    isPlatformAdmin: user.isPlatformAdmin,
    emailVerified: user.emailVerified,
    mfaEnabled: user.mfaEnabled,
    mfaSetupRequired: user.mfaEnforced && !user.mfaEnabled,
    features: {
      dashboardV2: seesRollout(env.DASHBOARD_V2, user.isPlatformAdmin),
      shipmentsV2: seesRollout(env.SHIPMENTS_V2, user.isPlatformAdmin),
      docExtraction: seesRollout(env.DOC_EXTRACTION, user.isPlatformAdmin),
      clientFiles: seesRollout(env.CLIENT_FILES, user.isPlatformAdmin),
      releaseFirst: seesRollout(env.RELEASE_FIRST, user.isPlatformAdmin),
      approvals: seesRollout(env.APPROVALS, user.isPlatformAdmin) || user.organization.approvalScope !== 'OFF',
      fdaPga: seesRollout(env.FDA_PGA, user.isPlatformAdmin),
      fdaSuggest: seesRollout(env.FDA_SUGGEST, user.isPlatformAdmin),
      documentsToCbp: seesRollout(env.DIS_NATIVE, user.isPlatformAdmin),
      cbpStatements: seesRollout(env.CBP_STATEMENTS, user.isPlatformAdmin),
    },
    organization: {
      id: user.organization.id,
      name: user.organization.name,
      iorNumber: user.organization.iorNumber,
      ccEnvironment: user.organization.ccEnvironment,
      onboardingCompleted: onboardingDoneFor(user.organization, user.role),
    },
  });
});

// ─── Email verification endpoints ────────────────────────────────────
// All three require an authenticated session — the user signs up, gets an
// access token, then lands on /verify-email and exchanges its code. The
// requireVerifiedEmail middleware separately gates sensitive *write* paths
// (filing submit, ABI submit, billing checkout) so the user isn't stuck.

const verifyConfirmSchema = z.object({
  code: z.string().min(4).max(10).regex(/^\d+$/, 'Code must be digits only'),
});

// POST /api/v1/auth/verify-email/resend — issue a fresh code, email it.
// Rate-limited by the service via per-user 60s cooldown; on top of that
// authLimiter caps to 10/min/IP for spam prevention.
router.post('/verify-email/resend', authLimiter, authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { id: true, email: true, firstName: true, emailVerified: true },
  });
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  if (user.emailVerified) {
    res.json({ ok: true, alreadyVerified: true });
    return;
  }

  try {
    const { code, expiresAt } = await requestVerificationCode(user.id);
    const expiresInMin = Math.max(1, Math.round((expiresAt.getTime() - Date.now()) / 60_000));
    sendVerificationCodeEmail({
      to: user.email,
      firstName: user.firstName,
      code,
      expiresInMin,
    }).catch(() => { /* swallow — user can hit resend again */ });
    res.json({ ok: true, cooldownSec: 60, expiresInMin });
  } catch (err: any) {
    if (err?.code === 'COOLDOWN') {
      res.status(429).json({
        error: err.message,
        cooldownRemainingSec: err.cooldownRemainingSec,
      });
      return;
    }
    throw err;
  }
});

// GET /api/v1/auth/verify-email/state — quick check used by the UI to drive
// the resend-countdown without hitting the resend endpoint speculatively.
router.get('/verify-email/state', authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { emailVerified: true, email: true },
  });
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  const state = await getResendState(req.user!.id);
  res.json({
    emailVerified: user.emailVerified,
    email: user.email,
    canResend: state.canResend,
    cooldownRemainingSec: state.cooldownRemainingSec,
    codeLength: VERIFICATION_CONSTANTS.CODE_LENGTH,
  });
});

// POST /api/v1/auth/verify-email/confirm — submit the 6-digit code.
router.post('/verify-email/confirm', authLimiter, authMiddleware, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = verifyConfirmSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid code format', details: parsed.error.flatten() });
    return;
  }

  const result = await confirmVerificationCode(req.user!.id, parsed.data.code);
  if (result.ok) {
    // Audit trail — we want to know exactly when a user verified, from where.
    const meta = getRequestMeta(req);
    writeAuditLog({
      orgId: req.user!.orgId, userId: req.user!.id,
      action: 'user.email_verified', entityType: 'user', entityId: req.user!.id,
      newValue: { verifiedAt: new Date().toISOString() },
      ...meta,
    });
    res.json({ ok: true });
    return;
  }

  // Map service reasons to user-friendly HTTP responses. We deliberately use
  // 400 for everything except "rate-locked" (429) so the UI can render a
  // single inline error string and the actionable subset comes via
  // `attemptsRemaining` when present.
  const status = result.reason === 'locked' ? 429 : 400;
  res.status(status).json({
    error: humanReasonFor(result.reason),
    reason: result.reason,
    attemptsRemaining: result.attemptsRemaining,
  });
});

function humanReasonFor(reason: ConfirmReason): string {
  switch (reason) {
    case 'expired':         return 'This code has expired. Request a new one.';
    case 'locked':          return 'Too many incorrect attempts. Request a new code to continue.';
    case 'no_active_token': return 'No active verification code. Request a new one to continue.';
    case 'invalid':
    default:                return 'That code is not correct. Please try again.';
  }
}

// ─── Password setup (sales-led onboarding) ────────────────────────────
// A provisioned client owner receives an emailed link to set their first
// password. These endpoints are public (the token IS the credential) and
// rate-limited.

// GET /api/v1/auth/set-password/:token — validate a link without consuming it
// so the page can confirm the email + that the link is still good.
router.get('/set-password/:token', authLimiter, async (req: Request, res: Response): Promise<void> => {
  const peek = await peekPasswordSetupToken(String(req.params.token));
  if (!peek) {
    res.status(400).json({ valid: false, error: 'This link is invalid or has expired.' });
    return;
  }
  res.json({ valid: true, email: peek.email });
});

// POST /api/v1/auth/set-password — { token, password } → set the password,
// mark the email verified (the link proves email ownership), and consume the
// token. The user then logs in normally.
router.post('/set-password', authLimiter, async (req: Request, res: Response): Promise<void> => {
  const schema = z.object({
    token: z.string().min(10),
    password: z.string().min(8, 'Password must be at least 8 characters'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const userId = await consumePasswordSetupToken(parsed.data.token);
  if (!userId) {
    res.status(400).json({ error: 'This link is invalid or has expired.', code: 'invalid_setup_token' });
    return;
  }

  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  await prisma.$transaction(async (tx) => {
    const { orgId } = await tx.user.update({
      where: { id: userId },
      // Clearing the refresh token signs out every existing session, so a reset
      // locks out whoever may have had the old password.
      data: { passwordHash, emailVerified: true, refreshToken: null },
    });
    await record(tx, { orgId, userId, via: 'APP', ...getRequestMeta(req) }, { action: 'user.password_set', entityType: 'user', entityId: userId });
  });

  res.json({ success: true });
});

// POST /api/v1/auth/forgot-password — { email } → email a 1-hour reset link
// (the set-password flow above). Always answers the same way so the endpoint
// can't be used to learn which emails have accounts.
router.post('/forgot-password', authLimiter, async (req: Request, res: Response): Promise<void> => {
  const parsed = z.object({ email: emailField }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'A valid email address is required' });
    return;
  }
  const user = await prisma.user.findUnique({
    where: { email: parsed.data.email },
    select: { id: true, email: true, firstName: true, isActive: true, orgId: true },
  });
  if (user?.isActive) {
    const { token } = await issuePasswordSetupToken(user.id, RESET_TOKEN_TTL_MS);
    sendPasswordResetEmail({ to: user.email, firstName: user.firstName, resetToken: token })
      .catch((err) => logger.error({ err, userId: user.id }, '[Auth] Failed to send password reset email'));
    writeAuditLog({
      orgId: user.orgId, userId: user.id,
      action: 'user.password_reset_requested', entityType: 'user', entityId: user.id,
      ...getRequestMeta(req),
    });
  }
  res.json({ success: true, message: 'If an account exists for that email, a reset link is on its way.' });
});

type ConfirmReason = 'invalid' | 'expired' | 'locked' | 'no_active_token' | undefined;

export default router;
