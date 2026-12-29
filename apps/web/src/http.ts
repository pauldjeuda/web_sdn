let pending: Promise<string> | undefined;
/**
 * Jeton CSRF. Chaque appel à /auth/csrf remplace le cookie : on réutilise donc le jeton en place,
 * sinon deux actions simultanées s'invalideraient l'une l'autre.
 */
export async function csrf(): Promise<string> {
  const current = document.cookie
    .split('; ')
    .find((item) => item.startsWith('sdn_csrf='))
    ?.slice('sdn_csrf='.length);
  if (current) return current;
  pending ??= fetch('/api/v1/auth/csrf', { credentials: 'include' })
    .then((r) => r.json())
    .then((body: { csrfToken: string }) => body.csrfToken)
    .finally(() => {
      pending = undefined;
    });
  return pending;
}
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    credentials: 'include',
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.method && init.method !== 'GET' ? { 'Idempotency-Key': crypto.randomUUID() } : {}),
      ...init?.headers,
    },
  });
  if (!response.ok) {
    const failure = (await response.json().catch(() => ({}))) as { detail?: string; code?: string };
    throw new Error(
      failure.detail ??
        failure.code ??
        (response.status === 401 ? 'SESSION_REQUIRED' : `HTTP_${response.status}`),
    );
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}
/** Mutation authentifiée (CSRF + Idempotency-Key) quelle que soit la méthode. */
export async function send<T>(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  const token = await csrf();
  return api<T>(path, {
    method,
    headers: { 'x-csrf-token': token, 'Idempotency-Key': crypto.randomUUID() },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

type OperationState = { statut: string; erreur?: { detail?: string } | string | null };
/** Attend la fin réelle d'une opération : rien n'est annoncé comme fait avant d'avoir été vérifié sur le réseau. */
export async function waitOperation(id: string, timeoutMs = 90_000): Promise<void> {
  const limit = Date.now() + timeoutMs;
  while (Date.now() < limit) {
    const operation = await api<OperationState>(`/operations/${id}`);
    if (operation.statut === 'appliquee') return;
    if (['refusee', 'annulee', 'echec'].includes(operation.statut)) {
      const detail =
        typeof operation.erreur === 'string' ? operation.erreur : operation.erreur?.detail;
      throw new Error(
        detail ?? 'L’opération n’a pas abouti ; le réseau a été remis dans son état précédent.',
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error('L’opération prend plus de temps que prévu : suivez-la dans « Opérations ».');
}
