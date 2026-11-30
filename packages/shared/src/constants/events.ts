/** Socket.IO / WebSocket event names shared by the API gateway, the web UI and the Windows Print Agent. */
export const PRINT_EVENTS = {
  // agent -> server
  AGENT_HELLO: 'AGENT_HELLO',
  AGENT_HEARTBEAT: 'AGENT_HEARTBEAT',
  PRINT_JOB_STARTED: 'PRINT_JOB_STARTED',
  PRINT_JOB_COMPLETED: 'PRINT_JOB_COMPLETED',
  PRINT_JOB_FAILED: 'PRINT_JOB_FAILED',
  // server -> agent
  PRINT_JOB_DISPATCHED: 'PRINT_JOB_DISPATCHED',
  PRINT_JOB_CANCELLED: 'PRINT_JOB_CANCELLED',
  AGENT_REVOKED: 'AGENT_REVOKED',
} as const;
export type PrintEventName = (typeof PRINT_EVENTS)[keyof typeof PRINT_EVENTS];

/** Server -> web UI live updates. */
export const LIVE_EVENTS = {
  QUEUE_UPDATED: 'queue.updated',
  APPROVALS_UPDATED: 'approvals.updated',
  AGENT_STATUS_CHANGED: 'agent.status',
  PRINT_JOB_PROGRESS: 'print.job.progress',
  NOTIFICATION: 'notification.new',
} as const;
export type LiveEventName = (typeof LIVE_EVENTS)[keyof typeof LIVE_EVENTS];

export const SOCKET_NAMESPACES = {
  AGENTS: '/agents',
  LIVE: '/live',
} as const;
