import { QueryTypes } from 'sequelize';
import type { NetworkModel, RuleSpec } from '@sdn/netmodel';
import { sequelize } from './db.js';

type RuleRow = {
  id: number;
  switch_id: string;
  nom: string;
  priorite: number;
  table_id: number;
  criteres: unknown;
  actions: unknown;
};
const decode = <T>(value: unknown): T =>
  (typeof value === 'string' ? JSON.parse(value) : value) as T;
export const toRuleSpec = (row: RuleRow): RuleSpec =>
  ({
    id: String(row.id),
    switch_id: row.switch_id,
    nom: row.nom,
    priorite: row.priorite,
    table_id: row.table_id,
    criteres: decode(row.criteres) ?? {},
    actions: decode(row.actions) ?? [],
  }) as RuleSpec;

/** Règles réellement en vigueur : appliquées ou désynchronisées (les brouillons et les suppressions n'agissent pas sur le réseau). */
export async function loadActiveRules(switchId?: string, excludeId?: number): Promise<RuleSpec[]> {
  const rows = await sequelize.query<RuleRow>(
    `SELECT id,switch_id,nom,priorite,table_id,criteres,actions FROM regles_flux WHERE etat IN ('applique','desynchronise')
     ${switchId ? 'AND switch_id=:switch' : ''} ${excludeId ? 'AND id<>:exclude' : ''}`,
    { replacements: { switch: switchId, exclude: excludeId }, type: QueryTypes.SELECT },
  );
  return rows.map(toRuleSpec);
}
export async function loadNetworkModel(): Promise<NetworkModel> {
  const q = <T extends object>(sql: string): Promise<T[]> =>
    sequelize.query<T>(sql, { type: QueryTypes.SELECT });
  const [machines, switches, links, rules] = await Promise.all([
    q<{ id: string; switch_id: string; adresse_mac: string; etat: string }>(
      'SELECT id,switch_id,adresse_mac,etat FROM machines WHERE supprime_le IS NULL',
    ),
    q<{ id: string; etat: string }>('SELECT id,etat FROM switches WHERE supprime_le IS NULL'),
    q<{ extremite_a_id: string; extremite_b_id: string; etat: string }>(
      "SELECT extremite_a_id,extremite_b_id,etat FROM liens WHERE supprime_le IS NULL AND type='switch_switch'",
    ),
    loadActiveRules(),
  ]);
  return {
    machines: machines.map((item) => ({
      id: item.id,
      mac: item.adresse_mac,
      switch_id: item.switch_id,
      etat: item.etat === 'demarree' ? ('demarree' as const) : ('arretee' as const),
    })),
    switches: switches.map((item) => ({
      id: item.id,
      etat: item.etat === 'actif' ? ('actif' as const) : ('deconnecte' as const),
    })),
    liens: links.map((item) => ({
      a: item.extremite_a_id,
      b: item.extremite_b_id,
      etat: item.etat === 'actif' ? ('actif' as const) : ('en_panne' as const),
    })),
    regles: rules,
  };
}
