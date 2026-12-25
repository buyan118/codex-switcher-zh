/** An access-token or usage error does not by itself prove a revoked saved login. */
export function needsRelogin(error: string | null | undefined): boolean {
  if (!error) return false;
  return /refresh_token_(?:reused|expired|invalidated)|\binvalid_grant\b|missing refresh token/i.test(error);
}

/** Use only messages emitted by the upstream token refresh and usage backends. */
export function formatUsageError(error: string): { title: string; message: string } {
  if (needsRelogin(error)) {
    return {
      title: "Switcher 登录需要续期",
      message: "请使用此卡片上的「重新登录」原地续期已保存的登录；其他应用可能仍处于登录状态。",
    };
  }
  if (/\b429\b|too many requests/i.test(error)) {
    return {
      title: "请求过于频繁，请稍后再试",
      message: "用量服务正在限制请求，你已保存的登录不一定已失效。",
    };
  }
  if (/failed to parse usage response/i.test(error)) {
    return {
      title: "用量格式已变化",
      message: "该账号可能仍处于登录状态，但 Switcher 无法读取用量响应。",
    };
  }
  if (/error sending request|operation timed out|connection refused|dns error|token refresh returned an invalid or expired id_token|refresh response did not include id_token|failed to parse token refresh response|\b401\b/i.test(error)) {
    return {
      title: "用量检查未成功",
      message: "此次请求失败，但不能证明已保存的登录已失效。重新验证前请先重试。",
    };
  }
  return { title: "用量不可用", message: error };
}

/** The other providers' backends say in plain words what went wrong, but not that it is about the usage. */
export function formatProviderUsageError(error: string): { title: string; message: string } {
  return {
    title: "用量不可用",
    // A failed sign-in renewal can name the same reason, followed by what to do.
    message: /\(oauth_not_allowed_for_organization\)$/.test(error)
      ? "Claude 不允许读取此账号的用量，这不影响切换。"
      : error,
  };
}
