import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import { getConfig } from './config/index.js';
import { getCorsOptions } from './config/cors.js';
import { errorHandler } from './middleware/errorHandler.js';
import routes from './routes/index.js';
import mcpRoutes from './routes/mcp.js';
import { requestRun as requestIndexerRun } from './services/indexer.js';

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
  });
}

// Backfill missing or stale embeddings on every process start (Req 9.1, 9.6).
// This runs at module load, outside the listen guard, so it also fires on each
// Vercel cold start (api/index.ts imports this module). Skipped in tests so
// importing the app never starts background Gemini work. requestRun never
// throws and does not block startup.
if (process.env.NODE_ENV !== 'test') {
  requestIndexerRun('startup');
}

export default app;
