import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, SafeAreaView, Text, TextInput, View } from 'react-native';
import {
  AiGatewayClient,
  DeptCode,
  GatewayHttpError,
} from './src/aiGatewayClient';
import {
  clearTokens,
  GatewaySessionManager,
  loadTokens,
  saveTokens,
} from './src/gatewaySession';

const GATEWAY_URL =
  process.env.EXPO_PUBLIC_AI_GATEWAY_URL ?? 'https://ai.giram.internal';
const DEFAULT_MODEL =
  process.env.EXPO_PUBLIC_AI_GATEWAY_MODEL ?? 'gpt-4o-mini';

type LoginResponse = {
  accessToken: string;
  refreshToken?: string;
};

type AuthStatus = 'booting' | 'authenticated' | 'unauthenticated';

async function requestLogin(email: string, password: string): Promise<LoginResponse> {
  const res = await fetch(`${GATEWAY_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });

  if (!res.ok) {
    throw new Error(`로그인 실패 (HTTP ${res.status})`);
  }

  const data = (await res.json()) as Partial<LoginResponse>;
  if (!data.accessToken) {
    throw new Error('로그인 응답에 accessToken이 없습니다.');
  }
  return {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
  };
}

export default function App() {
  const sessionRef = useRef<GatewaySessionManager | null>(null);
  const clientRef = useRef<AiGatewayClient | null>(null);
  const resettingRef = useRef<Promise<void> | null>(null);

  const [authStatus, setAuthStatus] = useState<AuthStatus>('booting');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [statusText, setStatusText] = useState('세션 확인 중...');

  const resetSession = useCallback(async (reason: string) => {
    if (resettingRef.current) {
      return resettingRef.current;
    }

    resettingRef.current = (async () => {
      try {
        await clearTokens();
        await clientRef.current?.setToken('');
      } finally {
        setAuthStatus('unauthenticated');
        setStatusText(reason);
        resettingRef.current = null;
      }
    })();

    return resettingRef.current;
  }, []);

  const refreshWithCleanup = useCallback(async () => {
    const session = sessionRef.current;
    if (!session) {
      await resetSession('세션 매니저가 초기화되지 않았습니다.');
      return null;
    }

    try {
      const nextToken = await session.refreshAccessToken();
      if (!nextToken) {
        await resetSession('토큰이 만료되었습니다. 다시 로그인해 주세요.');
        return null;
      }
      await clientRef.current?.setToken(nextToken);
      return nextToken;
    } catch {
      await resetSession('세션 갱신에 실패해 로그아웃되었습니다. 다시 로그인해 주세요.');
      return null;
    }
  }, [resetSession]);

  if (!sessionRef.current) {
    sessionRef.current = new GatewaySessionManager(GATEWAY_URL);
  }
  if (!clientRef.current) {
    clientRef.current = new AiGatewayClient({
      baseUrl: GATEWAY_URL,
      refreshTokenFn: refreshWithCleanup,
    });
  }

  useEffect(() => {
    void (async () => {
      await clientRef.current?.setDeptCode('default' as DeptCode);
      const saved = await loadTokens();
      if (saved?.accessToken) {
        await clientRef.current?.setToken(saved.accessToken);
        setAuthStatus('authenticated');
        setStatusText('저장된 세션으로 연결됨');
      } else {
        setAuthStatus('unauthenticated');
        setStatusText('로그인이 필요합니다.');
      }
    })();
  }, []);

  const handleLogin = async () => {
    setStatusText('로그인 중...');
    try {
      const tokens = await requestLogin(email.trim(), password);
      await saveTokens({
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken ?? '',
      });
      await clientRef.current?.setToken(tokens.accessToken);
      setPassword('');
      setAuthStatus('authenticated');
      setStatusText('로그인 완료 및 세션 저장됨');
    } catch (err) {
      await clearTokens();
      setAuthStatus('unauthenticated');
      setStatusText(err instanceof Error ? err.message : '로그인 실패');
    }
  };

  const handleLogout = async () => {
    await resetSession('로그아웃되었습니다.');
  };

  const handleAsk = async () => {
    const controller = new AbortController();
    setStatusText('요청 중...');

    try {
      const reply = await sessionRef.current!.requestWithPolicy(
        async (accessToken) => {
          const client = clientRef.current!;
          if (accessToken) {
            await client.setToken(accessToken);
          }

          try {
            const result = await client.chatCompletion({
              model: DEFAULT_MODEL,
              messages: [{ role: 'user', content: '상태 점검 요약해줘' }],
            });
            return new Response(JSON.stringify({ reply: result }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          } catch (err) {
            if (err instanceof GatewayHttpError) {
              const headers = new Headers();
              if (err.retryAfterSec !== undefined) {
                headers.set('Retry-After', String(err.retryAfterSec));
              }
              return new Response(err.message, { status: err.status, headers });
            }
            throw err;
          }
        },
        async (res) => {
          const data = (await res.json()) as { reply?: unknown };
          if (typeof data.reply === 'string') return data.reply;
          return JSON.stringify(data.reply ?? '');
        },
        { max429Retries: 3, signal: controller.signal },
      );
      setStatusText(reply || '빈 응답');
    } catch (err) {
      if (err instanceof GatewayHttpError && err.status === 401) {
        await resetSession('인증이 만료되었습니다. 다시 로그인해 주세요.');
        return;
      }
      setStatusText(err instanceof Error ? err.message : '요청 실패');
    }
  };

  return (
    <SafeAreaView style={{ flex: 1, padding: 24, gap: 12 }}>
      {authStatus !== 'authenticated' ? (
        <View style={{ gap: 8 }}>
          <TextInput
            placeholder="이메일"
            autoCapitalize="none"
            value={email}
            onChangeText={setEmail}
            style={{ borderWidth: 1, padding: 10 }}
          />
          <TextInput
            placeholder="비밀번호"
            secureTextEntry
            value={password}
            onChangeText={setPassword}
            style={{ borderWidth: 1, padding: 10 }}
          />
          <Button title="로그인" onPress={handleLogin} />
        </View>
      ) : (
        <View style={{ gap: 8 }}>
          <Button title="AiGatewayClient 호출" onPress={handleAsk} />
          <Button title="로그아웃" onPress={handleLogout} />
        </View>
      )}
      <Text>{statusText}</Text>
    </SafeAreaView>
  );
}