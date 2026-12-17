import { config } from './config.js';

export class AdapterClient {
  constructor(private readonly baseUrl: string) {}
  async request<T>(path: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), config.ADAPTER_TIMEOUT_MS);
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        ...init, signal: controller.signal,
        headers: { authorization: `Bearer ${config.ADAPTER_TOKEN}`, 'x-request-id': crypto.randomUUID(), ...(init?.body ? { 'content-type': 'application/json' } : {}), ...init?.headers },
      });
      if (!response.ok) throw new Error(`ADAPTER_${response.status}`);
      if (response.status === 204) return undefined as T;
      const body = await response.text();
      return body ? JSON.parse(body) as T : undefined as T;
    } finally { clearTimeout(timer); }
  }
}
export const controllerClient = new AdapterClient(config.CONTROLLER_URL);
export const infraClient = new AdapterClient(config.INFRA_URL);
export const simulatorClient = new AdapterClient(config.CONTROLLER_URL.replace(/\/controller\/?$/, ''));
