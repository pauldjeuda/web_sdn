import { config } from './config.js';
import { AdapterClient, type AdapterTls } from './adapter-client.js';

const tls: AdapterTls | undefined =
  config.ADAPTER_CA_PATH && config.ADAPTER_CERT_PATH && config.ADAPTER_KEY_PATH
    ? { ca: config.ADAPTER_CA_PATH, cert: config.ADAPTER_CERT_PATH, key: config.ADAPTER_KEY_PATH }
    : undefined;
const options = { token: config.ADAPTER_TOKEN, timeoutMs: config.ADAPTER_TIMEOUT_MS };
export { AdapterClient };
export const controllerClient = new AdapterClient(config.CONTROLLER_URL, { ...options, tls });
export const infraClient = new AdapterClient(config.INFRA_URL, { ...options, tls });
// Le simulateur n'existe qu'en mode simulé : jamais de TLS ni de jeton superflu vers un hôte réel.
export const simulatorClient = new AdapterClient(
  config.CONTROLLER_URL.replace(/\/controller\/?$/, ''),
  options,
);
