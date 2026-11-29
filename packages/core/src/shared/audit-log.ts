import type { Logger } from '../logger';

/**
 * The access audit trail (HIPAA §164.312(b)): one line per dashboard call and
 * per sign-in attempt, saying who did what, to which resource, from where, and
 * whether it was allowed.
 *
 * Every line is `{ audit: AuditEntry }` with the message `audit`, so a log
 * store can select the trail with one filter (CloudWatch: `{ $.msg = "audit" }`).
 *
 * The `audit` object is exempt from the logger's key-based redaction (see
 * `pino-logger.ts`): an audit line that hides the user's email and ip is
 * useless. That is safe only because entries are built here from fixed fields
 * and an id allowlist — never from request input, which can carry PHI and
 * credentials.
 */
export const AUDIT_LOG_KEY = 'audit' as const;
export const AUDIT_LOG_MESSAGE = 'audit' as const;

export type AuditOutcome = 'success' | 'denied' | 'failure';

export interface AuditEntry {
  /** `trpc.query`, `trpc.mutation`, `auth.sign_in`, `auth.sign_up`, ... */
  action: string;
  outcome: AuditOutcome;
  /** Null for a share-link viewer or a failed sign-in. */
  userId: string | null;
  email: string | null;
  /** The auth session's id, never its token. */
  sessionId: string | null;
  ip: string | null;
  userAgent: string | null;
  /** tRPC procedure path, or the better-auth endpoint path. */
  target: string;
  /** The ids the call was about; see `pickAuditResource`. */
  resource?: Record<string, string>;
  /** The error code when the outcome is not `success`. */
  errorCode?: string;
  durationMs?: number;
}

// Top-level input fields that identify WHAT was accessed. Ids only: the trail
// must say a profile was viewed without copying anything stored about it.
const RESOURCE_ID_FIELDS = [
  'organizationId',
  'projectId',
  'dashboardId',
  'reportId',
  'shareId',
  'profileId',
  'sessionId',
  'eventId',
  'groupId',
  'cohortId',
  'id',
] as const;

const MAX_RESOURCE_ID_LENGTH = 128;

/** The allowlisted id fields of a raw input, as strings; undefined if none. */
export function pickAuditResource(
  rawInput: unknown
): Record<string, string> | undefined {
  if (rawInput === null || typeof rawInput !== 'object') {
    return undefined;
  }
  const input = rawInput as Record<string, unknown>;
  const resource: Record<string, string> = {};
  for (const field of RESOURCE_ID_FIELDS) {
    const value = input[field];
    if (typeof value === 'string' && value.length <= MAX_RESOURCE_ID_LENGTH) {
      resource[field] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      resource[field] = String(value);
    }
  }
  return Object.keys(resource).length > 0 ? resource : undefined;
}

/** Writes one audit line. Never throws: auditing must not break the call. */
export function writeAuditLog(logger: Logger, entry: AuditEntry): void {
  try {
    logger.info({ [AUDIT_LOG_KEY]: entry }, AUDIT_LOG_MESSAGE);
  } catch {
    // A logger that throws has nowhere to report it either.
  }
}
