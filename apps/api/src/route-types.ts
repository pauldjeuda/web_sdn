import type { Response } from 'express';

export type Problem = (
  res: Response,
  status: number,
  code: string,
  detail: string,
  extra?: Record<string, unknown>,
) => Response;

export type SelectRows = <T extends object>(
  sql: string,
  replacements?: Record<string, unknown>,
) => Promise<T[]>;
