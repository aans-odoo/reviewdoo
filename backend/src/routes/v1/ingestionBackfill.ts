import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { Prisma, PrismaClient } from '@prisma/client';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { parseCommentUrl } from '../../platforms/github/index.js';

const prisma = new PrismaClient();

const router = Router();

router.use(authMiddleware);
router.use(requireRole('admin'));

/**
 * Admin-triggered backfill of `(externalCommentId, commentKind)` on legacy
 * `Reference` rows.
 *
 * The migration that introduced these columns left existing rows with NULLs.
 * For rows whose `url` matches a recognizable GitHub comment URL pattern, we
 * parse the URL via the platform adapter helper `parseCommentUrl` and populate
 * the keys in place. No re-ingestion happens - this is purely a key-recovery
 * pass.
 *
 * Counters returned:
 *   - `processed`  - total NULL-keyed References scanned
 *   - `matched`    - rows whose URL parsed and were updated with new keys
 *   - `unchanged`  - rows whose URL didn't parse, or whose parsed keys already
 *                    exist on another Reference (partial unique index, P2002).
 *                    The latter we silently skip rather than abort the whole
 *                    batch.
 */
router.post(
  '/',
  async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const refs = await prisma.reference.findMany({
        where: { externalCommentId: null },
        select: { id: true, url: true },
      });

      let matched = 0;
      let unchanged = 0;

      for (const ref of refs) {
        const parsed = parseCommentUrl(ref.url);
        if (!parsed) {
          unchanged++;
          continue;
        }

        try {
          await prisma.reference.update({
            where: { id: ref.id },
            data: {
              externalCommentId: parsed.externalCommentId,
              commentKind: parsed.commentKind,
            },
          });
          matched++;
        } catch (err) {
          // The partial unique index on (externalCommentId, commentKind) raises
          // P2002 when another Reference already owns these keys (e.g. a row
          // already ingested under the new schema). Treat as unchanged so one
          // collision doesn't abort the entire backfill.
          if (
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2002'
          ) {
            unchanged++;
            continue;
          }
          throw err;
        }
      }

      res.json({ processed: refs.length, matched, unchanged });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
