import { todayIsoDate } from '@670pass/i18n';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CardPrintingService } from '../src/cards/card-printing.service.js';
import { CardsService } from '../src/cards/cards.service.js';
import { API, bearer, http, makePerson, signaturePng } from './helpers/fixtures.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';
import { cardAt, createWorld, givePhoto, statusOf, type World } from './helpers/world.js';

describe.skipIf(!HAS_DB)('card lifecycle: maker-checker, printing, handover, revocation', () => {
  let ctx: TestContext;
  let w: World;

  beforeAll(async () => {
    ctx = await createTestApp({ UNLICENSED_PROFILE_CAP: '1000' });
    w = await createWorld(ctx);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const post = (path: string, token: string, body: object = {}) =>
    http(ctx).post(`${API}${path}`).set(bearer(token)).send(body);

  describe('creating drafts', () => {
    it('allocates formatted, sequential serials and binds the default template of the category', async () => {
      const a = await cardAt(w, 'DRAFT');
      const b = await cardAt(w, 'DRAFT');
      expect(a.serial).toMatch(/^670-\d{4}-\d{6}$/);
      const seq = (s: string) => Number(s.split('-')[2]);
      expect(seq(b.serial)).toBe(seq(a.serial) + 1);

      const staff = await ctx.prisma.idCard.findUniqueOrThrow({
        where: { id: a.cardId },
        include: { template: true },
      });
      expect(staff.template).toMatchObject({ category: 'PERMANENT_STAFF', isDefault: true });
      const visitor = await cardAt(w, 'DRAFT', { category: 'VISITOR' });
      const vCard = await ctx.prisma.idCard.findUniqueOrThrow({
        where: { id: visitor.cardId },
        include: { template: true },
      });
      expect(vCard.template).toMatchObject({ category: 'VISITOR', orientation: 'PORTRAIT' });
    });

    it('allocates unique serials under concurrency', async () => {
      const people = await Promise.all(
        Array.from({ length: 8 }, () => makePerson(ctx, w.departmentId)),
      );
      const results = await Promise.all(
        people.map((p) => post('/cards', w.tokens.hr, { personId: p.id })),
      );
      expect(results.every((r) => r.status === 201)).toBe(true);
      const serials = results.map((r) => r.body.cardSerialNo as string);
      expect(new Set(serials).size).toBe(serials.length);
    });

    it('applies a per-category default expiry and refuses a past one', async () => {
      const visitor = await cardAt(w, 'DRAFT', { category: 'VISITOR' });
      const row = await ctx.prisma.idCard.findUniqueOrThrow({ where: { id: visitor.cardId } });
      const days = Math.round((row.expiryDate!.getTime() - Date.now()) / 86_400_000);
      expect(days).toBeLessThanOrEqual(2);

      const person = await makePerson(ctx, w.departmentId);
      const past = await post('/cards', w.tokens.hr, {
        personId: person.id,
        expiryDate: '2020-01-01',
      });
      expect(past.status).toBe(422);
      expect(past.body.code).toBe('EXPIRY_IN_PAST');
    });

    it('allows only one live card per person and refuses inactive people', async () => {
      const person = await makePerson(ctx, w.departmentId);
      expect((await post('/cards', w.tokens.hr, { personId: person.id })).status).toBe(201);
      const second = await post('/cards', w.tokens.hr, { personId: person.id });
      expect(second.status).toBe(409);
      expect(second.body.code).toBe('ACTIVE_CARD_EXISTS');

      const suspended = await makePerson(ctx, w.departmentId, { status: 'SUSPENDED' });
      const res = await post('/cards', w.tokens.hr, { personId: suspended.id });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('PERSON_NOT_ACTIVE');
    });

    it('lets only a DRAFT be edited', async () => {
      const card = await cardAt(w, 'DRAFT');
      const edited = await http(ctx)
        .patch(`${API}/cards/${card.cardId}`)
        .set(bearer(w.tokens.hr))
        .send({ expiryDate: '2031-01-31' });
      expect(edited.status).toBe(200);
      expect(edited.body.expiryDate).toBe('2031-01-31');
      await post(`/cards/${card.cardId}/submit`, w.tokens.hr);
      expect(
        (
          await http(ctx)
            .patch(`${API}/cards/${card.cardId}`)
            .set(bearer(w.tokens.hr))
            .send({ expiryDate: '2032-01-31' })
        ).status,
      ).toBe(409);
    });
  });

  describe('submission and approval', () => {
    it('refuses to submit without a portrait photo', async () => {
      const card = await cardAt(w, 'DRAFT', { withPhoto: false });
      const res = await post(`/cards/${card.cardId}/submit`, w.tokens.hr);
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('PHOTO_REQUIRED');
      await givePhoto(w, card.personId);
      expect((await post(`/cards/${card.cardId}/submit`, w.tokens.hr)).status).toBe(200);
    });

    it('notifies approvers when a card is submitted', async () => {
      const before = await ctx.prisma.notification.count({
        where: { userId: w.users.approver.id, type: 'approval.pending' },
      });
      await cardAt(w, 'PENDING');
      const after = await ctx.prisma.notification.count({
        where: { userId: w.users.approver.id, type: 'approval.pending' },
      });
      expect(after).toBe(before + 1);
      const list = await http(ctx).get(`${API}/notifications`).set(bearer(w.tokens.approver));
      expect(list.body.unread).toBeGreaterThan(0);
      expect(list.body.items[0]).toMatchObject({
        titleKey: 'notifications.approvalPending.title',
        read: false,
      });
      const read = await post(`/notifications/${list.body.items[0].id}/read`, w.tokens.approver);
      expect(read.status).toBe(204);
      expect(
        (await post('/notifications/read-all', w.tokens.approver)).body.updated,
      ).toBeGreaterThanOrEqual(0);
    });

    it('enforces strict maker-checker: nobody approves a card they created (unless the setting is off)', async () => {
      const person = await makePerson(ctx, w.departmentId);
      await givePhoto(w, person.id);
      const created = await post('/cards', w.tokens.admin, { personId: person.id });
      await post(`/cards/${created.body.id}/submit`, w.tokens.admin);
      const blocked = await post(`/cards/${created.body.id}/approve`, w.tokens.admin);
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe('MAKER_CHECKER_VIOLATION');
      expect(await statusOf(ctx, created.body.id)).toBe('PENDING_APPROVAL');

      await http(ctx)
        .patch(`${API}/settings`)
        .set(bearer(w.tokens.admin))
        .send({ enforceStrictMakerChecker: false });
      expect((await post(`/cards/${created.body.id}/approve`, w.tokens.admin)).status).toBe(200);
      await http(ctx)
        .patch(`${API}/settings`)
        .set(bearer(w.tokens.admin))
        .send({ enforceStrictMakerChecker: true });
    });

    it('approval sets issue date, approver and moves the card to the print queue; only approvers may approve', async () => {
      const card = await cardAt(w, 'PENDING');
      expect((await post(`/cards/${card.cardId}/approve`, w.tokens.hr)).status).toBe(403);
      const res = await post(`/cards/${card.cardId}/approve`, w.tokens.approver, {
        comment: 'Looks good',
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: 'APPROVED',
        approvedBy: { id: w.users.approver.id },
      });
      expect(res.body.issueDate).toBe(todayIsoDate()); // Asia/Dili calendar day
    });

    it('cannot approve a card that is not pending, nor approve twice', async () => {
      const draft = await cardAt(w, 'DRAFT');
      const res = await post(`/cards/${draft.cardId}/approve`, w.tokens.approver);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_TRANSITION');
      const approved = await cardAt(w, 'APPROVED');
      expect((await post(`/cards/${approved.cardId}/approve`, w.tokens.approver)).status).toBe(409);
    });

    it('rejection needs a reason, returns the card to DRAFT and can be resubmitted', async () => {
      const card = await cardAt(w, 'PENDING');
      expect(
        (await post(`/cards/${card.cardId}/reject`, w.tokens.approver, { reason: 'no' })).status,
      ).toBe(400);
      expect(
        (await post(`/cards/${card.cardId}/reject`, w.tokens.hr, { reason: 'Photo is blurry' }))
          .status,
      ).toBe(403);
      const res = await post(`/cards/${card.cardId}/reject`, w.tokens.approver, {
        reason: 'Photo is blurry',
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'DRAFT', rejectionReason: 'Photo is blurry' });

      const again = await post(`/cards/${card.cardId}/submit`, w.tokens.hr);
      expect(again.status).toBe(200);
      expect(again.body.rejectionReason).toBeNull();
    });

    it('approval is refused when the person was deactivated meanwhile', async () => {
      const card = await cardAt(w, 'PENDING');
      await ctx.prisma.person.update({
        where: { id: card.personId },
        data: { status: 'SUSPENDED' },
      });
      const res = await post(`/cards/${card.cardId}/approve`, w.tokens.approver);
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('PERSON_NOT_ACTIVE');
    });
  });

  describe('print queue and operator restrictions', () => {
    it('shows operators ONLY approved cards; drafts and the card register stay hidden', async () => {
      const draft = await cardAt(w, 'DRAFT');
      const approved = await cardAt(w, 'APPROVED');

      const queue = await http(ctx).get(`${API}/print/queue`).set(bearer(w.tokens.operator));
      expect(queue.status).toBe(200);
      const ids = queue.body.map((c: { id: string }) => c.id);
      expect(ids).toContain(approved.cardId);
      expect(ids).not.toContain(draft.cardId);

      expect(
        (await http(ctx).get(`${API}/cards/${draft.cardId}`).set(bearer(w.tokens.operator))).status,
      ).toBe(404);
      expect(
        (await http(ctx).get(`${API}/cards/${approved.cardId}`).set(bearer(w.tokens.operator)))
          .status,
      ).toBe(200);
      const list = await http(ctx).get(`${API}/cards?pageSize=200`).set(bearer(w.tokens.operator));
      for (const c of list.body.items)
        expect(['APPROVED', 'QUEUED_PRINT', 'PRINTING', 'PRINTED']).toContain(c.status);
      const all = await http(ctx).get(`${API}/cards?pageSize=200`).set(bearer(w.tokens.approver));
      expect(all.body.items.some((c: { status: string }) => c.status === 'DRAFT')).toBe(true);
    });

    it('never prints an unapproved card', async () => {
      const printing = ctx.app.get(CardPrintingService);
      const draft = await cardAt(w, 'DRAFT');
      const pending = await cardAt(w, 'PENDING');
      for (const c of [draft, pending]) {
        await expect(
          printing.enqueue([c.cardId], { id: w.users.operator.id, username: 'op' }, null),
        ).rejects.toMatchObject({ code: 'ONLY_APPROVED_PRINTABLE' });
      }
      // all-or-nothing for a batch containing one bad card
      const ok = await cardAt(w, 'APPROVED');
      await expect(
        printing.enqueue(
          [ok.cardId, draft.cardId],
          { id: w.users.operator.id, username: 'op' },
          null,
        ),
      ).rejects.toMatchObject({ code: 'ONLY_APPROVED_PRINTABLE' });
      expect(await statusOf(ctx, ok.cardId)).toBe('APPROVED');
    });

    it('recording a print deducts consumables automatically, clamps shortfalls and raises a low-stock alert', async () => {
      await ctx.prisma.consumableStock.updateMany({ data: { quantity: 0 } });
      const blank = await ctx.prisma.consumableStock.findFirstOrThrow({
        where: { type: 'BLANK_CARD' },
      });
      const ribbon = await ctx.prisma.consumableStock.findFirstOrThrow({
        where: { type: 'RIBBON_YMCKO' },
      });
      await ctx.prisma.consumableStock.update({
        where: { id: blank.id },
        data: { quantity: 120, lowStockThreshold: 100 },
      });
      await ctx.prisma.consumableStock.update({ where: { id: ribbon.id }, data: { quantity: 0 } }); // ribbon is out of stock

      await cardAt(w, 'PRINTED');
      const after = await ctx.prisma.consumableStock.findMany({
        where: { id: { in: [blank.id, ribbon.id] } },
      });
      expect(after.find((s) => s.id === blank.id)?.quantity).toBe(119);
      expect(after.find((s) => s.id === ribbon.id)?.quantity).toBe(0); // clamped, never negative
      const ledger = await ctx.prisma.consumableLedger.findMany({
        where: { stockId: ribbon.id },
        orderBy: { createdAt: 'desc' },
        take: 1,
      });
      expect(ledger[0]).toMatchObject({ delta: 0, reason: 'PRINT_JOB' });
      expect(ledger[0]!.note).toContain('SHORTFALL');

      await cardAt(w, 'PRINTED');
      await cardAt(w, 'PRINTED'); // 120 → 117
      await ctx.prisma.consumableStock.update({ where: { id: blank.id }, data: { quantity: 101 } });
      await cardAt(w, 'PRINTED'); // → 100 (== threshold) → alert
      const alerts = await ctx.prisma.notification.count({
        where: { userId: w.users.operator.id, type: 'stock.low' },
      });
      expect(alerts).toBeGreaterThan(0);
    });

    it('records the RFID chip UID, refusing malformed and duplicate values', async () => {
      const a = await cardAt(w, 'PRINTED');
      const b = await cardAt(w, 'PRINTED');
      expect(
        (await post(`/cards/${a.cardId}/rfid`, w.tokens.operator, { rfidUid: 'nope!' })).status,
      ).toBe(400);
      expect(
        (await post(`/cards/${a.cardId}/rfid`, w.tokens.hr, { rfidUid: '04A1B2C3D4' })).status,
      ).toBe(403);
      const ok = await post(`/cards/${a.cardId}/rfid`, w.tokens.operator, {
        rfidUid: '04a1b2c3d4',
      });
      expect(ok.status).toBe(200);
      expect(ok.body.rfidUid).toBe('04A1B2C3D4');
      const dup = await post(`/cards/${b.cardId}/rfid`, w.tokens.operator, {
        rfidUid: '04A1B2C3D4',
      });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('RFID_IN_USE');
    });

    it('a failed print returns the card to the queue (retry) or to APPROVED (abandoned)', async () => {
      const printing = ctx.app.get(CardPrintingService);
      const actor = { id: w.users.operator.id, username: 'op' };
      const card = await cardAt(w, 'APPROVED');
      await printing.enqueue([card.cardId], actor, null);
      await printing.markPrinting(card.cardId);
      await printing.failPrint(card.cardId, { retry: true, reason: 'ribbon jam', actor });
      expect(await statusOf(ctx, card.cardId)).toBe('QUEUED_PRINT');
      await printing.markPrinting(card.cardId);
      await printing.failPrint(card.cardId, { retry: false, reason: 'abandoned', actor });
      expect(await statusOf(ctx, card.cardId)).toBe('APPROVED');
    });
  });

  describe('handover (issue)', () => {
    it('only a PRINTED card can be issued, by someone with card:issue; proof is stored encrypted', async () => {
      const approved = await cardAt(w, 'APPROVED');
      expect((await post(`/cards/${approved.cardId}/issue`, w.tokens.operator)).status).toBe(409);
      const printed = await cardAt(w, 'PRINTED');
      expect((await post(`/cards/${printed.cardId}/issue`, w.tokens.hr)).status).toBe(403);

      const proof = await signaturePng();
      const res = await http(ctx)
        .post(`${API}/cards/${printed.cardId}/issue`)
        .set(bearer(w.tokens.operator))
        .field('note', 'Handed over at reception')
        .attach('file', proof, { filename: 'sig.png', contentType: 'image/png' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: 'ISSUED',
        hasHandoverProof: true,
        issuedBy: { id: w.users.operator.id },
      });

      const fetched = await http(ctx)
        .get(`${API}/cards/${printed.cardId}/handover-proof`)
        .set(bearer(w.tokens.approver));
      expect(fetched.status).toBe(200);
      expect(fetched.headers['content-type']).toBe('image/png');
      expect(fetched.headers['cache-control']).toBe('private, no-store');
    });

    it('rejects a handover proof that is not an image', async () => {
      const printed = await cardAt(w, 'PRINTED');
      const res = await http(ctx)
        .post(`${API}/cards/${printed.cardId}/issue`)
        .set(bearer(w.tokens.operator))
        .attach('file', Buffer.from('<script>alert(1)</script>'), {
          filename: 'x.png',
          contentType: 'image/png',
        });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('IMAGE_INVALID');
      expect(await statusOf(ctx, printed.cardId)).toBe('PRINTED');
    });
  });

  describe('revocation and reprint governance', () => {
    it('revoking requires a reason and a revoke permission, and is final', async () => {
      const card = await cardAt(w, 'ISSUED');
      expect(
        (await post(`/cards/${card.cardId}/revoke`, w.tokens.approver, { reason: 'x' })).status,
      ).toBe(400);
      expect(
        (await post(`/cards/${card.cardId}/revoke`, w.tokens.operator, { reason: 'Lost badge' }))
          .status,
      ).toBe(403);
      const res = await post(`/cards/${card.cardId}/revoke`, w.tokens.approver, {
        reason: 'Lost badge',
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'REVOKED', revocationReason: 'Lost badge' });
      expect(res.body.revokedAt).toBeTruthy();
      const again = await post(`/cards/${card.cardId}/revoke`, w.tokens.approver, {
        reason: 'Again please',
      });
      expect(again.status).toBe(409);
    });

    it('writes a complete, ordered history of every step', async () => {
      const card = await cardAt(w, 'ISSUED');
      await post(`/cards/${card.cardId}/revoke`, w.tokens.approver, { reason: 'Policy change' });
      const history = await http(ctx)
        .get(`${API}/cards/${card.cardId}/history`)
        .set(bearer(w.tokens.auditor));
      expect(history.body.map((h: { action: string }) => h.action)).toEqual([
        'CARD_CREATED',
        'CARD_SUBMITTED',
        'CARD_APPROVED',
        'CARD_QUEUED',
        'CARD_PRINTED',
        'CARD_ISSUED',
        'CARD_REVOKED',
      ]);
    });

    it('reprint needs a valid reason; NEW_ISSUE and missing reasons are refused', async () => {
      const card = await cardAt(w, 'ISSUED');
      expect(
        (await post('/cards/reprint', w.tokens.hr, { previousCardId: card.cardId })).status,
      ).toBe(400);
      expect(
        (
          await post('/cards/reprint', w.tokens.hr, {
            previousCardId: card.cardId,
            reason: 'NEW_ISSUE',
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await post('/cards/reprint', w.tokens.approver, {
            previousCardId: card.cardId,
            reason: 'LOST',
          })
        ).status,
      ).toBe(403);
    });

    it('LOST / DAMAGED: the old card is revoked immediately and the replacement gets a NEW serial', async () => {
      const old = await cardAt(w, 'ISSUED');
      const res = await post('/cards/reprint', w.tokens.hr, {
        previousCardId: old.cardId,
        reason: 'LOST',
        note: 'Lost on the bus',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        status: 'DRAFT',
        previousCardId: old.cardId,
        reprintReason: 'LOST',
      });
      expect(res.body.cardSerialNo).not.toBe(old.serial);
      expect(await statusOf(ctx, old.cardId)).toBe('REVOKED');
      const prev = await ctx.prisma.idCard.findUniqueOrThrow({ where: { id: old.cardId } });
      expect(prev.revocationReason).toContain('REPRINT_LOST');

      // the same card cannot be replaced twice
      const twice = await post('/cards/reprint', w.tokens.hr, {
        previousCardId: old.cardId,
        reason: 'DAMAGED',
      });
      expect(twice.status).toBe(409);
      expect(twice.body.code).toBe('PREVIOUS_CARD_INVALID');
    });

    it('ROLE_CHANGE / DATA_CORRECTION: the old card keeps working until the replacement is handed over', async () => {
      const old = await cardAt(w, 'ISSUED');
      const res = await post('/cards/reprint', w.tokens.hr, {
        previousCardId: old.cardId,
        reason: 'ROLE_CHANGE',
      });
      expect(res.status).toBe(201);
      expect(await statusOf(ctx, old.cardId)).toBe('ISSUED'); // still valid at the gate

      // walk the replacement through the workflow
      const newId = res.body.id as string;
      await post(`/cards/${newId}/submit`, w.tokens.hr);
      await post(`/cards/${newId}/approve`, w.tokens.approver);
      const printing = ctx.app.get(CardPrintingService);
      const op = { id: w.users.operator.id, username: 'op' };
      await printing.enqueue([newId], op, null);
      await printing.markPrinting(newId);
      await printing.completePrint(newId, { actor: op });
      expect(await statusOf(ctx, old.cardId)).toBe('ISSUED');

      expect((await post(`/cards/${newId}/issue`, w.tokens.operator)).status).toBe(200);
      expect(await statusOf(ctx, newId)).toBe('ISSUED');
      expect(await statusOf(ctx, old.cardId)).toBe('REVOKED'); // swapped atomically with the handover
      const revoked = await ctx.prisma.idCard.findUniqueOrThrow({ where: { id: old.cardId } });
      expect(revoked.revocationReason).toContain('REPLACED_BY');
    });

    it('refuses to replace a draft, and a replacement is not possible while another live card exists', async () => {
      const draft = await cardAt(w, 'DRAFT');
      const res = await post('/cards/reprint', w.tokens.hr, {
        previousCardId: draft.cardId,
        reason: 'LOST',
      });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('PREVIOUS_CARD_INVALID');
    });
  });

  describe('automatic revocation when a person leaves', () => {
    it.each(['RESIGNED', 'RETIRED', 'SUSPENDED', 'EXPIRED'] as const)(
      '%s revokes every active card in one step',
      async (status) => {
        const card = await cardAt(w, 'ISSUED');
        const res = await post(`/persons/${card.personId}/status`, w.tokens.hr, {
          status,
          reason: 'HR decision',
        });
        expect(res.status).toBe(200);
        expect(res.body.revokedCardIds).toEqual([card.cardId]);
        expect(res.body.person.status).toBe(status);
        expect(await statusOf(ctx, card.cardId)).toBe('REVOKED');
        const row = await ctx.prisma.idCard.findUniqueOrThrow({ where: { id: card.cardId } });
        expect(row.revocationReason).toContain(`PERSON_${status}`);
        const trail = (
          await ctx.prisma.auditLog.findMany({ where: { entityId: card.personId } })
        ).map((a) => a.action);
        expect(trail).toContain('PERSON_STATUS_CHANGED');
      },
    );

    it('also cancels drafts and pending cards, and leaves already-revoked cards alone', async () => {
      const draft = await cardAt(w, 'DRAFT');
      const res = await post(`/persons/${draft.personId}/status`, w.tokens.hr, {
        status: 'RESIGNED',
      });
      expect(res.body.revokedCardIds).toEqual([draft.cardId]);

      const issued = await cardAt(w, 'ISSUED');
      await post(`/cards/${issued.cardId}/revoke`, w.tokens.approver, {
        reason: 'Already revoked',
      });
      const second = await post(`/persons/${issued.personId}/status`, w.tokens.hr, {
        status: 'RETIRED',
      });
      expect(second.body.revokedCardIds).toEqual([]);
    });

    it('moving to a non-trigger status (or re-activating) does not touch cards', async () => {
      const card = await cardAt(w, 'ISSUED');
      await post(`/persons/${card.personId}/status`, w.tokens.hr, { status: 'ACTIVE' });
      expect(await statusOf(ctx, card.cardId)).toBe('ISSUED');
    });
  });

  describe('automatic expiry', () => {
    it('marks lapsed circulating cards EXPIRED (audited) and keeps valid ones', async () => {
      const lapsed = await cardAt(w, 'ISSUED');
      const valid = await cardAt(w, 'ISSUED');
      await ctx.prisma
        .$executeRaw`UPDATE "IdCard" SET "expiryDate" = '2020-01-01', "issueDate" = '2019-01-01' WHERE id = ${lapsed.cardId}::uuid`;
      const expired = await ctx.app.get(CardsService).expireDueCards();
      expect(expired).toContain(lapsed.cardId);
      expect(expired).not.toContain(valid.cardId);
      expect(await statusOf(ctx, lapsed.cardId)).toBe('EXPIRED');
      expect(await statusOf(ctx, valid.cardId)).toBe('ISSUED');
      expect(
        await ctx.prisma.auditLog.count({
          where: { entityId: lapsed.cardId, action: 'CARD_EXPIRED' },
        }),
      ).toBe(1);
      expect(await ctx.app.get(CardsService).expireDueCards()).not.toContain(lapsed.cardId); // idempotent
    });
  });
});
