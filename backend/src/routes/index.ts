import { Router } from 'express';
import authRoutes from './v1/auth.js';
import userRoutes from './v1/users.js';
import smtpConfigRoutes from './v1/smtpConfig.js';
import aiKeyRoutes from './v1/aiKeys.js';
import reviewChecklistRoutes from './v1/reviewChecklists.js';
import categoryRoutes from './v1/categories.js';
import retrievalRoutes from './v1/retrieval.js';
import mcpClientRoutes from './v1/mcpClients.js';
import appSettingsRoutes from './v1/appSettings.js';
import activityRoutes from './v1/activity.js';

const router = Router();

router.use('/auth', authRoutes);
router.use('/users', userRoutes);
router.use('/smtp-config', smtpConfigRoutes);
router.use('/ai-keys', aiKeyRoutes);
router.use('/review-checklists', reviewChecklistRoutes);
router.use('/categories', categoryRoutes);
router.use('/retrieval', retrievalRoutes);
router.use('/mcp-clients', mcpClientRoutes);
router.use('/app-settings', appSettingsRoutes);
router.use('/activity', activityRoutes);

export default router;
