import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_BASE_URL: z.url().default('http://localhost:8080'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  INFRA_MODE: z.enum(['simulated', 'real']).default('simulated'),
  CONTROLLER_URL: z.url().default('http://localhost:9000/controller'),
  INFRA_URL: z.url().default('http://localhost:9000/infra'),
  ADAPTER_TOKEN: z.string().min(20),
  JWT_PRIVATE_KEY_PATH: z.string().min(1).default('./keys/jwt.key'),
  JWT_PUBLIC_KEY_PATH: z.string().min(1).default('./keys/jwt.pub'),
  JWT_TTL_MINUTES: z.coerce.number().int().positive().default(30),
  SESSION_ABSOLUTE_HOURS: z.coerce.number().positive().default(8),
  COOKIE_SECURE: z.enum(['true', 'false']).default('false'),
  LOGIN_MAX_FAILURES: z.coerce.number().int().positive().default(5),
  LOGIN_LOCK_MINUTES: z.coerce.number().int().positive().default(15),
  RECONCILE_INTERVAL_SEC: z.coerce.number().int().min(30).max(86400).default(300),
  AUTO_CORRECT_DRIFT: z.enum(['true', 'false']).default('false'),
  AUTO_RESYNC_ON_RECONNECT: z.enum(['true', 'false']).default('true'),
  REDIS_URL: z.url().default('redis://localhost:6379'),
  DB_HOST: z.string().default('localhost'), DB_PORT: z.coerce.number().int().default(3306),
  DB_NAME: z.string().default('sdn'), DB_APP_USER: z.string().default('sdn_app'),
  DB_APP_PASSWORD: z.string().min(1), ADMIN_EMAIL: z.email(), ADMIN_INITIAL_PASSWORD: z.string().min(12),
  DB_MIGRATOR_USER: z.string().default('sdn_migrator'), DB_MIGRATOR_PASSWORD: z.string().min(1),
}).refine((values) => values.NODE_ENV !== 'production' || values.COOKIE_SECURE === 'true', {
  message: 'COOKIE_SECURE doit être true en production.', path: ['COOKIE_SECURE'],
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  process.stderr.write(`Configuration invalide : ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}\n`);
  process.exit(1);
}
export const config = parsed.data;
