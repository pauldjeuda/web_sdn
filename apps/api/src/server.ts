import { app, redis } from './app.js';
import { config } from './config.js';
import { initializeDatabase, sequelize } from './db.js';
import { operationsQueue } from './jobs.js';

async function bootstrap(): Promise<void> {
  await initializeDatabase();
  const server = app.listen(config.API_PORT, '0.0.0.0', () => process.stdout.write(`API SDN prête sur :${config.API_PORT}\n`));
  const stop = (): void => { server.close(() => { void Promise.all([sequelize.close(), redis.quit(), operationsQueue.close()]); }); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
bootstrap().catch((error: unknown) => { process.stderr.write(`Démarrage impossible : ${error instanceof Error ? error.message : 'erreur inconnue'}\n`); process.exit(1); });
