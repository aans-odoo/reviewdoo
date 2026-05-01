import express from 'express';
import cors from 'cors';
import { getConfig } from './config/index.js';
import { getCorsOptions } from './config/cors.js';
import { errorHandler } from './middleware/errorHandler.js';
import routes from './routes/index.js';

const app = express();

app.use(express.json({
  verify: (req, _res, buf) => {
    (req as any).rawBody = buf;
  },
}));
app.use(cors(getCorsOptions()));

app.use('/api/v1', routes);

app.use(errorHandler);

const config = getConfig();
app.listen(config.port, () => {
  console.log(`Server running on port ${config.port}`);
});

export default app;
