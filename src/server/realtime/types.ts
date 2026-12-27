export type RealtimeNamespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
};

export type RealtimeEnv = {
  AUTH_SECRET?: string;
  HYPERDRIVE?: { connectionString?: string };
  DATABASE_URL?: string;
  CALL_REALTIME?: RealtimeNamespace;
  [key: string]: unknown;
};
