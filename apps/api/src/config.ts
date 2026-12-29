import { z } from 'zod';
import { parseCidr } from '@sdn/netmodel';

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_BASE_URL: z.url().default('https://localhost:8443'),
    // Autres adresses autorisées pour ouvrir l'interface (nom d'hôte, IP du réseau local), séparées par des virgules.
    APP_EXTRA_ORIGINS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      )
      .refine((items) => items.every((item) => /^https:\/\/[A-Za-z0-9._[\]:-]+$/.test(item)), {
        message: 'APP_EXTRA_ORIGINS : liste d’origines https:// séparées par des virgules.',
      }),
    // Derrière un proxy sur la même machine : 127.0.0.1 (sinon l'adresse du client pourrait être falsifiée en contournant le proxy).
    API_HOST: z.string().min(1).default('0.0.0.0'),
    HELPER_SOCKET: z.string().min(1).default('/run/sdn/helper.sock'),
    RESOURCES_AUTO_PREPARE: z.enum(['true', 'false']).default('false'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    INFRA_MODE: z.enum(['simulated', 'real']).default('simulated'),
    CONTROLLER_URL: z.url().default('http://localhost:9000/controller'),
    INFRA_URL: z.url().default('http://localhost:9000/infra'),
    ADAPTER_TOKEN: z.string().min(20),
    ADAPTER_CA_PATH: z.string().min(1).optional(),
    ADAPTER_CERT_PATH: z.string().min(1).optional(),
    ADAPTER_KEY_PATH: z.string().min(1).optional(),
    JWT_PRIVATE_KEY_PATH: z.string().min(1).default('./keys/jwt.key'),
    JWT_PUBLIC_KEY_PATH: z.string().min(1).default('./keys/jwt.pub'),
    JWT_TTL_MINUTES: z.coerce.number().int().positive().default(30),
    SESSION_ABSOLUTE_HOURS: z.coerce.number().positive().default(8),
    COOKIE_SECURE: z.enum(['true', 'false']).default('true'),
    LOGIN_MAX_FAILURES: z.coerce.number().int().positive().default(5),
    LOGIN_LOCK_MINUTES: z.coerce.number().int().positive().default(15),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
    MANAGEMENT_CIDRS: z
      .string()
      .default('10.20.0.0/16')
      .transform((value) =>
        value
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      )
      .refine((items) => items.length > 0 && items.every((item) => parseCidr(item) !== undefined), {
        message: 'MANAGEMENT_CIDRS : liste de CIDR IPv4 séparés par des virgules.',
      }),
    MANAGEMENT_PORTS: z
      .string()
      .default('22,443,3000,6653,8080,8443')
      .transform((value) => value.split(',').map((item) => Number(item.trim())))
      .refine(
        (items) =>
          items.length > 0 &&
          items.every((port) => Number.isInteger(port) && port >= 1 && port <= 65535),
        { message: 'MANAGEMENT_PORTS : liste de ports 1-65535 séparés par des virgules.' },
      ),
    RATE_LIMIT_LOGIN_IP_MAX: z.coerce.number().int().positive().default(30),
    RATE_LIMIT_LOGIN_ACCOUNT_MAX: z.coerce.number().int().positive().default(10),
    RATE_LIMIT_LOGIN_WINDOW_SEC: z.coerce.number().int().positive().default(900),
    RATE_LIMIT_API_PER_MIN: z.coerce.number().int().positive().default(300),
    RATE_LIMIT_MUTATIONS_PER_MIN: z.coerce.number().int().positive().default(60),
    OVS_CONTROLLER_TARGET: z
      .string()
      .regex(/^(tcp|ssl):[a-zA-Z0-9._-]+:[0-9]{2,5}$/)
      .default('tcp:controller:6653'),
    VM_WAIT_MS: z.coerce.number().int().min(500).max(600000).default(8000),
    ADAPTER_TIMEOUT_MS: z.coerce.number().int().min(100).max(120000).default(10000),
    OPERATION_LOCK_TTL_MS: z.coerce.number().int().min(1000).max(600000).default(30000),
    OPERATION_LOCK_WAIT_MS: z.coerce.number().int().min(0).max(60000).default(3000),
    MAX_SWITCHES_PER_HOST: z.coerce.number().int().positive().default(16),
    CONSOLE_TICKET_TTL_SEC: z.coerce.number().int().positive().default(30),
    MAX_MACHINES_PER_HOST: z.coerce.number().int().positive().default(20),
    METRICS_INTERVAL_SEC: z.coerce.number().int().min(1).max(3600).default(15),
    RECONCILE_INTERVAL_SEC: z.coerce.number().int().min(30).max(86400).default(30),
    AUTO_CORRECT_DRIFT: z.enum(['true', 'false']).default('false'),
    AUTO_RESYNC_ON_RECONNECT: z.enum(['true', 'false']).default('true'),
    REDIS_URL: z.url().default('redis://localhost:6379'),
    DB_HOST: z.string().default('localhost'),
    DB_PORT: z.coerce.number().int().default(3306),
    // mysql2 ≥ 3.27 refuse caching_sha2_password sans TLS, sauf demande explicite : réservé à une base sur boucle locale ou réseau interne.
    DB_ALLOW_PUBLIC_KEY_RETRIEVAL: z.enum(['true', 'false']).default('false'),
    DB_NAME: z.string().default('sdn'),
    DB_APP_USER: z.string().default('sdn_app'),
    DB_APP_PASSWORD: z.string().min(1),
    ADMIN_EMAIL: z.email(),
    ADMIN_INITIAL_PASSWORD: z.string().min(12),
    DB_MIGRATOR_USER: z.string().default('sdn_migrator'),
    DB_MIGRATOR_PASSWORD: z.string().min(1),
  })
  .refine((values) => values.NODE_ENV !== 'production' || values.COOKIE_SECURE === 'true', {
    message: 'COOKIE_SECURE doit être true en production.',
    path: ['COOKIE_SECURE'],
  })
  .refine(
    (values) =>
      [values.ADAPTER_CA_PATH, values.ADAPTER_CERT_PATH, values.ADAPTER_KEY_PATH].filter(Boolean)
        .length %
        3 ===
      0,
    {
      message: 'ADAPTER_CA_PATH, ADAPTER_CERT_PATH et ADAPTER_KEY_PATH vont ensemble (mTLS).',
      path: ['ADAPTER_CA_PATH'],
    },
  )
  .refine(
    (values) =>
      values.INFRA_MODE !== 'real' ||
      (values.CONTROLLER_URL.startsWith('https://') &&
        values.INFRA_URL.startsWith('https://') &&
        values.ADAPTER_CA_PATH !== undefined &&
        values.ADAPTER_CERT_PATH !== undefined &&
        values.ADAPTER_KEY_PATH !== undefined),
    {
      message:
        'En mode réel, CONTROLLER_URL et INFRA_URL doivent être en https:// et les trois chemins mTLS ADAPTER_*_PATH configurés.',
      path: ['INFRA_MODE'],
    },
  );

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  process.stderr.write(
    `Configuration invalide : ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}\n`,
  );
  process.exit(1);
}
export const config = parsed.data;
const origins = new Set([config.APP_BASE_URL, ...config.APP_EXTRA_ORIGINS]);
export const originAllowed = (origin: string | undefined): boolean =>
  origin !== undefined && origins.has(origin);
