import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';

export interface Ed25519KeyPair {
  publicKeyPem: string;
  privateKeyPem: string;
}

export function generateEd25519KeyPair(): Ed25519KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

export function ed25519Sign(privateKeyPem: string, message: Uint8Array): Buffer {
  return sign(null, message, createPrivateKey(privateKeyPem));
}

/** Never throws on malformed keys/signatures — returns false instead. */
export function ed25519Verify(
  publicKeyPem: string,
  message: Uint8Array,
  signature: Uint8Array,
): boolean {
  try {
    return verify(null, message, createPublicKey(publicKeyPem), signature);
  } catch {
    return false;
  }
}
