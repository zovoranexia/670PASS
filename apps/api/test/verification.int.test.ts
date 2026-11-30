import { createHmac } from 'node:crypto';
import {
  base64UrlDecode,
  base64UrlEncode,
  crlSigningInput,
  decodeOfflineQr,
  encodeOfflineQr,
  offlineQrSigningInput,
  signedRevocationListSchema,
} from '@670pass/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ed25519Sign,
  ed25519Verify,
  generateEd25519KeyPair,
} from '../src/common/crypto/ed25519.js';
import { RecordingJobDispatcher } from '../src/jobs/job-dispatcher.js';
import { JOB_DISPATCHER } from '../src/jobs/job-dispatcher.js';
import { HybridPublisher } from '../src/verification/hybrid-publisher.service.js';
import { API, bearer, http } from './helpers/fixtures.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';
import { cardAt, createWorld, type World } from './helpers/world.js';

describe.skipIf(!HAS_DB)('QR verification: LAN, offline Ed25519 and hybrid public modes', () => {
  let ctx: TestContext;
  let w: World;
  let jobs: RecordingJobDispatcher;

  beforeAll(async () => {
    ctx = await createTestApp({ UNLICENSED_PROFILE_CAP: '1000' });
    w = await createWorld(ctx);
    jobs = ctx.app.get<RecordingJobDispatcher>(JOB_DISPATCHER);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const setMode = (body: object) =>
    http(ctx).patch(`${API}/settings`).set(bearer(w.tokens.admin)).send(body);
  const scan = (code: string, token = w.tokens.verifier) =>
    http(ctx).post(`${API}/verify/scan`).set(bearer(token)).send({ code });
  const qr = async (cardId: string) =>
    (await http(ctx).get(`${API}/cards/${cardId}/qr`).set(bearer(w.tokens.approver))).body as {
      mode: string;
      content: string;
    };

  describe('LAN_ONLY (internal URL)', () => {
    it('embeds an internal verify URL and shows a valid card with restricted details only', async () => {
      await setMode({ verificationMode: 'LAN_ONLY' });
      const card = await cardAt(w, 'ISSUED');
      const { mode, content } = await qr(card.cardId);
      expect(mode).toBe('LAN_ONLY');
      expect(content).toBe(`https://670pass.test.local/verify/${card.verificationToken}`);

      for (const code of [
        content,
        card.verificationToken,
        `  ${card.verificationToken.toUpperCase()}  `,
      ]) {
        const res = await scan(code);
        expect(res.status).toBe(200);
        expect(res.body.outcome).toBe('VALID');
        expect(Object.keys(res.body.holder).sort()).toEqual([
          'department',
          'fullName',
          'photoPath',
        ]);
        expect(Object.keys(res.body.card).sort()).toEqual([
          'expiryDate',
          'issuedDate',
          'serial',
          'status',
        ]);
        expect(JSON.stringify(res.body)).not.toMatch(
          /nationalId|email|phone|employeeOrMemberNo|personId/i,
        );
      }
    });

    it('LAN QR cannot be generated until the base URL is set', async () => {
      const card = await cardAt(w, 'ISSUED');
      await ctx.prisma.systemSettings.update({
        where: { id: 1 },
        data: { verificationBaseUrl: null },
      });
      const res = await http(ctx)
        .get(`${API}/cards/${card.cardId}/qr`)
        .set(bearer(w.tokens.approver));
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('VERIFICATION_BASE_URL_REQUIRED');
      await ctx.prisma.systemSettings.update({
        where: { id: 1 },
        data: { verificationBaseUrl: 'https://670pass.test.local' },
      });
    });

    it('reports every non-valid outcome correctly', async () => {
      const revoked = await cardAt(w, 'ISSUED');
      await http(ctx)
        .post(`${API}/cards/${revoked.cardId}/revoke`)
        .set(bearer(w.tokens.approver))
        .send({ reason: 'Stolen badge' });
      expect((await scan(revoked.verificationToken)).body.outcome).toBe('REVOKED');

      const expired = await cardAt(w, 'ISSUED');
      await ctx.prisma
        .$executeRaw`UPDATE "IdCard" SET "expiryDate" = '2020-01-01', "issueDate" = '2019-01-01' WHERE id = ${expired.cardId}::uuid`;
      expect((await scan(expired.verificationToken)).body.outcome).toBe('EXPIRED'); // even before the nightly job ran

      const printed = await cardAt(w, 'PRINTED');
      expect((await scan(printed.verificationToken)).body.outcome).toBe('NOT_ISSUED');
      const draft = await cardAt(w, 'DRAFT');
      expect((await scan(draft.verificationToken)).body.outcome).toBe('NOT_ISSUED');

      const unknown = await scan('3f2b8c1e-5a47-4d9b-8e21-0c6f7a9d1b34');
      expect(unknown.body).toMatchObject({ outcome: 'NOT_FOUND', card: null, holder: null });
    });

    it('rejects text that is not a 670PASS code', async () => {
      for (const junk of [
        'hello',
        'https://evil.example/verify/not-a-token',
        '670P1.broken',
        '   ',
      ]) {
        const res = await scan(junk);
        expect([400, 422]).toContain(res.status);
      }
      const res = await scan('hello');
      expect(res.body.code).toBe('UNSUPPORTED_CODE');
    });

    it('only security verifiers scan; the scanner cannot read the card register', async () => {
      const card = await cardAt(w, 'ISSUED');
      expect((await scan(card.verificationToken, w.tokens.hr)).status).toBe(403);
      expect(
        (await http(ctx).post(`${API}/verify/scan`).send({ code: card.verificationToken })).status,
      ).toBe(401);
      expect((await http(ctx).get(`${API}/cards`).set(bearer(w.tokens.verifier))).status).toBe(403);
      expect((await http(ctx).get(`${API}/persons`).set(bearer(w.tokens.verifier))).status).toBe(
        403,
      );
    });

    it('serves the holder photo by token to verifiers, uncached', async () => {
      const card = await cardAt(w, 'ISSUED');
      const res = await http(ctx)
        .get(`${API}/verify/photo/${card.verificationToken}`)
        .set(bearer(w.tokens.verifier));
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('image/jpeg');
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(
        (
          await http(ctx)
            .get(`${API}/verify/photo/${card.verificationToken}`)
            .set(bearer(w.tokens.hr))
        ).status,
      ).toBe(403);
      expect(
        (await http(ctx).get(`${API}/verify/photo/not-a-token`).set(bearer(w.tokens.verifier)))
          .status,
      ).toBe(400);
    });
  });

  describe('OFFLINE_ED25519 (signed QR, no network needed)', () => {
    beforeAll(async () => {
      await setMode({ verificationMode: 'OFFLINE_ED25519' });
    });

    it('encodes a compact signed payload without any employee number', async () => {
      const card = await cardAt(w, 'ISSUED');
      const { mode, content } = await qr(card.cardId);
      expect(mode).toBe('OFFLINE_ED25519');
      expect(content.startsWith('670P1.')).toBe(true);
      const person = await ctx.prisma.person.findUniqueOrThrow({ where: { id: card.personId } });
      expect(content).not.toContain(person.employeeOrMemberNo);
      const decoded = decodeOfflineQr(content);
      expect(decoded.payload).toMatchObject({
        v: 1,
        serial: card.serial,
        name: person.fullName,
        dept: 'Finance',
        keyId: 'k1',
      });
      expect(content.length).toBeLessThan(400); // still a comfortable QR size
    });

    it('a scanner can verify it fully OFFLINE using only the published public key', async () => {
      const card = await cardAt(w, 'ISSUED');
      const { content } = await qr(card.cardId);

      // what the PWA does with no server: public keys fetched earlier (unauthenticated endpoint)
      const keys = await http(ctx).get(`${API}/verify/keys`); // no Authorization header
      expect(keys.status).toBe(200);
      const key = keys.body.keys.find((k: { keyId: string }) => k.keyId === 'k1');
      const decoded = decodeOfflineQr(content);
      expect(ed25519Verify(key.publicKeyPem, decoded.signingInput, decoded.signature)).toBe(true);
      expect(JSON.stringify(keys.body)).not.toMatch(/PRIVATE|privateKey/i); // never leak the private half
    });

    it('online verification returns the live status of an offline QR', async () => {
      const card = await cardAt(w, 'ISSUED');
      const { content } = await qr(card.cardId);
      const ok = await scan(content);
      expect(ok.body).toMatchObject({
        outcome: 'VALID',
        format: 'OFFLINE_SIGNED',
        card: { serial: card.serial },
      });

      await http(ctx)
        .post(`${API}/cards/${card.cardId}/revoke`)
        .set(bearer(w.tokens.approver))
        .send({ reason: 'Revoked later' });
      expect((await scan(content)).body.outcome).toBe('REVOKED'); // a genuine signature does not outlive revocation
    });

    it('detects forgeries: edited payload, foreign key, unknown key id, wrong signature length', async () => {
      const card = await cardAt(w, 'ISSUED');
      const { content } = await qr(card.cardId);
      const decoded = decodeOfflineQr(content);

      const edited = encodeOfflineQr(
        { ...decoded.payload, expiry: '2099-12-31' },
        decoded.signature,
      );
      expect((await scan(edited)).body.outcome).toBe('SIGNATURE_INVALID');

      const attacker = generateEd25519KeyPair();
      const forged = encodeOfflineQr(
        decoded.payload,
        ed25519Sign(attacker.privateKeyPem, offlineQrSigningInput(decoded.payload)),
      );
      expect((await scan(forged)).body.outcome).toBe('SIGNATURE_INVALID');

      const wrongKeyId = { ...decoded.payload, keyId: 'k99' };
      expect((await scan(encodeOfflineQr(wrongKeyId, decoded.signature))).body.outcome).toBe(
        'SIGNATURE_INVALID',
      );

      const truncated = `${content.split('.').slice(0, 2).join('.')}.${base64UrlEncode(new Uint8Array(10))}`;
      expect((await scan(truncated)).status).toBe(422);
    });

    it('a validly SIGNED serial that this server never issued is NOT_FOUND, not VALID', async () => {
      const card = await cardAt(w, 'ISSUED');
      const decoded = decodeOfflineQr((await qr(card.cardId)).content);
      const phantom = { ...decoded.payload, serial: '670-2099-999999' };
      const key = await ctx.prisma.signingKey.findFirstOrThrow({ where: { id: 'k1' } });
      const { decryptString, deriveKeys } = await import('../src/common/crypto/aes-gcm.js');
      const { CryptoContext } = await import('../src/common/crypto/contexts.js');
      const privatePem = decryptString(
        key.privateKeyEncrypted,
        deriveKeys(ctx.config.masterKey).fieldKey,
        CryptoContext.signingKeyPrivate,
      );
      const signed = encodeOfflineQr(
        phantom,
        ed25519Sign(privatePem, offlineQrSigningInput(phantom)),
      );
      expect((await scan(signed)).body.outcome).toBe('NOT_FOUND');
    });

    it('publishes a signed revocation list (CRL) that offline scanners can trust', async () => {
      const revoked = await cardAt(w, 'ISSUED');
      await http(ctx)
        .post(`${API}/cards/${revoked.cardId}/revoke`)
        .set(bearer(w.tokens.approver))
        .send({ reason: 'For the CRL' });
      const draftOnly = await cardAt(w, 'DRAFT');
      await ctx.prisma.person.update({
        where: { id: draftOnly.personId },
        data: { status: 'RESIGNED' },
      });

      const res = await http(ctx).get(`${API}/verify/crl`).set(bearer(w.tokens.verifier));
      expect(res.status).toBe(200);
      const parsed = signedRevocationListSchema.parse({
        crl: res.body.crl,
        signature: res.body.signature,
      });
      expect(parsed.crl.revokedSerials).toContain(revoked.serial);
      expect(parsed.crl.revokedSerials).not.toContain(draftOnly.serial); // never-printed cards need no listing
      expect(parsed.crl.revokedSerials).toEqual([...parsed.crl.revokedSerials].sort());

      const key = (await http(ctx).get(`${API}/verify/keys`)).body.keys.find(
        (k: { keyId: string }) => k.keyId === parsed.crl.keyId,
      );
      expect(
        ed25519Verify(
          key.publicKeyPem,
          crlSigningInput(parsed.crl),
          base64UrlDecode(parsed.signature),
        ),
      ).toBe(true);
      // tampering with the list invalidates the signature
      const tampered = { ...parsed.crl, revokedSerials: parsed.crl.revokedSerials.slice(1) };
      expect(
        ed25519Verify(
          key.publicKeyPem,
          crlSigningInput(tampered),
          base64UrlDecode(parsed.signature),
        ),
      ).toBe(false);

      expect((await http(ctx).get(`${API}/verify/crl`).set(bearer(w.tokens.hr))).status).toBe(403);
    });

    it('keeps old cards valid after the signing key is rotated', async () => {
      const card = await cardAt(w, 'ISSUED');
      const oldQr = (await qr(card.cardId)).content;
      const { SigningKeysService } = await import('../src/verification/signing-keys.service.js');
      const rotated = await ctx.app.get(SigningKeysService).rotate();
      expect(rotated).toMatchObject({ keyId: 'k2', active: true });
      expect((await scan(oldQr)).body.outcome).toBe('VALID'); // signed by retired k1
      const newQr = (await qr(card.cardId)).content;
      expect(decodeOfflineQr(newQr).payload.keyId).toBe('k2');
      expect((await scan(newQr)).body.outcome).toBe('VALID');
      const keys = (await http(ctx).get(`${API}/verify/keys`)).body.keys;
      expect(keys.map((k: { keyId: string; active: boolean }) => [k.keyId, k.active])).toEqual([
        ['k1', false],
        ['k2', true],
      ]);
    });
  });

  describe('HYBRID_PUBLIC (one-way push to a public verifier)', () => {
    const API_KEY = 'hybrid-test-key-0123456789abcdef';
    let publisher: HybridPublisher;

    beforeAll(() => {
      publisher = ctx.app.get(HybridPublisher);
    });

    it('requires an HTTPS endpoint and an API key before it can be enabled', async () => {
      const noEndpoint = await setMode({ verificationMode: 'HYBRID_PUBLIC' });
      expect(noEndpoint.status).toBe(400);
      expect(JSON.stringify(noEndpoint.body.details)).toContain(
        'Enter the public verifier address',
      );
      expect(
        (
          await setMode({
            verificationMode: 'HYBRID_PUBLIC',
            hybridPublicEndpoint: 'http://verify.example.org',
          })
        ).status,
      ).toBe(400);
      const noKey = await setMode({
        verificationMode: 'HYBRID_PUBLIC',
        hybridPublicEndpoint: 'https://verify.example.org',
      });
      expect(noKey.status).toBe(422);
      expect(noKey.body.code).toBe('HYBRID_KEY_REQUIRED');
    });

    it('enabling resyncs every card in circulation and never exposes or logs the API key', async () => {
      await cardAt(w, 'ISSUED');
      jobs.clear();
      const res = await setMode({
        verificationMode: 'HYBRID_PUBLIC',
        hybridPublicEndpoint: 'https://verify.example.org',
        hybridApiKey: API_KEY,
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        verificationMode: 'HYBRID_PUBLIC',
        hybridApiKeyConfigured: true,
      });
      expect(JSON.stringify(res.body)).not.toContain(API_KEY);
      expect(jobs.take('hybrid-push').length).toBeGreaterThan(0);

      const row = await ctx.prisma.systemSettings.findUniqueOrThrow({ where: { id: 1 } });
      expect(row.hybridApiKeyEncrypted).toMatch(/^v1\./);
      expect(row.hybridApiKeyEncrypted).not.toContain(API_KEY);
      const audits = JSON.stringify(
        await ctx.prisma.auditLog.findMany({ where: { action: 'SETTINGS_UPDATED' } }),
        (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v),
      );
      expect(audits).not.toContain(API_KEY);
    });

    it('queues a push when a card is issued or revoked — and only then', async () => {
      const card = await cardAt(w, 'PRINTED');
      jobs.clear();
      await http(ctx).post(`${API}/cards/${card.cardId}/issue`).set(bearer(w.tokens.operator));
      expect(jobs.take('hybrid-push').map((j) => (j.data as { cardId: string }).cardId)).toContain(
        card.cardId,
      );
      jobs.clear();
      await http(ctx)
        .post(`${API}/cards/${card.cardId}/revoke`)
        .set(bearer(w.tokens.approver))
        .send({ reason: 'Hybrid revoke' });
      expect(jobs.take('hybrid-push')).toHaveLength(1);
      jobs.clear();
      await cardAt(w, 'APPROVED'); // not yet in circulation → nothing to publish
      expect(jobs.take('hybrid-push')).toHaveLength(0);
    });

    it('a person leaving pushes the revocation of their cards', async () => {
      const card = await cardAt(w, 'ISSUED');
      jobs.clear();
      await http(ctx)
        .post(`${API}/persons/${card.personId}/status`)
        .set(bearer(w.tokens.hr))
        .send({ status: 'RESIGNED' });
      expect(jobs.take('hybrid-push').map((j) => (j.data as { cardId: string }).cardId)).toEqual([
        card.cardId,
      ]);
    });

    it('pushes ONLY whitelisted fields, signed with HMAC, and encodes status correctly', async () => {
      const calls: Array<{
        url: string;
        headers: Record<string, string>;
        body: string;
        method: string;
      }> = [];
      publisher.fetchImpl = async (url, init) => {
        calls.push({
          url,
          headers: init.headers as Record<string, string>,
          body: String(init.body),
          method: String(init.method),
        });
        return { status: 200 };
      };
      const card = await cardAt(w, 'ISSUED');
      expect(await publisher.push(card.cardId)).toEqual({ ok: true });

      const call = calls[0]!;
      expect(call).toMatchObject({ url: 'https://verify.example.org/api/v1/cards', method: 'PUT' });
      const payload = JSON.parse(call.body);
      expect(Object.keys(payload).sort()).toEqual([
        'cardSerialNo',
        'department',
        'expiryDate',
        'fullName',
        'status',
        'token',
      ]);
      expect(payload).toMatchObject({
        status: 'VALID',
        token: card.verificationToken,
        cardSerialNo: card.serial,
        department: 'Finance',
      });
      expect(call.body).not.toMatch(/nationalId|email|phone|employeeOrMemberNo|photo/i);

      expect(call.headers['x-670pass-key']).toBe(API_KEY);
      const expected = createHmac('sha256', API_KEY)
        .update(`${call.headers['x-670pass-timestamp']}.${call.body}`)
        .digest('hex');
      expect(call.headers['x-670pass-signature']).toBe(expected);
      expect(
        Math.abs(Date.now() / 1000 - Number(call.headers['x-670pass-timestamp'])),
      ).toBeLessThan(10);

      await http(ctx)
        .post(`${API}/cards/${card.cardId}/revoke`)
        .set(bearer(w.tokens.approver))
        .send({ reason: 'Push revoked' });
      await publisher.push(card.cardId);
      expect(JSON.parse(calls[1]!.body).status).toBe('REVOKED');

      const draft = await cardAt(w, 'DRAFT');
      expect(await publisher.push(draft.cardId)).toMatchObject({
        ok: true,
        skipped: true,
        reason: 'NOT_PUBLISHABLE',
      });
      expect(calls).toHaveLength(2);
    });

    it('classifies delivery failures: retry on 5xx / 429 / network, give up on 4xx', async () => {
      const card = await cardAt(w, 'ISSUED');
      const answer = (status: number) => {
        publisher.fetchImpl = async () => ({ status });
        return publisher.push(card.cardId);
      };
      expect(await answer(500)).toEqual({ ok: false, retry: true, reason: 'HTTP_500' });
      expect(await answer(503)).toMatchObject({ retry: true });
      expect(await answer(429)).toMatchObject({ retry: true });
      expect(await answer(408)).toMatchObject({ retry: true });
      expect(await answer(401)).toEqual({ ok: false, retry: false, reason: 'HTTP_401' });
      expect(await answer(422)).toMatchObject({ retry: false });
      publisher.fetchImpl = async () => {
        throw new Error('ECONNREFUSED');
      };
      expect(await publisher.push(card.cardId)).toEqual({
        ok: false,
        retry: true,
        reason: 'NETWORK',
      });
    });

    it('reports a lapsed ISSUED card as EXPIRED and does nothing once hybrid mode is switched off', async () => {
      const calls: string[] = [];
      publisher.fetchImpl = async (_u, init) => {
        calls.push(String(init.body));
        return { status: 200 };
      };
      const card = await cardAt(w, 'ISSUED');
      await ctx.prisma
        .$executeRaw`UPDATE "IdCard" SET "expiryDate" = '2020-01-01', "issueDate" = '2019-01-01' WHERE id = ${card.cardId}::uuid`;
      await publisher.push(card.cardId);
      expect(JSON.parse(calls[0]!).status).toBe('EXPIRED');

      await setMode({ verificationMode: 'LAN_ONLY' });
      jobs.clear();
      expect(await publisher.push(card.cardId)).toMatchObject({
        skipped: true,
        reason: 'HYBRID_DISABLED',
      });
      await http(ctx)
        .post(`${API}/cards/${(await cardAt(w, 'PRINTED')).cardId}/issue`)
        .set(bearer(w.tokens.operator));
      expect(jobs.take('hybrid-push')).toHaveLength(0);
    });
  });

  describe('digital ID', () => {
    it('serves a branded, mobile-ready pass with a live QR for cards in circulation only', async () => {
      await setMode({ verificationMode: 'LAN_ONLY' });
      const card = await cardAt(w, 'ISSUED');
      const res = await http(ctx).get(`${API}/cards/${card.cardId}/eid`).set(bearer(w.tokens.hr));
      expect(res.status).toBe(200);
      expect(res.body.qr.content).toContain(card.verificationToken);
      expect(res.body).toMatchObject({
        organisation: { primaryColor: '#0B4F5C' },
        card: { serial: card.serial, status: 'ISSUED' },
        holder: { department: 'Finance' },
      });
      expect(JSON.stringify(res.body)).not.toMatch(/nationalId|passwordHash/i);
      expect(res.body.daysUntilExpiry).toBeGreaterThan(300);

      const draft = await cardAt(w, 'DRAFT');
      expect(
        (await http(ctx).get(`${API}/cards/${draft.cardId}/eid`).set(bearer(w.tokens.hr))).status,
      ).toBe(409);
      expect(
        (await http(ctx).get(`${API}/cards/${card.cardId}/eid`).set(bearer(w.tokens.verifier)))
          .status,
      ).toBe(403);
    });
  });
});
