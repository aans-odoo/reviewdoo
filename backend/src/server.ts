import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import { getConfig } from './config/index.js';
import { getCorsOptions } from './config/cors.js';
import { errorHandler } from './middleware/errorHandler.js';
import routes from './routes/index.js';
import mcpRoutes from './routes/mcp.js';
import { bootstrapPipeline } from './jobs/jobBootstrap.js';

const app = express();

// HTTP request logging
app.use(morgan('dev'));

app.use(express.json({
  limit: '50mb',
  verify: (req, _res, buf) => {
    (req as any).rawBody = buf;
  },
}));
app.use(cors(getCorsOptions()));

app.use('/api/v1', routes);

app.use('/mcp', mcpRoutes);

app.use(errorHandler);

// Only bind the HTTP listener outside of tests. Vitest sets NODE_ENV=test by
// default, so importing this module from supertest-based integration tests
// gives us the configured Express `app` without occupying a real port. Both
// `npm run dev` (tsx) and `npm start` (node dist/server.js) leave NODE_ENV
// unset or set to "development"/"production", so the listen path is preserved.
if (process.env.NODE_ENV !== 'test' && !process.env.VERCEL) {
  const config = getConfig();
  app.listen(config.port, () => {
    console.log(`Server running on port ${config.port}`);
    console.log('MCP endpoint mounted at /mcp (open, no auth required)');

    // Resume any in-flight ingestion work and start the polling scheduler.
    // Failures in bootstrap shouldn't take down the HTTP server - surface them
    // in the logs and let `/health`-style endpoints continue serving.
    bootstrapPipeline().catch((err) => {
      console.error('[server] bootstrapPipeline failed:', err);
    });
  });
}

export default app;
