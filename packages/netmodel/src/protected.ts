import type { Criteria, RuleSpec } from './types.js';
import { cidrsOverlap } from './match.js';

export type ProtectedConfig = { cidrs: string[]; ports: number[] };
export function intersectsManagement(criteria: Criteria, config: ProtectedConfig): boolean {
  for (const cidr of config.cidrs) {
    if ((criteria.ipv4_src && cidrsOverlap(criteria.ipv4_src, cidr)) || (criteria.ipv4_dst && cidrsOverlap(criteria.ipv4_dst, cidr))) return true;
  }
  return (criteria.tcp_src !== undefined && config.ports.includes(criteria.tcp_src)) ||
    (criteria.tcp_dst !== undefined && config.ports.includes(criteria.tcp_dst)) ||
    (criteria.udp_src !== undefined && config.ports.includes(criteria.udp_src)) ||
    (criteria.udp_dst !== undefined && config.ports.includes(criteria.udp_dst));
}
export function protectsManagement(rule: RuleSpec, config: ProtectedConfig): boolean {
  if (!intersectsManagement(rule.criteres, config)) return true;
  return !rule.actions.some((action) => action.type === 'drop' || (action.type === 'output' && action.port !== 'NORMAL'));
}
