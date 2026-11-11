import { z } from 'zod';
import { roles } from './enums.js';

export const uuidSchema = z.string().uuid();
export const roleSchema = z.enum(roles);
export const loginSchema = z.object({
  email: z.email().max(190),
  password: z.string().min(1).max(256),
}).strict();
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(12).max(256),
}).strict();
export const createUserSchema = z.object({
  nom: z.string().trim().min(2).max(100),
  email: z.email().max(190),
  role: roleSchema,
}).strict();
export const updateUserSchema = z.object({
  role: roleSchema.optional(),
  etat: z.enum(['actif', 'desactive']).optional(),
}).strict().refine((value) => value.role !== undefined || value.etat !== undefined, 'Indiquez un rôle ou un état à modifier.');
export const createMachineSchema = z.object({
  hote_id: uuidSchema,
  switch_id: uuidSchema,
  nom: z.string().regex(/^[a-z][a-z0-9_-]{1,30}$/),
  vcpu: z.number().int().min(1).max(8),
  memoire_mo: z.number().int().min(256).max(8192),
  disque_go: z.number().int().min(1).max(100),
  image: z.string().regex(/^[a-z0-9_-]{1,100}$/),
}).strict();

export const isolationParametersSchema = z.object({
  machines: z.array(uuidSchema).min(1).max(20).refine((ids) => new Set(ids).size === ids.length, 'Une machine ne peut apparaître qu’une fois.'),
  mode: z.enum(['totale', 'groupe']).default('totale'),
}).strict();
export const policyRequestSchema = z.object({
  code: z.literal('isolation'),
  parametres: isolationParametersSchema,
  acknowledgeWarnings: z.boolean().default(false),
}).strict();

export const criteriaSchema = z.object({
  in_port: z.number().int().min(1).max(65535).optional(),
  eth_src: z.string().regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/).optional(),
  eth_dst: z.string().regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/).optional(),
  eth_type: z.number().int().min(0).max(65535).optional(),
  vlan_vid: z.number().int().min(0).max(4095).optional(),
  ip_proto: z.union([z.literal(1), z.literal(6), z.literal(17)]).optional(),
  ipv4_src: z.string().optional(),
  ipv4_dst: z.string().optional(),
  tcp_src: z.number().int().min(1).max(65535).optional(),
  tcp_dst: z.number().int().min(1).max(65535).optional(),
  udp_src: z.number().int().min(1).max(65535).optional(),
  udp_dst: z.number().int().min(1).max(65535).optional(),
}).strict();

export const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('output'), port: z.union([z.number().int().min(1).max(65535), z.enum(['NORMAL', 'CONTROLLER', 'FLOOD', 'IN_PORT'])]) }).strict(),
  z.object({ type: z.literal('drop') }).strict(),
  z.object({ type: z.literal('meter'), meter_id: z.number().int().positive() }).strict(),
  z.object({ type: z.literal('set_queue'), queue_id: z.number().int().nonnegative() }).strict(),
  z.object({ type: z.literal('goto_table'), table_id: z.number().int().min(0).max(255) }).strict(),
]);

export const ruleSchema = z.object({
  switch_id: uuidSchema,
  nom: z.string().min(1).max(100),
  priorite: z.number().int().min(0).max(65535),
  table_id: z.number().int().min(0).max(255),
  criteres: criteriaSchema,
  actions: z.array(actionSchema).min(1).max(8),
}).strict();
