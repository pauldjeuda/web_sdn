import { z } from 'zod';
import { roles } from './enums.js';

export const uuidSchema = z.string().uuid();
export const roleSchema = z.enum(roles);
export const loginSchema = z
  .object({
    email: z.email().max(190),
    password: z.string().min(1).max(256),
  })
  .strict();
export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(256),
    newPassword: z.string().min(12).max(256),
  })
  .strict();
export const createUserSchema = z
  .object({
    nom: z.string().trim().min(2).max(100),
    email: z.email().max(190),
    role: roleSchema,
  })
  .strict();
export const updateUserSchema = z
  .object({
    role: roleSchema.optional(),
    etat: z.enum(['actif', 'desactive']).optional(),
  })
  .strict()
  .refine(
    (value) => value.role !== undefined || value.etat !== undefined,
    'Indiquez un rôle ou un état à modifier.',
  );
export const createMachineSchema = z
  .object({
    hote_id: uuidSchema,
    switch_id: uuidSchema,
    nom: z.string().regex(/^[a-z][a-z0-9_-]{1,30}$/),
    vcpu: z.number().int().min(1).max(8),
    memoire_mo: z.number().int().min(256).max(8192),
    disque_go: z.number().int().min(1).max(100),
    image: z.string().regex(/^[a-z0-9_-]{1,100}$/),
  })
  .strict();

export const isolationParametersSchema = z
  .object({
    machines: z
      .array(uuidSchema)
      .min(1)
      .max(20)
      .refine(
        (ids) => new Set(ids).size === ids.length,
        'Une machine ne peut apparaître qu’une fois.',
      ),
    mode: z.enum(['totale', 'groupe']).default('totale'),
  })
  .strict();
const cidrSchema = z
  .string()
  .regex(
    /^(?:\d{1,3}\.){3}\d{1,3}(?:\/(?:[0-9]|[12][0-9]|3[0-2]))?$/,
    'Adresse IPv4 ou CIDR attendu.',
  );
export const firewallParametersSchema = z
  .object({
    machine: uuidSchema,
    politique_defaut: z.enum(['bloquer', 'autoriser']).default('autoriser'),
    regles: z
      .array(
        z
          .object({
            sens: z.enum(['entrant', 'sortant']),
            protocole: z.enum(['tcp', 'udp', 'icmp', 'tous']),
            port: z.number().int().min(1).max(65535).optional(),
            distant_cidr: cidrSchema.optional(),
            action: z.enum(['autoriser', 'bloquer']),
          })
          .strict()
          .refine(
            (rule) =>
              rule.port === undefined || rule.protocole === 'tcp' || rule.protocole === 'udp',
            { message: 'Un port exige le protocole TCP ou UDP.' },
          ),
      )
      .max(20),
  })
  .strict();
export const rateLimitParametersSchema = z
  .object({
    machine: uuidSchema,
    debit_max_kbps: z.number().int().min(64).max(1_000_000),
    sens: z.enum(['entrant', 'sortant', 'les_deux']).default('les_deux'),
    rafale_kb: z.number().int().min(1).max(100_000).optional(),
  })
  .strict();
export const policyCodes = ['isolation', 'pare_feu_simple', 'limitation_debit'] as const;
export const policyRequestSchema = z.discriminatedUnion('code', [
  z
    .object({
      code: z.literal('isolation'),
      parametres: isolationParametersSchema,
      acknowledgeWarnings: z.boolean().default(false),
    })
    .strict(),
  z
    .object({
      code: z.literal('pare_feu_simple'),
      parametres: firewallParametersSchema,
      acknowledgeWarnings: z.boolean().default(false),
    })
    .strict(),
  z
    .object({
      code: z.literal('limitation_debit'),
      parametres: rateLimitParametersSchema,
      acknowledgeWarnings: z.boolean().default(false),
    })
    .strict(),
]);
export type PolicyRequest = z.infer<typeof policyRequestSchema>;

export const criteriaSchema = z
  .object({
    in_port: z.number().int().min(1).max(65535).optional(),
    eth_src: z
      .string()
      .regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/)
      .optional(),
    eth_dst: z
      .string()
      .regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/)
      .optional(),
    eth_type: z.number().int().min(0).max(65535).optional(),
    vlan_vid: z.number().int().min(0).max(4095).optional(),
    ip_proto: z.union([z.literal(1), z.literal(6), z.literal(17)]).optional(),
    ipv4_src: z.string().optional(),
    ipv4_dst: z.string().optional(),
    tcp_src: z.number().int().min(1).max(65535).optional(),
    tcp_dst: z.number().int().min(1).max(65535).optional(),
    udp_src: z.number().int().min(1).max(65535).optional(),
    udp_dst: z.number().int().min(1).max(65535).optional(),
  })
  .strict();

export const actionSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('output'),
      port: z.union([
        z.number().int().min(1).max(65535),
        z.enum(['NORMAL', 'CONTROLLER', 'FLOOD', 'IN_PORT']),
      ]),
    })
    .strict(),
  z.object({ type: z.literal('drop') }).strict(),
  z.object({ type: z.literal('meter'), meter_id: z.number().int().positive() }).strict(),
  z.object({ type: z.literal('set_queue'), queue_id: z.number().int().nonnegative() }).strict(),
  z.object({ type: z.literal('goto_table'), table_id: z.number().int().min(0).max(255) }).strict(),
]);

export const ruleSchema = z
  .object({
    switch_id: uuidSchema,
    nom: z.string().min(1).max(100),
    priorite: z.number().int().min(0).max(65535),
    table_id: z.number().int().min(0).max(255),
    criteres: criteriaSchema,
    actions: z.array(actionSchema).min(1).max(8),
  })
  .strict();

export const createRuleSchema = ruleSchema
  .extend({ acknowledgeWarnings: z.boolean().default(false) })
  .strict();
export const updateRuleSchema = ruleSchema
  .omit({ switch_id: true })
  .extend({ acknowledgeWarnings: z.boolean().default(false) })
  .strict();

export const createSwitchSchema = z
  .object({
    hote_id: uuidSchema,
    nom: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{1,14}$/, 'Nom de 2 à 15 caractères : minuscules, chiffres, - et _.'),
  })
  .strict();
export const createLinkSchema = z
  .object({
    type: z.literal('switch_switch').default('switch_switch'),
    a_id: uuidSchema,
    b_id: uuidSchema,
    debit_max_mbps: z.number().int().min(1).max(100000).optional(),
  })
  .strict()
  .refine((value) => value.a_id !== value.b_id, 'Un lien relie deux switchs distincts.');
export const updateMachineSchema = z
  .object({
    vcpu: z.number().int().min(1).max(8).optional(),
    memoire_mo: z.number().int().min(256).max(8192).optional(),
    disque_go: z.number().int().min(1).max(100).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Indiquez au moins une ressource à modifier.');
export const attachMachineSchema = z.object({ switch_id: uuidSchema }).strict();
export const positionsSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            type: z.enum(['switch', 'machine']),
            id: uuidSchema,
            x: z.number().min(-100000).max(100000),
            y: z.number().min(-100000).max(100000),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();
