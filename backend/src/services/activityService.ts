import crypto from 'node:crypto';
import { PrismaClient, Prisma } from '@prisma/client';
import type { Request } from 'express';
import type { UserInfo } from '../types/api.js';
import { resolveGeo } from './geoipService.js';

const prisma = new PrismaClient();

// ---------------------------------------------------------------------------
// Event registry
//
// To add a new event:
//   1. Add its metadata shape to `ActivityEventMap`.
//   2. Add a label to `ACTIVITY_EVENTS` (optionally a `dedupe` window).
//   3. Call `logActivity('your.event', { ... })` where it happens.
// The `event` column is a plain string, so no migration is needed. The
// frontend picks up the label from `GET /activity/events` automatically; a
// custom details renderer is optional (it falls back to the raw metadata).
// ---------------------------------------------------------------------------

/** Metadata recorded for each event. Keep values small and never include secrets. */
export interface ActivityEventMap {
  'page.view': { path: string };
  'auth.login': Record<string, never>;
  'auth.login_failed': { email: string; reason: string };
  'auth.logout': Record<string, never>;
  'checklist.search': { query: string; resultCount: number };
  'checklist.semantic_search': { query: string; resultCount: number };
  'checklist.create': { description: string };
  'checklist.update': { description: string; fields: string[] };
  'checklist.delete': { description: string };
  'checklist.import': { imported: number; skipped: number };
  'checklist.export': { count: number };
  'mcp.tool_call': {
    tool: string;
    clientName: string | null;
    clientVersion: string | null;
    durationMs: number;
    isError: boolean;
    args?: Record<string, unknown>;
  };
  'indexer.run': { reason: string; stopReason: string; indexed: number; failed: number };
}

export type ActivityEvent = keyof ActivityEventMap;

export type ActivityCategory = 'navigation' | 'auth' | 'search' | 'checklist' | 'mcp' | 'system';

export interface ActivityEventDefinition<E extends ActivityEvent = ActivityEvent> {
  label: string;
  category: ActivityCategory;
  /**
   * Collapse repeats: if the same actor triggers this event with the same
   * `scope` within `windowMs` of the last logged one, it is not logged again.
   * Leave unset for events where every occurrence matters (edits, failed
   * sign-ins, MCP calls).
   */
  dedupe?: {
    windowMs: number;
    /** What counts as "the same" occurrence, e.g. the page path. Defaults to the event alone. */
    scope?: (metadata: ActivityEventMap[E]) => string;
  };
}

const MINUTE = 60_000;

export const ACTIVITY_EVENTS: { [E in ActivityEvent]: ActivityEventDefinition<E> } = {
  // A reload or a back-and-forth to the same page within the window is one view.
  'page.view': {
    label: 'Viewed page',
    category: 'navigation',
    dedupe: { windowMs: 30 * MINUTE, scope: (m) => m.path },
  },
  'auth.login': { label: 'Signed in', category: 'auth' },
  'auth.login_failed': { label: 'Failed sign-in', category: 'auth' },
  'auth.logout': { label: 'Signed out', category: 'auth' },
  // Re-running the same query (paging, filter changes, reload) is one search.
  'checklist.search': {
    label: 'Text search',
    category: 'search',
    dedupe: { windowMs: 5 * MINUTE, scope: (m) => m.query.toLowerCase() },
  },
  'checklist.semantic_search': {
    label: 'Semantic search',
    category: 'search',
    dedupe: { windowMs: 5 * MINUTE, scope: (m) => m.query.toLowerCase() },
  },
  'checklist.create': { label: 'Created checklist', category: 'checklist' },
  'checklist.update': { label: 'Edited checklist', category: 'checklist' },
  'checklist.delete': { label: 'Deleted checklist', category: 'checklist' },
  'checklist.import': { label: 'Imported checklists', category: 'checklist' },
  'checklist.export': { label: 'Exported checklists', category: 'checklist' },
  'mcp.tool_call': { label: 'MCP tool call', category: 'mcp' },
  'indexer.run': { label: 'Indexer run', category: 'system' },
};

export function isActivityEvent(value: unknown): value is ActivityEvent {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ACTIVITY_EVENTS, value);
}

// ---------------------------------------------------------------------------
// Actors and request context
// ---------------------------------------------------------------------------

export type ActivityActor =
  | { kind: 'user'; id: string }
  | { kind: 'visitor' }
  | { kind: 'system' };

export const VISITOR_ACTOR: ActivityActor = { kind: 'visitor' };
export const SYSTEM_ACTOR: ActivityActor = { kind: 'system' };

export function userActor(user: Pick<UserInfo, 'id'>): ActivityActor {
  return { kind: 'user', id: user.id };
}

export interface ActivityRequestContext {
  ipAddress: string | null;
  userAgent: string | null;
}

/**
 * Best-effort client IP: first `X-Forwarded-For` hop, else the socket address.
 */
