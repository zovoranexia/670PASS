import { Injectable, Logger } from '@nestjs/common';
import {
  addDaysToIsoDate,
  daysUntilExpiry,
  formatIsoDate,
  getExpiryAlertBucket,
  todayIsoDate,
  translate,
  type Locale,
} from '@670pass/i18n';
import { CardsService } from '../cards/cards.service.js';
import { ConsumablesService } from '../consumables/consumables.service.js';
import { MailService } from '../mail/mail.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PersonsService } from '../persons/persons.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';

const SYSTEM = { id: null, username: 'system:daily-job' } as const;

export interface ExpiryRunResult {
  personsExpired: number;
  cardsExpired: number;
}

export interface AlertRunResult {
  expiryAlerts: number;
  stockAlerts: number;
  digestsSent: number;
}

/**
 * The scheduled housekeeping, written as plain services so it is testable without Redis:
 *   00:05 Asia/Dili — expire contracts and cards that ended yesterday (cards revoked automatically)
 *   08:00 Asia/Dili — in-app alerts for cards expiring in 30 / 7 / 1 days and low stock, + e-mail digest
 */
@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly persons: PersonsService,
    private readonly cards: CardsService,
    private readonly consumables: ConsumablesService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
  ) {}

  /** A person whose contract end date has passed becomes EXPIRED — which revokes their cards. */
  async runExpiry(now: Date = new Date()): Promise<ExpiryRunResult> {
    const tz = (await this.settings.getRow()).timezone;
    const today = new Date(`${todayIsoDate(now, tz)}T00:00:00.000Z`);
    const lapsed = await this.prisma.person.findMany({
      where: { status: 'ACTIVE', contractEndDate: { lt: today } },
      select: { id: true },
    });
    let personsExpired = 0;
    for (const person of lapsed) {
      try {
        await this.persons.changeStatus(
          person.id,
          { status: 'EXPIRED', reason: 'Contract end date passed' },
          SYSTEM,
          null,
          'MANUAL',
        );
        personsExpired++;
      } catch (error) {
        this.logger.error(`Could not expire person ${person.id}: ${(error as Error).message}`);
      }
    }
    const cardsExpired = (await this.cards.expireDueCards(now)).length;
    return { personsExpired, cardsExpired };
  }

  async runAlerts(now: Date = new Date()): Promise<AlertRunResult> {
    const settings = await this.settings.getRow();
    const today = todayIsoDate(now, settings.timezone);
    const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

    // 1. cards expiring within 30 days → one alert per card per bucket (30 / 7 / 1)
    const expiring = await this.prisma.idCard.findMany({
      where: {
        status: { in: ['ISSUED', 'PRINTED'] },
        expiryDate: { gte: day(today), lte: day(addDaysToIsoDate(today, 30)) },
      },
      include: { person: { select: { fullName: true } } },
      orderBy: { expiryDate: 'asc' },
    });
    let expiryAlerts = 0;
    const digestCards: Array<{ serial: string; name: string; expiry: string; days: number }> = [];
    for (const card of expiring) {
      const expiry = card.expiryDate!.toISOString().slice(0, 10);
      const days = daysUntilExpiry(expiry, now, settings.timezone);
      const bucket = getExpiryAlertBucket(days);
      if (bucket === null) continue;
      digestCards.push({ serial: card.cardSerialNo, name: card.person.fullName, expiry, days });
      expiryAlerts +=
        (await this.notifications.notifyPermission('card:reprint', {
          type: 'card.expiring',
          titleKey: 'notifications.cardExpiring.title',
          bodyKey: 'notifications.cardExpiring.body',
          params: {
            days: bucket,
            serial: card.cardSerialNo,
            name: card.person.fullName,
            date: expiry,
          },
          dedupeKey: `expiry:${bucket}:${card.id}`,
        })) > 0
          ? 1
          : 0;
    }

    // 2. low consumable stock → one alert per item per day
    const low = await this.consumables.lowStock();
    let stockAlerts = 0;
    for (const item of low) {
      const created = await this.notifications.notifyPermission('consumable:manage', {
        type: 'stock.low',
        titleKey: 'notifications.lowStock.title',
        bodyKey: 'notifications.lowStock.body',
        params: { item: item.name, quantity: item.quantity, threshold: item.lowStockThreshold },
        dedupeKey: `lowstock:${item.id}:${today}`,
      });
      if (created > 0) stockAlerts++;
    }

    // 3. one e-mail digest per interested user, in their own language
    const digestsSent = this.mail.enabled
      ? await this.sendDigests(settings.orgShortName, today, digestCards, low)
      : 0;
    return { expiryAlerts, stockAlerts, digestsSent };
  }

  private async sendDigests(
    org: string,
    today: string,
    cards: Array<{ serial: string; name: string; expiry: string; days: number }>,
    low: Array<{ name: string; quantity: number; lowStockThreshold: number }>,
  ): Promise<number> {
    const [cardUsers, stockUsers] = await Promise.all([
      cards.length ? this.notifications.recipientsFor('card:reprint') : [],
      low.length ? this.notifications.recipientsFor('consumable:manage') : [],
    ]);
    const people = new Map<
      string,
      { email: string; language: Locale; cards: boolean; stock: boolean }
    >();
    for (const u of cardUsers)
      people.set(u.id, { email: u.email, language: u.language, cards: true, stock: false });
    for (const u of stockUsers) {
      const existing = people.get(u.id);
      if (existing) existing.stock = true;
      else people.set(u.id, { email: u.email, language: u.language, cards: false, stock: true });
    }

    let sent = 0;
    for (const person of people.values()) {
      const t = (key: string, params?: Record<string, string | number>) =>
        translate(person.language, key, params);
      const lines = [t('notifications.digest.intro'), ''];
      if (person.cards) {
        lines.push(`■ ${t('notifications.digest.expiringSection')}`);
        for (const c of cards)
          lines.push(
            `  • ${c.serial} — ${c.name} — ${formatIsoDate(c.expiry, person.language)} (${c.days})`,
          );
        lines.push('');
      }
      if (person.stock) {
        lines.push(`■ ${t('notifications.digest.stockSection')}`);
        for (const i of low) lines.push(`  • ${i.name}: ${i.quantity} / ${i.lowStockThreshold}`);
      }
      const ok = await this.mail.send({
        to: person.email,
        subject: t('notifications.digest.subject', {
          org,
          date: formatIsoDate(today, person.language),
        }),
        text: lines.join('\n'),
      });
      if (ok) sent++;
    }
    return sent;
  }
}
