import { Injectable } from '@nestjs/common';
import { CryptoContext, CryptoService } from '../common/crypto/crypto.service.js';
import { ed25519Sign, ed25519Verify, generateEd25519KeyPair } from '../common/crypto/ed25519.js';
import { AppException } from '../common/errors/app-exception.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface PublicSigningKey {
  keyId: string;
  publicKeyPem: string;
  active: boolean;
  retiredAt: string | null;
}

/**
 * Ed25519 keys that sign offline QR payloads and revocation lists. Private keys live in the
 * database only as AES-GCM envelopes; the plaintext is held in memory for the process lifetime.
 */
@Injectable()
export class SigningKeysService {
  private activeCache: { keyId: string; privateKeyPem: string; publicKeyPem: string } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  async getActive() {
    if (this.activeCache) return this.activeCache;
    const key = await this.prisma.signingKey.findFirst({ where: { isActive: true } });
    if (!key) throw AppException.unprocessable('SIGNING_KEY_MISSING', 'errors.signingKeyMissing');
    this.activeCache = {
      keyId: key.id,
      publicKeyPem: key.publicKeyPem,
      privateKeyPem: this.crypto.decrypt(key.privateKeyEncrypted, CryptoContext.signingKeyPrivate),
    };
    return this.activeCache;
  }

  async sign(message: Uint8Array): Promise<{ keyId: string; signature: Buffer }> {
    const key = await this.getActive();
    return { keyId: key.keyId, signature: ed25519Sign(key.privateKeyPem, message) };
  }

  /** Verifies against the key named in the QR (which may be a retired key — old cards stay valid). */
  async verify(keyId: string, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
    const key = await this.prisma.signingKey.findUnique({ where: { id: keyId } });
    return key ? ed25519Verify(key.publicKeyPem, message, signature) : false;
  }

  /** Public half of every key, for the offline scanner to embed / cache. */
  async listPublic(): Promise<PublicSigningKey[]> {
    const keys = await this.prisma.signingKey.findMany({ orderBy: { createdAt: 'asc' } });
    return keys.map((k) => ({
      keyId: k.id,
      publicKeyPem: k.publicKeyPem,
      active: k.isActive,
      retiredAt: k.retiredAt?.toISOString() ?? null,
    }));
  }

  /** Creates a new active key and retires the previous one (old QR codes keep verifying). */
  async rotate(): Promise<PublicSigningKey> {
    const pair = generateEd25519KeyPair();
    const count = await this.prisma.signingKey.count();
    const id = `k${count + 1}`;
    await this.prisma.$transaction([
      this.prisma.signingKey.updateMany({
        where: { isActive: true },
        data: { isActive: false, retiredAt: new Date() },
      }),
      this.prisma.signingKey.create({
        data: {
          id,
          publicKeyPem: pair.publicKeyPem,
          privateKeyEncrypted: this.crypto.encrypt(
            pair.privateKeyPem,
            CryptoContext.signingKeyPrivate,
          ),
          isActive: true,
        },
      }),
    ]);
    this.activeCache = null;
    return { keyId: id, publicKeyPem: pair.publicKeyPem, active: true, retiredAt: null };
  }
}