export function extractIp(req: Request): string | null {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0]!.trim();
  }
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    return forwarded[0]!.trim();
  }
  return req.socket?.remoteAddress ?? null;
}

export function requestContext(req: Request): ActivityRequestContext {
  const ua = req.headers['user-agent'];
  return {
    ipAddress: extractIp(req),
    userAgent: typeof ua === 'string' ? ua.slice(0, MAX_USER_AGENT) : null,
  };
}

/** `user` when the request is authenticated, otherwise `visitor`. */
export function actorFromRequest(req: Request): ActivityActor {
  return req.user ? userActor(req.user) : VISITOR_ACTOR;
}

// ---------------------------------------------------------------------------
// Logging (fire-and-forget)
// ---------------------------------------------------------------------------

const MAX_USER_AGENT = 512;
/** Long strings in metadata (search queries, descriptions) are clipped to this. */
export const MAX_METADATA_STRING = 300;

export function clip(value: string, max = MAX_METADATA_STRING): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export interface LogActivityInput<E extends ActivityEvent> {
  actor: ActivityActor;
  metadata: ActivityEventMap[E];
  target?: { type: string; id: string };
  /** Pass an Express request, or an explicit context for non-HTTP callers. */
  request?: Request | ActivityRequestContext | null;
}

function resolveContext(request: LogActivityInput<ActivityEvent>['request']): ActivityRequestContext {
  if (!request) return { ipAddress: null, userAgent: null };
  if ('headers' in request) return requestContext(request);
  return request;
}

/** Writes are skipped under tests so suites never need the activity table. */
const loggingEnabled = process.env.NODE_ENV !== 'test';

/**
 * Records an activity without blocking the caller. Returns immediately; the
 * insert runs in the background and any failure is logged and swallowed, so
 * tracking can never slow down or break the request that triggered it.
 */
export function logActivity<E extends ActivityEvent>(event: E, input: LogActivityInput<E>): void {
  if (!loggingEnabled) return;
  let dedupeKey: string | null = null;
  try {
    const context = resolveContext(input.request);
    const { ipAddress, userAgent } = context;
    const dedupe = (ACTIVITY_EVENTS[event] as ActivityEventDefinition<E>).dedupe;
    dedupeKey = dedupe ? computeDedupeKey(event, input.actor, context, dedupe.scope?.(input.metadata) ?? '') : null;

    // Fast path: this process already logged it inside the window. Claiming
    // the key synchronously also stops two near-simultaneous repeats (e.g. a
    // double reload) from both getting through.
    if (dedupe && dedupeKey) {
      if (!claimDedupeKey(dedupeKey, dedupe.windowMs)) return;
    }

    const windowMs = dedupe?.windowMs ?? 0;
    const key = dedupeKey;
    void (async () => {
      // Slow path: another instance, or this one before a restart, may have
      // logged it. Uses the (dedupeKey, createdAt) index.
      if (key) {
        const recent = await prisma.activityLog.findFirst({
          where: { dedupeKey: key, createdAt: { gte: new Date(Date.now() - windowMs) } },
          select: { id: true },
        });
        if (recent) return;
      }
      // Resolve geo (cached/skipped for private IPs), then insert once.
      const geo = await resolveGeo(ipAddress);
      await prisma.activityLog.create({
        data: {
          event,
          actorKind: input.actor.kind,
          actorId: input.actor.kind === 'user' ? input.actor.id : null,
          targetType: input.target?.type ?? null,
          targetId: input.target?.id ?? null,
          metadata: input.metadata as Prisma.InputJsonValue,
          ipAddress,
          userAgent,
          geoCountry: geo.country,
          geoCountryCode: geo.countryCode,
          geoRegion: geo.region,
          geoCity: geo.city,
          dedupeKey: key,
        },
      });
    })().catch((err: unknown) => {
      // Nothing was written, so let the next occurrence try again.
      if (key) releaseDedupeKey(key);
      console.warn(`[activity] failed to record ${event}: ${errorLabel(err)}`);
    });
  } catch (err) {
    if (dedupeKey) releaseDedupeKey(dedupeKey);
    console.warn(`[activity] failed to record ${event}: ${errorLabel(err)}`);
  }
}

// ---------------------------------------------------------------------------
// Dedupe
// ---------------------------------------------------------------------------

/** key → time until which repeats are suppressed in this process. */
const recentKeys = new Map<string, number>();
const MAX_RECENT_KEYS = 10_000;

/**
 * Identity of the actor for dedupe. Users are identified by id (so the same
 * person on two devices is still one actor); visitors have no id, so the IP and
 * user agent stand in for one.
 */
function actorIdentity(actor: ActivityActor, ctx: ActivityRequestContext): string {
  if (actor.kind === 'user') return `user:${actor.id}`;
  if (actor.kind === 'system') return 'system';
  return `visitor:${ctx.ipAddress ?? ''}|${ctx.userAgent ?? ''}`;
}

