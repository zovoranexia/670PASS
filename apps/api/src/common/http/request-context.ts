import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

export interface RequestContext {
  ip: string | null;
  userAgent: string | null;
}

export function contextFromRequest(req: Request): RequestContext {
  const ua = req.headers['user-agent'];
  return { ip: req.ip ?? null, userAgent: typeof ua === 'string' ? ua.slice(0, 300) : null };
}

/** Injects `{ ip, userAgent }` for audit entries. */
export const ReqContext = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): RequestContext =>
    contextFromRequest(ctx.switchToHttp().getRequest<Request>()),
);
