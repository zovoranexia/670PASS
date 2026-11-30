import { Injectable } from '@nestjs/common';
import type { MessageParams } from '@670pass/i18n';
import type { Paginated, Permission } from '@670pass/shared';
import { AppException } from '../common/errors/app-exception.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface NotificationInput {
  type: string;
  titleKey: string;
  bodyKey: string;
  params?: MessageParams;
  /** Same key + same recipient is stored once (daily jobs may run repeatedly) */
  dedupeKey?: string;
}

export interface NotificationDto {
  id: string;
  type: string;
  titleKey: string;
  bodyKey: string;
  params: MessageParams | null;
  read: boolean;
  createdAt: string;
}

type Db = Prisma.TransactionClient | PrismaService;

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Active users that hold `permission` through any of their roles. */
  async recipientsFor(permission: Permission, db: Db = this.prisma) {
    return db.user.findMany({
      where: {
        isActive: true,
        roles: { some: { role: { permissions: { some: { permission: { code: permission } } } } } },
      },
      select: { id: true, email: true, language: true, fullName: true },
    });
  }

  /**
   * Fans a notification out to every user holding `permission`, one row per user so that each
   * person has their own read state. Returns how many NEW rows were created.
   */
  async notifyPermission(
    permission: Permission,
    input: NotificationInput,
    db: Db = this.prisma,
  ): Promise<number> {
    const users = await this.recipientsFor(permission, db);
    if (users.length === 0) return 0;
    const result = await db.notification.createMany({
      data: users.map((u) => ({
        userId: u.id,
        permission,
        type: input.type,
        titleKey: input.titleKey,
        bodyKey: input.bodyKey,
        paramsJson: (input.params ?? Prisma.DbNull) as Prisma.InputJsonValue,
        dedupeKey: input.dedupeKey ? `${input.dedupeKey}:${u.id}` : null,
      })),
      skipDuplicates: true,
    });
    return result.count;
  }

  async list(
    userId: string,
    options: { unreadOnly?: boolean; page: number; pageSize: number },
  ): Promise<Paginated<NotificationDto> & { unread: number }> {
    const where: Prisma.NotificationWhereInput = {
      userId,
      ...(options.unreadOnly ? { readAt: null } : {}),
    };
    const [rows, total, unread] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (options.page - 1) * options.pageSize,
        take: options.pageSize,
      }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { userId, readAt: null } }),
    ]);
    return {
      items: rows.map((n) => ({
        id: n.id,
        type: n.type,
        titleKey: n.titleKey,
        bodyKey: n.bodyKey,
        params: (n.paramsJson as MessageParams | null) ?? null,
        read: n.readAt !== null,
        createdAt: n.createdAt.toISOString(),
      })),
      total,
      page: options.page,
      pageSize: options.pageSize,
      unread,
    };
  }

  async markRead(userId: string, id: string): Promise<void> {
    const result = await this.prisma.notification.updateMany({
      where: { id, userId, readAt: null },
      data: { readAt: new Date() },
    });
    if (
      result.count === 0 &&
      !(await this.prisma.notification.findFirst({ where: { id, userId }, select: { id: true } }))
    ) {
      throw AppException.notFound('NOTIFICATION_NOT_FOUND', 'errors.notFound');
    }
  }

  async markAllRead(userId: string): Promise<number> {
    return (
      await this.prisma.notification.updateMany({
        where: { userId, readAt: null },
        data: { readAt: new Date() },
      })
    ).count;
  }
}
