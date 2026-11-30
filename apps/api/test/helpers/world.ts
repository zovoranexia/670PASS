import { CardPrintingService } from '../../src/cards/card-printing.service.js';
import { PersonsService } from '../../src/persons/persons.service.js';
import {
  API,
  accessTokenFor,
  bearer,
  createUser,
  http,
  makeDepartment,
  makePerson,
  portraitJpeg,
  seedBase,
  type TestUser,
} from './fixtures.js';
import type { TestContext } from './test-app.js';

export interface World {
  ctx: TestContext;
  departmentId: string;
  users: Record<'admin' | 'hr' | 'approver' | 'operator' | 'verifier' | 'auditor', TestUser>;
  tokens: Record<'admin' | 'hr' | 'approver' | 'operator' | 'verifier' | 'auditor', string>;
}

/** Seeds roles/templates/keys and creates one signed-in user per built-in role. */
export async function createWorld(ctx: TestContext): Promise<World> {
  await seedBase(ctx);
  const users = {
    admin: await createUser(ctx, ['SUPER_ADMIN']),
    hr: await createUser(ctx, ['HR_DATA_ENTRY']),
    approver: await createUser(ctx, ['APPROVER']),
    operator: await createUser(ctx, ['PRINT_OPERATOR']),
    verifier: await createUser(ctx, ['SECURITY_VERIFIER']),
    auditor: await createUser(ctx, ['AUDITOR']),
  };
  const tokens = Object.fromEntries(
    await Promise.all(
      Object.entries(users).map(async ([k, u]) => [k, await accessTokenFor(ctx, u)]),
    ),
  ) as World['tokens'];
  const department = await makeDepartment(ctx, 'Finance');
  // LAN QR codes need a base URL.
  await ctx.prisma.systemSettings.update({
    where: { id: 1 },
    data: { verificationBaseUrl: 'https://670pass.test.local' },
  });
  return { ctx, departmentId: department.id, users, tokens };
}

export type Stage = 'DRAFT' | 'PENDING' | 'APPROVED' | 'PRINTED' | 'ISSUED';

export interface CardHandle {
  cardId: string;
  personId: string;
  serial: string;
  verificationToken: string;
}

/** Gives a person a real portrait so the card may be submitted. */
export async function givePhoto(w: World, personId: string): Promise<void> {
  await w.ctx.app
    .get(PersonsService)
    .setPhoto(
      personId,
      await portraitJpeg(),
      { id: w.users.hr.id, username: w.users.hr.username },
      null,
    );
}

/**
 * Drives a brand-new card through the real workflow (HTTP for the human steps, domain services for
 * the printer) up to `stage`. Uses distinct users so strict maker-checker is honoured.
 */
export async function cardAt(
  w: World,
  stage: Stage,
  options: {
    personId?: string;
    category?: 'PERMANENT_STAFF' | 'CONTRACT' | 'MEMBER' | 'VIP' | 'VISITOR';
    withPhoto?: boolean;
  } = {},
): Promise<CardHandle> {
  const { ctx } = w;
  const personId =
    options.personId ?? (await makePerson(ctx, w.departmentId, { category: options.category })).id;
  if (options.withPhoto !== false) await givePhoto(w, personId);

  const created = await http(ctx).post(`${API}/cards`).set(bearer(w.tokens.hr)).send({ personId });
  if (created.status !== 201)
    throw new Error(`create card failed: ${created.status} ${JSON.stringify(created.body)}`);
  const cardId = created.body.id as string;
  const row = await ctx.prisma.idCard.findUniqueOrThrow({ where: { id: cardId } });
  const handle: CardHandle = {
    cardId,
    personId,
    serial: row.cardSerialNo,
    verificationToken: row.verificationToken,
  };
  if (stage === 'DRAFT') return handle;

  const submit = await http(ctx).post(`${API}/cards/${cardId}/submit`).set(bearer(w.tokens.hr));
  if (submit.status !== 200)
    throw new Error(`submit failed: ${submit.status} ${JSON.stringify(submit.body)}`);
  if (stage === 'PENDING') return handle;

  const approve = await http(ctx)
    .post(`${API}/cards/${cardId}/approve`)
    .set(bearer(w.tokens.approver))
    .send({});
  if (approve.status !== 200)
    throw new Error(`approve failed: ${approve.status} ${JSON.stringify(approve.body)}`);
  if (stage === 'APPROVED') return handle;

  const printing = ctx.app.get(CardPrintingService);
  const operator = { id: w.users.operator.id, username: w.users.operator.username };
  await printing.enqueue([cardId], operator, null);
  await printing.markPrinting(cardId);
  await printing.completePrint(cardId, { actor: operator });
  if (stage === 'PRINTED') return handle;

  const issue = await http(ctx).post(`${API}/cards/${cardId}/issue`).set(bearer(w.tokens.operator));
  if (issue.status !== 200)
    throw new Error(`issue failed: ${issue.status} ${JSON.stringify(issue.body)}`);
  return handle;
}

export const statusOf = async (ctx: TestContext, cardId: string) =>
  (await ctx.prisma.idCard.findUniqueOrThrow({ where: { id: cardId } })).status;
