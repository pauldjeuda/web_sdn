/** Nom de l'index violé lorsqu'une erreur Sequelize est une violation d'unicité MySQL (sinon null). */
export function uniqueViolation(error: unknown): string | null {
  const e = error as {
    name?: string;
    parent?: { sqlMessage?: string; errno?: number };
    original?: { sqlMessage?: string };
  } | null;
  if (!e || e.name !== 'SequelizeUniqueConstraintError') return null;
  const text = e.parent?.sqlMessage ?? e.original?.sqlMessage ?? '';
  return /for key '([^']+)'/.exec(text)?.[1] ?? 'inconnu';
}
