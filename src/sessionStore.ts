type UnauthorizedHandler = (reason?: string) => void;

class SessionStore {
  private epoch = 0;
  private unauthorizedHandledEpoch: number | null = null;
  private logoutPromise: Promise<void> | null = null;
  private listeners = new Set<UnauthorizedHandler>();

  public getEpoch(): number {
    return this.epoch;
  }

  /** 로그인 성공 또는 새 토큰 세트가 저장될 때 호출 */
  public markAuthenticated(): void {
    this.epoch += 1;
    this.unauthorizedHandledEpoch = null;
  }

  public onUnauthorized(listener: UnauthorizedHandler): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 동시 401에서 여러 번 호출되어도 현재 epoch 기준 1회만 실행 */
  public async handleUnauthorized(
    clearSessionTokens: () => Promise<void>,
    reason = 'refresh_unauthorized',
  ): Promise<void> {
    const targetEpoch = this.epoch;

    if (this.unauthorizedHandledEpoch === targetEpoch) {
      return this.logoutPromise ?? Promise.resolve();
    }

    this.unauthorizedHandledEpoch = targetEpoch;

    this.logoutPromise = (async () => {
      try {
        await clearSessionTokens();
      } finally {
        // 재로그인으로 epoch가 이미 바뀌었다면 구세대 콜백은 생략
        if (this.epoch === targetEpoch) {
          for (const listener of this.listeners) {
            listener(reason);
          }
        }
      }
    })().finally(() => {
      this.logoutPromise = null;
    });

    return this.logoutPromise;
  }
}

export const sessionStore = new SessionStore();
