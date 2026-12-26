export class ClientResponseError extends Error {
  url: string;
  status: number;
  response: unknown;
  isAbort: boolean;
  originalError: Error | null;

  constructor(opts: {
    url?: string;
    status?: number;
    response?: unknown;
    isAbort?: boolean;
    originalError?: Error | null;
    message?: string;
  } = {}) {
    super(opts.message || `MantisBase request failed (${opts.status ?? 0})`);
    this.name = "ClientResponseError";
    this.url = opts.url ?? "";
    this.status = opts.status ?? 0;
    this.response = opts.response ?? null;
    this.isAbort = !!opts.isAbort;
    this.originalError = opts.originalError ?? null;
  }
}
