'use client';

import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import { LIVE_EVENTS, SOCKET_NAMESPACES } from '@670pass/shared';
import { refreshSession, tokenStore } from './api';
import { useAuth } from './auth';

/**
 * Keeps the Backoffice in step with the print bridge: the server pushes "something changed"
 * (queue, agent status, job progress) and we simply re-fetch the affected queries through the
 * normal, permission-checked REST API. Pages also poll, so a dropped socket only costs latency.
 */
export function LiveUpdates() {
  const { status, canAny } = useAuth();
  const queryClient = useQueryClient();
  const enabled =
    status === 'authenticated' && canAny('print:view', 'dashboard:read', 'card:approve');

  useEffect(() => {
    if (!enabled) return;
    const socket = io(SOCKET_NAMESPACES.LIVE, {
      path: '/socket.io',
      // evaluated on every (re)connect, so a refreshed access token is always used
      auth: (cb) => cb({ token: tokenStore.get() ?? '' }),
      transports: ['websocket', 'polling'],
      reconnectionDelayMax: 15_000,
    });

    const invalidate = (...keys: string[]) => {
      for (const key of keys) void queryClient.invalidateQueries({ queryKey: [key] });
    };
    socket.on(LIVE_EVENTS.QUEUE_UPDATED, () =>
      invalidate('print-queue', 'print-jobs', 'dashboard', 'cards'),
    );
    socket.on(LIVE_EVENTS.PRINT_JOB_PROGRESS, () =>
      invalidate('print-jobs', 'print-queue', 'cards'),
    );
    socket.on(LIVE_EVENTS.AGENT_STATUS_CHANGED, () => invalidate('print-agents', 'dashboard'));
    // the 15-minute access token may have expired while the tab was idle
    socket.on('connect_error', (error) => {
      if (error.message === 'UNAUTHORIZED') void refreshSession();
    });

    return () => {
      socket.close();
    };
  }, [enabled, queryClient]);

  return null;
}
