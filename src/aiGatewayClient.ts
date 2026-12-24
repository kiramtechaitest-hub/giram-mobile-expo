import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { RefreshTokenError } from './gatewaySession';
import { sessionStore } from './sessionStore';

const STORAGE_KEYS = {
  accessToken: 'giram_ai_gateway_jwt',
  deptCode: 'giram_ai_dept_code',
} as const;

export type DeptCode = 'eng' | 'ops' | 'default' | 'research' | 'sales' | 'exec';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  stream?: boolean;
  allow_external_fallback?: boolean;
  extra?: Record<string, unknown>;
}

export interface GatewayClientOptions {
  baseUrl: string;
  defaultDept?: DeptCode;
  maxRetries429?: number;
  maxRetryDelayMs?: number;
  refreshTokenFn?: () => Promise<string | null>;
  onUnauthorized?: () => void;
}

export class GatewayHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly bodyText: string,
    public readonly retryAfterSec?: number,
    public readonly requestId?: string,
  ) {
    super(`Gateway HTTP ${status}: ${bodyText}`);
    this.name = 'GatewayHttpError';
  }
}

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const trimmed = headerVal.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class AiGatewayClient {
  private readonly baseUrl: string;
  private readonly defaultDept: DeptCode;
  private readonly maxRetries429: number;
  private readonly maxRetryDelayMs: number;
  private readonly refreshTokenFn?: () => Promise<string | null>;
  private readonly onUnauthorized?: () => void;
  private refreshPromise: Promise<string | null> | null = null;

  constructor(options: GatewayClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.defaultDept = options.defaultDept ?? 'default';
    this.maxRetries429 = options.maxRetries429 ?? 0;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 65000;
    this.refreshTokenFn = options.refreshTokenFn;
    this.onUnauthorized = options.onUnauthorized;
  }

  async setToken(token: string): Promise<void> {
    await SecureStore.setItemAsync(STORAGE_KEYS.accessToken, token, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
  }

  async getToken(): Promise<string | null> {
    return SecureStore.getItemAsync(STORAGE_KEYS.accessToken);
  }

  async clearToken(): Promise<void> {
    await SecureStore.deleteItemAsync(STORAGE_KEYS.accessToken);
  }

  async setDeptCode(dept: DeptCode): Promise<void> {
    await SecureStore.setItemAsync(STORAGE_KEYS.deptCode, dept);
  }

  async getDeptCode(): Promise<DeptCode> {
    const saved = await SecureStore.getItemAsync(STORAGE_KEYS.deptCode);
    return (saved as DeptCode) || this.defaultDept;
  }

  private async refreshTokenSingleFlight(): Promise<string | null> {
    if (!this.refreshTokenFn) return null;
    if (!this.refreshPromise) {
      this.refreshPromise = this.refreshTokenFn()
        .then(async (newToken) => {
          if (newToken) {
            await this.setToken(newToken);
          }
          return newToken;
        })
        .finally(() => {
          this.refreshPromise = null;
        });
    }
    return this.refreshPromise;
  }

  async chatCompletion(
    payload: ChatCompletionRequest,
    init?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<Response> {
    let token = await this.getToken();
    const dept = await this.getDeptCode();
    let authRetried = false;
    let rateLimitAttempt = 0;

    while (true) {
      const headers = new Headers({
        'Content-Type': 'application/json',
        'X-Dept-Code': dept,
        'X-Client-Platform': `rn-${Platform.OS}`,
      });
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }

      const controller = new AbortController();
      const timeoutMs = init?.timeoutMs ?? 30000;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onParentAbort = () => controller.abort();
      init?.signal?.addEventListener('abort', onParentAbort, { once: true });

      let res: Response;
      try {
        res = await fetch(`${this.baseUrl}/agent/chat`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...payload, stream: payload.stream ?? false }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
        init?.signal?.removeEventListener('abort', onParentAbort);
      }

      const requestId = res.headers.get('x-request-id') ?? undefined;

      if (res.status === 401 && !authRetried) {
        authRetried = true;
        try {
          const refreshed = await this.refreshTokenSingleFlight();
          if (refreshed) {
            token = refreshed;
            continue;
          }
          await this.clearToken();
          this.onUnauthorized?.();
          const bodyText = await res.text().catch(() => '');
          throw new GatewayHttpError(401, bodyText, undefined, requestId);
        } catch (error) {
          if (error instanceof RefreshTokenError) {
            if (error.reason === 'unauthorized' || error.shouldClearTokens) {
              await sessionStore.handleUnauthorized(() => this.clearToken(), error.reason);
            }
            throw error;
          }
          throw error;
        }
      }

      if (res.status === 429 && rateLimitAttempt < this.maxRetries429) {
        rateLimitAttempt += 1;
        const retryAfterHeader = res.headers.get('retry-after');
        const serverWaitMs = parseRetryAfterMs(retryAfterHeader);
        const backoffMs = Math.min(
          this.maxRetryDelayMs,
          (serverWaitMs ?? 1000 * 2 ** (rateLimitAttempt - 1)) +
            Math.floor(Math.random() * 400),
        );
        await sleep(backoffMs, init?.signal);
        token = (await this.getToken()) ?? token;
        continue;
      }

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        const raMs = parseRetryAfterMs(res.headers.get('retry-after'));
        throw new GatewayHttpError(
          res.status,
          bodyText,
          raMs !== undefined ? Math.ceil(raMs / 1000) : undefined,
          requestId,
        );
      }

      return res;
    }
  }
}


