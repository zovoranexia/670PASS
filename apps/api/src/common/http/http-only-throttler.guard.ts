import { type ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * The global rate limiter applies to REST calls only. WebSocket gateways (print agents, live
 * updates) authenticate in their handshake and are not request/response traffic.
 */
@Injectable()
export class HttpOnlyThrottlerGuard extends ThrottlerGuard {
  override canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return Promise.resolve(true);
    return super.canActivate(context);
  }
}
