import { z } from 'zod';
import { uuidSchema } from './common';

/** One-time pairing: operator generates a code in the Backoffice, the agent exchanges it for a token. */
export const agentPairRequestSchema = z.object({
  pairingCode: z
    .string()
    .regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/, { message: 'validation.invalidPairingCode' }),
  machineName: z.string().min(1).max(120),
  agentVersion: z.string().min(1).max(40),
  printerModel: z.string().max(120).optional(),
  capabilities: z
    .object({
      duplex: z.boolean().default(false),
      uvPanel: z.boolean().default(false),
      rfidEncoder: z.boolean().default(false),
      driver: z.string().max(60).default('WindowsSpooler'),
    })
    .default({ duplex: false, uvPanel: false, rfidEncoder: false, driver: 'WindowsSpooler' }),
});
export type AgentPairRequest = z.infer<typeof agentPairRequestSchema>;

export const agentPairResponseSchema = z.object({
  agentId: uuidSchema,
  agentToken: z.string().min(32),
});
export type AgentPairResponse = z.infer<typeof agentPairResponseSchema>;

export const printJobCreateSchema = z.object({
  cardIds: z.array(uuidSchema).min(1, { message: 'validation.required' }).max(500),
  agentId: uuidSchema,
  priority: z.number().int().min(0).max(10).default(5),
  duplex: z.boolean().default(true),
  applyUv: z.boolean().default(false),
  encodeRfid: z.boolean().default(false),
});
export type PrintJobCreateInput = z.infer<typeof printJobCreateSchema>;

/** `PRINT_JOB_DISPATCHED` (server -> agent). Asset URLs are short-lived signed HTTPS URLs. */
export const printJobDispatchedSchema = z.object({
  jobId: uuidSchema,
  cardId: uuidSchema,
  cardSerialNo: z.string(),
  frontUrl: z.url(),
  backUrl: z.url().nullable(),
  uvUrl: z.url().nullable().default(null),
  duplex: z.boolean(),
  encodeRfid: z.boolean(),
  /** SHA-256 hex of each asset for integrity checking before printing. */
  frontSha256: z.string().regex(/^[0-9a-f]{64}$/),
  backSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  expiresAt: z.iso.datetime({ offset: true }),
});
export type PrintJobDispatched = z.infer<typeof printJobDispatchedSchema>;

/** `PRINT_JOB_COMPLETED` (agent -> server). */
export const printJobCompletedSchema = z.object({
  jobId: uuidSchema,
  rfidUid: z
    .string()
    .regex(/^[0-9A-Fa-f]{8,20}$/)
    .optional(),
  cardsPrinted: z.number().int().min(1).default(1),
  finishedAt: z.iso.datetime({ offset: true }),
});
export type PrintJobCompleted = z.infer<typeof printJobCompletedSchema>;

/** `PRINT_JOB_FAILED` (agent -> server). */
export const printJobFailedSchema = z.object({
  jobId: uuidSchema,
  errorCode: z.string().max(60),
  errorMessage: z.string().max(1000),
  retryable: z.boolean().default(true),
  failedAt: z.iso.datetime({ offset: true }),
});
export type PrintJobFailed = z.infer<typeof printJobFailedSchema>;

export const agentHeartbeatSchema = z.object({
  agentId: uuidSchema,
  printerReady: z.boolean(),
  printerStatus: z.string().max(120).optional(),
  ribbonRemainingPercent: z.number().min(0).max(100).optional(),
  cardsRemaining: z.number().int().min(0).optional(),
});
export type AgentHeartbeat = z.infer<typeof agentHeartbeatSchema>;
