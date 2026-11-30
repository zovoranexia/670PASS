/** Argon2id parameters (>= OWASP minimum): 64 MiB, 3 passes, 1 lane. Algorithm defaults to Argon2id. */
export const ARGON2_PARAMS = {
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 1,
  outputLen: 32,
} as const;
