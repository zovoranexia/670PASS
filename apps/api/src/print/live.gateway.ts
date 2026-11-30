import { type OnGatewayInit, WebSocketGateway } from '@nestjs/websockets';
import { SOCKET_NAMESPACES, hasAnyPermission } from '@670pass/shared';
import type { Namespace } from 'socket.io';
import { AuthService } from '../auth/auth.service.js';
import { LiveHub } from './hubs.js';

/**
 * `/live` namespace: lets the Backoffice refresh the print queue, agent status and job progress
 * without polling. The handshake carries the user's access token; payloads contain only ids and
 * status values (the browser re-fetches details through the permission-checked REST API).
 */
@WebSocketGateway({ namespace: SOCKET_NAMESPACES.LIVE })
export class LiveGateway implements OnGatewayInit {
  constructor(
    private readonly auth: AuthService,
    private readonly live: LiveHub,
  ) {}

  afterInit(namespace: Namespace): void {
    namespace.use((socket, next) => {
      const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
      if (typeof token !== 'string' || !token) return next(new Error('UNAUTHORIZED'));
      this.auth
        .authenticateAccessToken(token)
        .then((user) => {
          if (!hasAnyPermission(user.permissions, ['print:view', 'dashboard:read', 'card:approve']))
            return next(new Error('FORBIDDEN'));
          socket.data.userId = user.id;
          next();
        })
        .catch(() => next(new Error('UNAUTHORIZED')));
    });
    this.live.attach((event, payload) => namespace.emit(event, payload));
  }
}
