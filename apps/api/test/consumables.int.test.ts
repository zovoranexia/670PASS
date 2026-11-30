import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConsumablesService } from '../src/consumables/consumables.service.js';
import { API, bearer, http } from './helpers/fixtures.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';
import { createWorld, type World } from './helpers/world.js';

describe.skipIf(!HAS_DB)('consumables inventory', () => {
  let ctx: TestContext;
  let w: World;

  beforeAll(async () => {
    ctx = await createTestApp();
    w = await createWorld(ctx);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const as = (role: keyof World['tokens']) => bearer(w.tokens[role]);
  const create = (body: object, role: keyof World['tokens'] = 'operator') =>
    http(ctx).post(`${API}/consumables`).set(as(role)).send(body);
  let counter = 0;
  const item = (over: object = {}) => ({
    type: 'BLANK_CARD',
    name: `Blank cards ${++counter}`,
    quantity: 10,
    lowStockThreshold: 5,
    consumptionPerCard: 1,
    ...over,
  });

  it('seeds a catalogue and is readable by operators and auditors, writable by operators and admins only', async () => {
    const list = await http(ctx).get(`${API}/consumables`).set(as('auditor'));
    expect(list.status).toBe(200);
    expect(list.body.map((c: { type: string }) => c.type)).toEqual(
      expect.arrayContaining(['BLANK_CARD', 'RIBBON_YMCKO', 'LANYARD']),
    );
    expect((await create(item(), 'auditor')).status).toBe(403);
    expect((await create(item(), 'hr')).status).toBe(403);
    expect((await create(item(), 'admin')).status).toBe(201);
    expect((await http(ctx).get(`${API}/consumables`).set(as('verifier'))).status).toBe(403);
  });

  it('records an opening balance in the ledger and validates input', async () => {
    const res = await create(item({ quantity: 25 }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ quantity: 25, isLow: false, isActive: true });
    const ledger = await http(ctx)
      .get(`${API}/consumables/ledger?stockId=${res.body.id}`)
      .set(as('operator'));
    expect(ledger.body.items).toHaveLength(1);
    expect(ledger.body.items[0]).toMatchObject({ delta: 25, balanceAfter: 25, reason: 'STOCK_IN' });
    expect((await create(item({ quantity: -1 }))).status).toBe(400);
    expect((await create(item({ type: 'PIZZA' }))).status).toBe(400);
    expect((await create(item({ name: '' }))).status).toBe(400);
    const sku = `SKU-${Date.now()}`;
    expect((await create(item({ sku }))).status).toBe(201);
    expect((await create(item({ sku }))).status).toBe(409);
  });

  it('receives stock and adjusts it with a mandatory note; the balance can never go negative', async () => {
    const created = (await create(item({ quantity: 10 }))).body;
    const url = `${API}/consumables/${created.id}`;
    const stockIn = await http(ctx)
      .post(`${url}/stock-in`)
      .set(as('operator'))
      .send({ quantity: 40, note: 'Delivery #77' });
    expect(stockIn.body.quantity).toBe(50);
    expect(
      (await http(ctx).post(`${url}/stock-in`).set(as('operator')).send({ quantity: 0 })).status,
    ).toBe(400);

    expect(
      (
        await http(ctx)
          .post(`${url}/adjust`)
          .set(as('operator'))
          .send({ delta: -5, reason: 'WASTE', note: 'x' })
      ).status,
    ).toBe(400); // note too short
    const waste = await http(ctx)
      .post(`${url}/adjust`)
      .set(as('operator'))
      .send({ delta: -5, reason: 'WASTE', note: 'Misprints' });
    expect(waste.body.quantity).toBe(45);
    const tooMuch = await http(ctx)
      .post(`${url}/adjust`)
      .set(as('operator'))
      .send({ delta: -46, reason: 'ADJUSTMENT', note: 'Stock count' });
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.body.code).toBe('STOCK_INSUFFICIENT');
    expect((await http(ctx).get(url).set(as('operator'))).body.quantity).toBe(45);
    expect(
      (
        await http(ctx)
          .post(`${url}/adjust`)
          .set(as('operator'))
          .send({ delta: 0, reason: 'ADJUSTMENT', note: 'zero' })
      ).status,
    ).toBe(400);

    const ledger = (
      await http(ctx).get(`${API}/consumables/ledger?stockId=${created.id}`).set(as('auditor'))
    ).body.items as Array<{ delta: number; balanceAfter: number; reason: string }>;
    expect(ledger.map((l) => [l.delta, l.balanceAfter, l.reason])).toEqual([
      [-5, 45, 'WASTE'],
      [40, 50, 'STOCK_IN'],
      [10, 10, 'STOCK_IN'],
    ]);
    expect(
      await ctx.prisma.auditLog.count({
        where: { action: 'CONSUMABLE_ADJUSTED', entityId: created.id },
      }),
    ).toBe(3); // create, stock-in, waste — the refused adjustment is not audited
  });

  it('serialises concurrent adjustments: no lost updates and no negative balance', async () => {
    const created = (await create(item({ quantity: 10 }))).body;
    const results = await Promise.all(
      Array.from({ length: 14 }, () =>
        http(ctx)
          .post(`${API}/consumables/${created.id}/adjust`)
          .set(as('operator'))
          .send({ delta: -1, reason: 'ADJUSTMENT', note: 'parallel use' }),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(10);
    expect(results.filter((r) => r.status === 422)).toHaveLength(4);
    const row = await ctx.prisma.consumableStock.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.quantity).toBe(0);
    const ledger = await ctx.prisma.consumableLedger.findMany({
      where: { stockId: created.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(ledger.reduce((sum, l) => sum + l.delta, 0)).toBe(0);
  });

  it('flags low stock (threshold 0 disables the alert) and raises one alert per item per day', async () => {
    const low = (await create(item({ quantity: 5, lowStockThreshold: 5, name: 'Almost out' })))
      .body;
    const fine = (await create(item({ quantity: 100, lowStockThreshold: 5, name: 'Plenty' }))).body;
    const off = (await create(item({ quantity: 0, lowStockThreshold: 0, name: 'No alert' }))).body;
    const lowList = (
      await http(ctx).get(`${API}/consumables/low-stock`).set(as('operator'))
    ).body.map((c: { id: string }) => c.id);
    expect(lowList).toContain(low.id);
    expect(lowList).not.toContain(fine.id);
    expect(lowList).not.toContain(off.id);

    const service = ctx.app.get(ConsumablesService);
    const row = await ctx.prisma.consumableStock.findUniqueOrThrow({ where: { id: low.id } });
    const before = await ctx.prisma.notification.count({
      where: { userId: w.users.operator.id, type: 'stock.low' },
    });
    await service.alertIfLow(row);
    await service.alertIfLow(row); // same day → deduplicated
    const after = await ctx.prisma.notification.count({
      where: { userId: w.users.operator.id, type: 'stock.low' },
    });
    expect(after).toBe(before + 1);
    await service.alertIfLow(row, new Date(Date.now() + 2 * 86_400_000)); // another day → new alert
    expect(
      await ctx.prisma.notification.count({
        where: { userId: w.users.operator.id, type: 'stock.low' },
      }),
    ).toBe(before + 2);
    const mine = await http(ctx).get(`${API}/notifications?unread=true`).set(as('operator'));
    expect(
      mine.body.items.some(
        (n: { titleKey: string }) => n.titleKey === 'notifications.lowStock.title',
      ),
    ).toBe(true);
    // other users never see someone else's notifications
    expect(
      (await http(ctx).get(`${API}/notifications`).set(as('auditor'))).body.items.filter(
        (n: { type: string }) => n.type === 'stock.low',
      ),
    ).toHaveLength(0);
  });

  it('updates settings without touching the balance, and hides deactivated items', async () => {
    const created = (await create(item({ quantity: 7, name: 'Lanyards x' }))).body;
    const res = await http(ctx)
      .patch(`${API}/consumables/${created.id}`)
      .set(as('operator'))
      .send({ lowStockThreshold: 20, unitCostUsd: 1.25, isActive: false });
    expect(res.body).toMatchObject({
      quantity: 7,
      lowStockThreshold: 20,
      unitCostUsd: 1.25,
      isActive: false,
      isLow: true,
    });
    const visible = (await http(ctx).get(`${API}/consumables`).set(as('operator'))).body.map(
      (c: { id: string }) => c.id,
    );
    expect(visible).not.toContain(created.id);
    const all = (
      await http(ctx).get(`${API}/consumables?includeInactive=true`).set(as('operator'))
    ).body.map((c: { id: string }) => c.id);
    expect(all).toContain(created.id);
    expect(
      (
        await http(ctx)
          .patch(`${API}/consumables/${created.id}`)
          .set(as('operator'))
          .send({ quantity: 9999 })
      ).body.quantity,
    ).toBe(7); // quantity is not patchable
    expect(
      (
        await http(ctx)
          .get(`${API}/consumables/3f2b8c1e-5a47-4d9b-8e21-0c6f7a9d1b34`)
          .set(as('operator'))
      ).status,
    ).toBe(404);
  });
});
