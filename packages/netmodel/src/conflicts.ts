import { ruleSchema } from '@sdn/shared';
import type { Conflict, RuleSpec } from './types.js';
import { canonicalCriteria, covers, overlap } from './match.js';

function decisive(rule: RuleSpec): boolean {
  return rule.actions.some((a) => a.type === 'drop' || a.type === 'output');
}
function canonicalActions(rule: RuleSpec): string {
  return JSON.stringify(rule.actions);
}
export function validateRule(rule: RuleSpec): string[] {
  const parsed = ruleSchema.safeParse(rule);
  const errors = parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
  if (rule.criteres.ipv4_src || rule.criteres.ipv4_dst) {
    if (rule.criteres.eth_type !== 0x0800)
      errors.push('Les critères IPv4 exigent eth_type=0x0800.');
  }
  if (
    (rule.criteres.tcp_src !== undefined || rule.criteres.tcp_dst !== undefined) &&
    rule.criteres.ip_proto !== 6
  )
    errors.push('Les critères TCP exigent ip_proto=6.');
  if (
    (rule.criteres.udp_src !== undefined || rule.criteres.udp_dst !== undefined) &&
    rule.criteres.ip_proto !== 17
  )
    errors.push('Les critères UDP exigent ip_proto=17.');
  if (rule.criteres.ip_proto !== undefined && rule.criteres.eth_type !== 0x0800)
    errors.push('ip_proto exige eth_type=0x0800.');
  if (
    rule.actions.some((a) => a.type === 'drop') &&
    (rule.actions.length !== 1 || rule.actions[0]?.type !== 'drop')
  )
    errors.push('drop doit être l’action unique.');
  if (rule.actions.some((a, i) => a.type === 'meter' && i !== 0))
    errors.push('meter doit être la première action.');
  if (rule.actions.some((a) => a.type === 'goto_table' && a.table_id <= rule.table_id))
    errors.push('goto_table doit être strictement croissante.');
  return [...new Set(errors)];
}
export function detectConflicts(candidate: RuleSpec, existing: RuleSpec[]): Conflict[] {
  const errors = validateRule(candidate);
  const conflicts: Conflict[] = errors.map((message) => ({
    code: message.includes('goto_table') ? 'GOTO_TABLE_INVALID' : 'VALIDATION_FAILED',
    severity: 'bloquant',
    rules: [candidate.id ?? candidate.nom],
  }));
  for (const rule of existing.filter(
    (r) => r.switch_id === candidate.switch_id && r.table_id === candidate.table_id,
  )) {
    const names = [candidate.id ?? candidate.nom, rule.id ?? rule.nom];
    if (
      candidate.priorite === rule.priorite &&
      canonicalCriteria(candidate.criteres) === canonicalCriteria(rule.criteres)
    ) {
      conflicts.push({
        code:
          canonicalActions(candidate) === canonicalActions(rule)
            ? 'RULE_DUPLICATE'
            : 'RULE_CONTRADICTION',
        severity: 'bloquant',
        rules: names,
      });
    } else if (
      candidate.priorite === rule.priorite &&
      overlap(candidate.criteres, rule.criteres) &&
      canonicalActions(candidate) !== canonicalActions(rule)
    ) {
      conflicts.push({ code: 'RULE_CONTRADICTION', severity: 'bloquant', rules: names });
    } else if (
      rule.priorite > candidate.priorite &&
      decisive(rule) &&
      covers(rule.criteres, candidate.criteres)
    ) {
      conflicts.push({ code: 'RULE_SHADOWED', severity: 'avertissement', rules: names });
    } else if (
      candidate.priorite > rule.priorite &&
      decisive(candidate) &&
      overlap(candidate.criteres, rule.criteres) &&
      canonicalActions(candidate) !== canonicalActions(rule)
    ) {
      conflicts.push({ code: 'RULE_SHADOWS', severity: 'avertissement', rules: names });
    }
  }
  return conflicts;
}
