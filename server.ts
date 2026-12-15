import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createFxRouter } from './server/fxProxy.ts';
import { createInvoiceOcrRouter } from './server/invoiceOcrProxy.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

function mountProductionStatic(app: express.Express) {
  const distDir = path.resolve(__dirname, 'dist');
  app.use(express.static(distDir));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) {
      next();
      return;
    }
    const indexHtml = path.join(distDir, 'index.html');
    if (fs.existsSync(indexHtml)) {
      res.sendFile(indexHtml);
    } else {
      res.status(404).send('Build not found');
    }
  });
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  app.set('trust proxy', true);

  // Маршрут распознавания фото/PDF имеет собственный route-scoped лимит 20 МБ и валидацию
  app.use('/api/invoices', createInvoiceOcrRouter());

  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'cargo-calculator', timestamp: new Date().toISOString() });
  });

  app.use('/api/fx', createFxRouter());

  if (!isProduction) {
    try {
      process.env.DISABLE_HMR = 'true';
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: false,
          watch: null,
          ws: {
            server: httpServer,
          },
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } catch (err) {
      const distIndex = path.resolve(__dirname, 'dist', 'index.html');
      if (fs.existsSync(distIndex)) {
        mountProductionStatic(app);
      } else {
        throw err;
      }
    }
  } else {
    mountProductionStatic(app);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Cargo Calculator server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});
