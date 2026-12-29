/** Règles de câblage (CU4). OVS sans STP : une boucle de liens provoquerait une tempête de diffusion, elle est donc refusée. */
export type Edge = { a: string; b: string };
export function connected(edges: Edge[], from: string, to: string): boolean {
  const adjacency = new Map<string, string[]>();
  for (const { a, b } of edges) {
    adjacency.set(a, [...(adjacency.get(a) ?? []), b]);
    adjacency.set(b, [...(adjacency.get(b) ?? []), a]);
  }
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length) {
    const node = queue.shift()!;
    if (node === to) return true;
    for (const next of adjacency.get(node) ?? [])
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
  }
  return false;
}
export type LinkCheck =
  | { ok: true }
  | { ok: false; code: 'LINK_SELF' | 'LINK_EXISTS' | 'LINK_WOULD_CREATE_LOOP'; detail: string };
export function checkNewLink(edges: Edge[], a: string, b: string): LinkCheck {
  if (a === b)
    return { ok: false, code: 'LINK_SELF', detail: 'Un lien relie deux switchs distincts.' };
  if (edges.some((edge) => (edge.a === a && edge.b === b) || (edge.a === b && edge.b === a)))
    return { ok: false, code: 'LINK_EXISTS', detail: 'Ces deux switchs sont déjà reliés.' };
  if (connected(edges, a, b))
    return {
      ok: false,
      code: 'LINK_WOULD_CREATE_LOOP',
      detail:
        'Ce lien créerait une boucle (pas de STP) : les switchs sont déjà joints par un autre chemin.',
    };
  return { ok: true };
}
