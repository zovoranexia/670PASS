import { readFileSync } from 'node:fs';
import { sha256Hex } from '../common/crypto/aes-gcm.js';

/**
 * Deterministic hardware fingerprint: SHA-256 over the host `machine-id` and an operator-supplied
 * salt. In Docker the host file is mounted read-only (`/etc/machine-id:/etc/machine-id:ro`), so
 * the value survives container rebuilds but changes if the licence is copied to another server.
 */
export function computeFingerprint(machineId: string, salt: string): string {
  const id = machineId.trim().toLowerCase();
  if (!id) throw new Error('Empty machine id');
  return sha256Hex(`670pass-fp-v1|${id}|${salt}`);
}

export function readMachineId(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(
      `Cannot read the machine id at ${path}. Mount the host file read-only into the container ` +
        `(/etc/machine-id:/etc/machine-id:ro) or set MACHINE_ID_PATH. ${(error as Error).message}`,
      { cause: error },
    );
  }
}
