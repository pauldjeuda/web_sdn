import type { Criteria, RuleSpec } from './types.js';
import { cidrsOverlap, parseCidr } from './match.js';

export type ProtectedConfig = { cidrs: string[]; ports: number[] };
export function intersectsManagement(criteria: Criteria, config: ProtectedConfig): boolean {
  for (const cidr of config.cidrs) {
    if (
      (criteria.ipv4_src && cidrsOverlap(criteria.ipv4_src, cidr)) ||
      (criteria.ipv4_dst && cidrsOverlap(criteria.ipv4_dst, cidr))
    )
      return true;
  }
  return (
    (criteria.tcp_src !== undefined && config.ports.includes(criteria.tcp_src)) ||
    (criteria.tcp_dst !== undefined && config.ports.includes(criteria.tcp_dst)) ||
    (criteria.udp_src !== undefined && config.ports.includes(criteria.udp_src)) ||
    (criteria.udp_dst !== undefined && config.ports.includes(criteria.udp_dst))
  );
}
/** Une règle qui jette ou redirige du trafic est « bornée » si elle vise une machine précise (MAC, port) ou une adresse IP valide. */
function isScoped(criteria: Criteria): boolean {
  return (
    criteria.eth_src !== undefined ||
    criteria.eth_dst !== undefined ||
    criteria.in_port !== undefined ||
    criteria.ipv4_src !== undefined ||
    criteria.ipv4_dst !== undefined
  );
}
function hasInvalidAddress(criteria: Criteria): boolean {
  return [criteria.ipv4_src, criteria.ipv4_dst].some(
    (value) => value !== undefined && parseCidr(value) === undefined,
  );
}
/**
 * RG5 : renvoie `false` si la règle peut couper l'accès de gestion.
 * Sont refusées les règles bloquantes (drop ou redirection) qui recouvrent un CIDR ou un port de gestion,
 * qui contiennent une adresse illisible, ou qui sont trop larges (aucun critère visant une machine ou une adresse).
 */
export function protectsManagement(rule: RuleSpec, config: ProtectedConfig): boolean {
  const blocking = rule.actions.some(
    (action) => action.type === 'drop' || (action.type === 'output' && action.port !== 'NORMAL'),
  );
  if (!blocking) return true;
  if (hasInvalidAddress(rule.criteres)) return false;
  if (intersectsManagement(rule.criteres, config)) return false;
  return isScoped(rule.criteres);
}
