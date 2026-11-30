import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/env.js';
import {
  decryptString,
  deriveKeys,
  encryptString,
  hmacSha256Hex,
  type DerivedKeys,
} from './aes-gcm.js';
import { CryptoContext, type CryptoContextName } from './contexts.js';

export { CryptoContext, type CryptoContextName };

@Injectable()
export class CryptoService {
  private readonly keys: DerivedKeys;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.keys = deriveKeys(config.masterKey);
  }

  encrypt(plaintext: string, context: CryptoContextName): string {
    return encryptString(plaintext, this.keys.fieldKey, context);
  }

  decrypt(envelope: string, context: CryptoContextName): string {
    return decryptString(envelope, this.keys.fieldKey, context);
  }

  /** Deterministic keyed hash for equality lookups on encrypted columns. */
  blindIndex(value: string, context: CryptoContextName): string {
    return hmacSha256Hex(
      this.keys.indexKey,
      `${context}\u0000${value.normalize('NFKC').trim().toLowerCase()}`,
    );
  }
}
