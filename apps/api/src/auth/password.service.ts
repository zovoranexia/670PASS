import { Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { ARGON2_PARAMS } from '../common/crypto/argon2-params.js';

@Injectable()
export class PasswordService {
  private dummyHash: Promise<string> | undefined;

  hash(password: string): Promise<string> {
    return hash(password, ARGON2_PARAMS);
  }

  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  /** Burns the same CPU as a real check so unknown usernames cannot be told apart by timing. */
  async verifyDummy(password: string): Promise<void> {
    this.dummyHash ??= this.hash('670pass-timing-equaliser');
    await this.verify(await this.dummyHash, password);
  }

  /** True when the stored hash is not Argon2id or uses weaker parameters than the current ones. */
  needsRehash(passwordHash: string): boolean {
    const match = /^\$argon2id\$v=\d+\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(passwordHash);
    if (!match) return true;
    return (
      Number(match[1]) < ARGON2_PARAMS.memoryCost ||
      Number(match[2]) < ARGON2_PARAMS.timeCost ||
      Number(match[3]) < ARGON2_PARAMS.parallelism
    );
  }
}
