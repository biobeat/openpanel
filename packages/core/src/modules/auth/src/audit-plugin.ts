import type { BetterAuthPlugin } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';
import type { Logger } from '../../../logger';
import {
  type AuditEntry,
  type AuditOutcome,
  writeAuditLog,
} from '../../../shared/audit-log';

/**
 * Writes the audit line (see `shared/audit-log.ts`) for every sign-in, sign-up,
 * second-factor step, password reset and 2FA setting change — successful or
 * not. Must be the LAST plugin: `twoFactor` swaps a password sign-in's session
 * for a challenge in its own after hook, and this one has to see the result.
 */

/** Exposed endpoints that are not an account event. */
const NOT_AUDITED = new Set(['/ok', '/error', '/sign-in/social']);

const HTTP_BAD_REQUEST = 400;
const DENIED_STATUSES = new Set([401, 403]);

interface ErrorLike {
  statusCode: number;
  status?: string;
  body?: { code?: unknown };
  headers?: Headers;
}

/**
 * better-auth answers a failure, and a redirect, by returning an `APIError`.
 * Duck-typed: two copies of better-auth in node_modules mean two classes.
 */
function asErrorLike(value: unknown): ErrorLike | null {
  if (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as ErrorLike).statusCode === 'number'
  ) {
    return value as ErrorLike;
  }
  return null;
}

function hasTwoFactorRedirect(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as { twoFactorRedirect?: unknown }).twoFactorRedirect === true
  );
}

/** The `?error=` an OAuth callback redirects to when it fails. */
function redirectError(error: ErrorLike | null): string | undefined {
  const location = error?.headers?.get('location');
  if (!location) {
    return undefined;
  }
  try {
    return new URL(location, 'http://x').searchParams.get('error') ?? undefined;
  } catch {
    return undefined;
  }
}

function errorCode(error: ErrorLike): string {
  const code = error.body?.code;
  return typeof code === 'string'
    ? code
    : (error.status ?? `${error.statusCode}`);
}

interface Outcome {
  outcome: AuditOutcome;
  errorCode?: string;
}

function decideOutcome(
  path: string,
  signedIn: boolean,
  returned: unknown
): Outcome {
  if (signedIn) {
    return { outcome: 'success' };
  }
  const error = asErrorLike(returned);
  if (error && error.statusCode >= HTTP_BAD_REQUEST) {
    return {
      outcome: DENIED_STATUSES.has(error.statusCode) ? 'denied' : 'failure',
      errorCode: errorCode(error),
    };
  }
  // A callback that started no session failed, whatever it redirected to.
  if (path.startsWith('/callback/')) {
    return {
      outcome: 'failure',
      errorCode: redirectError(error) ?? 'NO_SESSION',
    };
  }
  return { outcome: 'success' };
}

function actionFor(path: string, returned: unknown): string {
  if (path === '/sign-in/email') {
    return hasTwoFactorRedirect(returned)
      ? 'auth.sign_in.second_factor_required'
      : 'auth.sign_in';
  }
  if (path === '/sign-up/email') {
    return 'auth.sign_up';
  }
  if (path.startsWith('/callback/') || path.startsWith('/two-factor/verify')) {
    return 'auth.sign_in';
  }
  // e.g. `auth.two-factor.disable`, `auth.reset-password`.
  return `auth${path.replaceAll('/', '.')}`;
}

interface SessionLike {
  session?: { id?: string } | null;
  user?: { id?: string; email?: string } | null;
}

export interface AuditPluginOptions {
  logger: Logger;
  /** The header the HTTP mount puts the trusted client ip in. */
  ipHeader: string;
}

export function auditPlugin({ logger, ipHeader }: AuditPluginOptions) {
  return {
    id: 'openpanel-audit',
    hooks: {
      after: [
        {
          matcher: (ctx: { path?: string }) =>
            !!ctx.path && !NOT_AUDITED.has(ctx.path),
          handler: createAuthMiddleware(async (ctx) => {
            const path = ctx.path;
            const returned = ctx.context.returned;
            const signedIn = ctx.context.newSession as SessionLike | null;
            const existing = (ctx.context as { session?: SessionLike | null })
              .session;
            const who = signedIn ?? existing ?? null;
            const attemptedEmail = (ctx.body as { email?: unknown } | undefined)
              ?.email;

            const entry: AuditEntry = {
              action: actionFor(path, returned),
              ...decideOutcome(path, !!signedIn, returned),
              userId: who?.user?.id ?? null,
              email:
                who?.user?.email ??
                (typeof attemptedEmail === 'string' ? attemptedEmail : null),
              sessionId: who?.session?.id ?? null,
              ip: ctx.headers?.get(ipHeader) ?? null,
              userAgent: ctx.headers?.get('user-agent') ?? null,
              target: path,
            };
            writeAuditLog(logger, entry);
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
