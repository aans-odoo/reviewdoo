import { Router } from 'express';
import authRoutes from './v1/auth.js';
import userRoutes from './v1/users.js';
import smtpConfigRoutes from './v1/smtpConfig.js';
import aiModelConfigRoutes from './v1/aiModelConfigs.js';
import authorRoutes from './v1/authors.js';
import ingestionLogRoutes from './v1/ingestionLogs.js';
import webhookRoutes from './v1/webhooks.js';
import reviewChecklistRoutes from './v1/reviewChecklists.js';
import guidelineRoutes from './v1/guidelines.js';
import tagRoutes from './v1/tags.js';
import retrievalRoutes from './v1/retrieval.js';
import promptGeneratorRoutes from './v1/promptGenerator.js';

const router = Router();

router.use('/auth', authRoutes);
router.use('/users', userRoutes);
router.use('/smtp-config', smtpConfigRoutes);
router.use('/ai-model-configs', aiModelConfigRoutes);
router.use('/authors', authorRoutes);
router.use('/ingestion-logs', ingestionLogRoutes);
router.use('/webhooks', webhookRoutes);
router.use('/review-checklists', reviewChecklistRoutes);
router.use('/guidelines', guidelineRoutes);
router.use('/tags', tagRoutes);
router.use('/retrieval', retrievalRoutes);
router.use('/prompt-generator', promptGeneratorRoutes);

export default router;
