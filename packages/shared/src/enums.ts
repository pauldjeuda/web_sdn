export const roles = ['observateur', 'operateur', 'administrateur'] as const;
export type Role = (typeof roles)[number];

export const operationStatuses = [
  'en_attente',
  'validation',
  'application',
  'verification',
  'appliquee',
  'refusee',
  'retour_arriere',
  'annulee',
  'echec',
] as const;
export type OperationStatus = (typeof operationStatuses)[number];

export const equipmentStatuses = ['actif', 'en_panne', 'deconnecte'] as const;
export const syncStatuses = ['a_appliquer', 'applique', 'ecart', 'erreur'] as const;

export const errorCodes = [
  'AUTH_INVALID_CREDENTIALS',
  'AUTH_ACCOUNT_LOCKED',
  'AUTH_ACCOUNT_DISABLED',
  'AUTH_PASSWORD_CHANGE_REQUIRED',
  'FORBIDDEN_ROLE',
  'VALIDATION_FAILED',
  'VERSION_CONFLICT',
  'IDEMPOTENCY_KEY_REUSED',
  'TARGET_BUSY',
  'NAME_ALREADY_USED',
  'LAST_ADMIN',
  'RULE_CONTRADICTION',
  'RULE_DUPLICATE',
  'RULE_PROTECTED_MANAGEMENT',
  'RULE_APPLIED',
  'WARNINGS_NOT_ACKNOWLEDGED',
  'DEPENDENT_OPERATIONS',
  'OPERATION_NOT_ROLLBACKABLE',
  'QUOTA_EXCEEDED',
  'HOST_OFFLINE',
  'ADAPTER_UNAVAILABLE',
  'ADAPTER_TIMEOUT',
  'ROLLBACK_FAILED',
  'CONSOLE_UNAVAILABLE_SIMULATED',
  'NOT_FOUND',
  'RATE_LIMITED',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof errorCodes)[number];
