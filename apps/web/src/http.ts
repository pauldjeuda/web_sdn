export async function csrf(): Promise<string> {
  const result = await fetch('/api/v1/auth/csrf', { credentials: 'include' }).then((r) => r.json()) as { csrfToken: string };
  return result.csrfToken;
}
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1${path}`, { credentials: 'include', ...init, headers: { 'content-type': 'application/json', ...(init?.method && init.method !== 'GET' ? { 'Idempotency-Key': crypto.randomUUID() } : {}), ...init?.headers } });
  if (!response.ok) { const failure = await response.json().catch(() => ({})) as { detail?: string; code?: string }; throw new Error(failure.detail ?? failure.code ?? (response.status === 401 ? 'SESSION_REQUIRED' : `HTTP_${response.status}`)); }
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}
/** Mutation authentifiée (CSRF + Idempotency-Key) quelle que soit la méthode. */
export async function send<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const token = await csrf();
  return api<T>(path, { method, headers: { 'x-csrf-token': token, 'Idempotency-Key': crypto.randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