/** Hashed so the stored key is short and doesn't repeat the IP/UA in plain text. */
function computeDedupeKey(
  event: ActivityEvent,
  actor: ActivityActor,
  ctx: ActivityRequestContext,
  scope: string,
): string {
  return crypto
    .createHash('sha256')
    .update(`${event}\u0000${actorIdentity(actor, ctx)}\u0000${scope}`)
    .digest('hex');
}

/** Returns false if the key is still inside its window; otherwise claims it. */
function claimDedupeKey(key: string, windowMs: number): boolean {
  const now = Date.now();
  const until = recentKeys.get(key);
  if (until !== undefined && until > now) return false;
  if (recentKeys.size >= MAX_RECENT_KEYS) pruneRecentKeys(now);
  recentKeys.set(key, now + windowMs);
  return true;
}

function releaseDedupeKey(key: string): void {
  recentKeys.delete(key);
}

function pruneRecentKeys(now: number): void {
  for (const [k, until] of recentKeys) {
    if (until <= now) recentKeys.delete(k);
  }
  // Still full of live keys: drop the oldest-inserted ones. Worst case a
  // repeat falls through to the DB check, which still catches it.
  if (recentKeys.size >= MAX_RECENT_KEYS) {
    const excess = recentKeys.size - MAX_RECENT_KEYS + 1;
    let i = 0;
    for (const k of recentKeys.keys()) {
      if (i++ >= excess) break;
      recentKeys.delete(k);
    }
  }
}

/** Test-only reset of the in-memory dedupe cache. */
export function __resetActivityDedupe(): void {
  recentKeys.clear();
}

function errorLabel(err: unknown): string {
  if (err instanceof Prisma.PrismaClientKnownRequestError) return err.code;
  if (err instanceof Error) return err.name;
  return 'unknown';
}

// ---------------------------------------------------------------------------
// Querying (admin feed)
// ---------------------------------------------------------------------------

export interface ActivityListParams {
  offset?: number;
  limit?: number;
  event?: string;
  category?: string;
  actorKind?: string;
  actorId?: string;
  from?: Date;
  to?: Date;
}

export interface ActivityLogView {
  id: string;
  event: string;
  actorKind: 'user' | 'visitor' | 'system';
  actor: { id: string; name: string; email: string; avatarUrl: string } | null;
  targetType: string | null;
  targetId: string | null;
  metadata: unknown;
  ipAddress: string | null;
  userAgent: string | null;
  geo: { country: string | null; countryCode: string | null; region: string | null; city: string | null };
  createdAt: string;
}

export const DEFAULT_ACTIVITY_LIMIT = 50;
/** Matches the frontend RangeNavigator's MAX_RANGE. */
export const MAX_ACTIVITY_LIMIT = 1000;
const ACTOR_KINDS = ['user', 'visitor', 'system'] as const;

export async function listActivity(
  params: ActivityListParams,
): Promise<{ items: ActivityLogView[]; total: number }> {
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const limit = Math.min(MAX_ACTIVITY_LIMIT, Math.max(1, Math.floor(params.limit ?? DEFAULT_ACTIVITY_LIMIT)));

  const where: Prisma.ActivityLogWhereInput = {};
  if (params.event) {
    where.event = params.event;
  } else if (params.category) {
    const events = (Object.keys(ACTIVITY_EVENTS) as ActivityEvent[]).filter(
      (e) => ACTIVITY_EVENTS[e].category === params.category,
    );
    where.event = { in: events };
  }
  if (params.actorKind && (ACTOR_KINDS as readonly string[]).includes(params.actorKind)) {
    where.actorKind = params.actorKind as (typeof ACTOR_KINDS)[number];
  }
  if (params.actorId) where.actorId = params.actorId;
  if (params.from || params.to) {
    where.createdAt = {
      ...(params.from ? { gte: params.from } : {}),
      ...(params.to ? { lte: params.to } : {}),
    };
  }

  const [rows, total] = await Promise.all([
    prisma.activityLog.findMany({
      where,
      include: { actor: { select: { id: true, name: true, email: true, avatarUrl: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: offset,
      take: limit,
    }),
    prisma.activityLog.count({ where }),
  ]);

  return {
    total,
    items: rows.map((row) => ({
      id: row.id,
      event: row.event,
      actorKind: row.actorKind,
      actor: row.actor,
      targetType: row.targetType,
      targetId: row.targetId,
      metadata: row.metadata,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      geo: {
        country: row.geoCountry,
        countryCode: row.geoCountryCode,
        region: row.geoRegion,
        city: row.geoCity,
      },
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

/** Event definitions for the UI (labels + filter options). */
export function listEventDefinitions(): Array<{
  event: ActivityEvent;
  label: string;
  category: ActivityCategory;
}> {
  return (Object.keys(ACTIVITY_EVENTS) as ActivityEvent[]).map((event) => ({
    event,
    label: ACTIVITY_EVENTS[event].label,
    category: ACTIVITY_EVENTS[event].category,
  }));
}
