import type { z } from 'zod';
import type { actionSchema, criteriaSchema, ruleSchema } from '@sdn/shared';

export type Criteria = z.infer<typeof criteriaSchema>;
export type Action = z.infer<typeof actionSchema>;
export type RuleSpec = z.infer<typeof ruleSchema> & { id?: string };
export type Conflict = { code: string; severity: 'bloquant' | 'avertissement'; rules: string[] };
export type NetMachine = {
  id: string;
  mac: string;
  switch_id: string;
  etat: 'demarree' | 'arretee';
};
export type NetSwitch = { id: string; etat: 'actif' | 'en_panne' | 'deconnecte' };
export type NetLink = { a: string; b: string; etat: 'actif' | 'en_panne' };
export type NetworkModel = {
  machines: NetMachine[];
  switches: NetSwitch[];
  liens: NetLink[];
  regles: RuleSpec[];
  portMap?: Record<string, number>;
};
export type ProbePacket = { src: string; dst: string; proto?: 1 | 6 | 17; port?: number };
export type ProbeResult = {
  allowed: boolean;
  blockedAt?: string;
  reason?: string;
  path: string[];
  uncertain?: boolean;
};
