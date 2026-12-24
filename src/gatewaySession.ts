import * as SecureStore from 'expo-secure-store';

export const GATEWAY_STORAGE_KEYS = {
  accessToken: 'giram_ai_gateway_jwt',
  refreshToken: 'giram_ai_gateway_refresh_jwt',
} as const;

const SECURE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export async function loadTokens(): Promise<TokenPair | null> {
  const [accessToken, refreshToken] = await Promise.all([
    SecureStore.getItemAsync(GATEWAY_STORAGE_KEYS.accessToken, SECURE_OPTIONS),
    SecureStore.getItemAsync(GATEWAY_STORAGE_KEYS.refreshToken, SECURE_OPTIONS),
  ]);
  if (!accessToken || !refreshToken) return null;
  return { accessToken, refreshToken };
}

export async function saveTokens(tokens: TokenPair): Promise<void> {
  await Promise.all([
    SecureStore.setItemAsync(GATEWAY_STORAGE_KEYS.accessToken, tokens.accessToken, SECURE_OPTIONS),
    SecureStore.setItemAsync(GATEWAY_STORAGE_KEYS.refreshToken, tokens.refreshToken, SECURE_OPTIONS),
  ]);
}

export async function clearTokens(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(GATEWAY_STORAGE_KEYS.accessToken, SECURE_OPTIONS),
    SecureStore.deleteItemAsync(GATEWAY_STORAGE_KEYS.refreshToken, SECURE_OPTIONS),
  ]);
}

export interface RequestPolicyOptions {
  max429Retries?: number;
  maxRefreshAttempts?: number;
  maxTotalAttempts?: number;
  signal?: AbortSignal;
}

const DEFAULT_MAX_REFRESH_ATTEMPTS = 1;
const MAX_RETRY_AFTER_MS = 60_000;
const MAX_FALLBACK_BACKOFF_MS = 15_000;
function parseRetryAfterMs(headerValue: string | null, retry429Count: number): number {
  const fallbackMs = Math.min(1000 * 2 ** retry429Count, MAX_FALLBACK_BACKOFF_MS);
  if (!headerValue) return fallbackMs;

  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  }

  const targetTime = Date.parse(headerValue);
  if (!Number.isNaN(targetTime)) {
    return Math.max(0, Math.min(targetTime - Date.now(), MAX_RETRY_AFTER_MS));
  }

  return fallbackMs;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const id = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(id);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export type RefreshFailureReason =
  | 'missing_refresh_token'
  | 'unauthorized'
  | 'network_error'
  | 'server_error'
  | 'invalid_payload';

export class RefreshTokenError extends Error {
  public readonly reason: RefreshFailureReason;
  public readonly status?: number;
  public readonly shouldClearTokens: boolean;

  constructor(
    reason: RefreshFailureReason,
    message: string,
    options?: { status?: number; shouldClearTokens?: boolean; cause?: unknown }
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'RefreshTokenError';
    this.reason = reason;
    this.status = options?.status;
    this.shouldClearTokens = options?.shouldClearTokens ?? false;
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
  }
}

async function readErrorBody(res: Response): Promise<string> {
  return res.text().catch(() => "");
}
export class GatewaySessionManager {
  private refreshPromise: Promise<string | null> | null = null;

  constructor(private readonly baseUrl: string) {}

  public async getAccessToken(): Promise<string | null> {
    return SecureStore.getItemAsync(GATEWAY_STORAGE_KEYS.accessToken, SECURE_OPTIONS);
  }

  public async refreshAccessToken(): Promise<string | null> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = (async () => {
      const current = await loadTokens();
      if (!current?.refreshToken) {
        await clearTokens();
        return null;
      }

      let res: Response;
      try {
        res = await fetch(`${this.baseUrl}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: current.refreshToken }),
        });
      } catch (error) {
        throw new RefreshTokenError('network_error', 'Failed to reach refresh endpoint', {
          shouldClearTokens: false,
          cause: error,
        });
      }

      if (res.status === 401 || res.status === 403) {
        await clearTokens();
        throw new RefreshTokenError('unauthorized', `Refresh rejected with ${res.status}`, {
          status: res.status,
          shouldClearTokens: true,
        });
      }

      if (!res.ok) {
        throw new RefreshTokenError('server_error', `Refresh failed with ${res.status}`, {
          status: res.status,
          shouldClearTokens: false,
        });
      }

      let data: { accessToken?: string; refreshToken?: string };
      try {
        data = (await res.json()) as { accessToken?: string; refreshToken?: string };
      } catch (error) {
        throw new RefreshTokenError('invalid_payload', 'Invalid JSON in refresh response', {
          shouldClearTokens: false,
          cause: error,
        });
      }

      if (!data.accessToken) {
        throw new RefreshTokenError('invalid_payload', 'Missing accessToken in refresh response', {
          shouldClearTokens: false,
        });
      }

      await saveTokens({
        accessToken: data.accessToken,
        refreshToken: data.refreshToken ?? current.refreshToken,
      });
      return data.accessToken;
    })().finally(() => {
      this.refreshPromise = null;
    });

    return this.refreshPromise;
  }

    public async requestWithPolicy<T>(
    run: (accessToken: string | null) => Promise<Response>,
    parse: (res: Response) => Promise<T>,
    policy: RequestPolicyOptions = {},
  ): Promise<T> {
    const max429Retries = policy.max429Retries ?? 3;
    const maxRefreshAttempts = policy.maxRefreshAttempts ?? DEFAULT_MAX_REFRESH_ATTEMPTS;
    const maxTotalAttempts =
      policy.maxTotalAttempts ?? 1 + maxRefreshAttempts + max429Retries;
    const signal = policy.signal;

    let refreshAttempts = 0;
    let retry429Count = 0;
    let totalAttempts = 0;

    if (!Number.isFinite(maxTotalAttempts) || maxTotalAttempts <= 0) { // MAX_TOTAL_ATTEMPTS_GUARD
      throw new Error(`Invalid maxTotalAttempts: ${maxTotalAttempts}`);
    }

    while (true) {
      throwIfAborted(signal);
      totalAttempts += 1;

      const token = await this.getAccessToken();
      const res = await run(token);

      if (res.status === 401) {
        if (refreshAttempts >= maxRefreshAttempts || totalAttempts >= maxTotalAttempts) {
          const bodyText = await readErrorBody(res);
          throw new Error(`Gateway error 401: ${bodyText}`);
        }
        refreshAttempts += 1;
        const nextToken = await this.refreshAccessToken();
        if (!nextToken) {
          const bodyText = await readErrorBody(res);
          throw new Error(`Gateway error 401: ${bodyText}`);
        }
        continue;
      }

      if (res.status === 429) {
        if (retry429Count >= max429Retries || totalAttempts >= maxTotalAttempts) {
          const bodyText = await readErrorBody(res);
          throw new Error(`Gateway error 429: ${bodyText}`);
        }
        const waitMs = parseRetryAfterMs(res.headers.get('Retry-After'), retry429Count);
        retry429Count += 1;
        await sleepWithAbort(waitMs, signal);
        continue;
      }

      if (!res.ok) {
        const bodyText = await readErrorBody(res);
        throw new Error(`Gateway error ${res.status}: ${bodyText}`);
      }

      return parse(res);
    }
  }
}
