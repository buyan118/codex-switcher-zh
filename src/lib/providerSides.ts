import type { ProviderAccountInfo, SignInState } from "../types";

const STATE_TEXT: Record<SignInState, string> = {
  active: "正在使用",
  saved: "已保存",
  missing: "需要登录",
  unknown: "无法检查",
};

/** Where the account is known, e.g. "桌面端：正在使用 · 终端：已保存". */
export function describeSides(account: ProviderAccountInfo): string | null {
  const sides = [
    account.desktop && `桌面端：${STATE_TEXT[account.desktop]}`,
    account.terminal && `终端：${STATE_TEXT[account.terminal]}`,
  ].filter(Boolean);
  return sides.length > 0 ? sides.join(" · ") : null;
}

/** The switch leaves the desktop app alone, so that can stay open. */
export function isTerminalSwitch(account: ProviderAccountInfo): boolean {
  return account.terminal === "saved" && account.desktop !== "saved";
}

/** The switch button. It only names the terminal, when the desktop app is not switched. */
export function describeSwitch(account: ProviderAccountInfo): string {
  return account.desktop && isTerminalSwitch(account) ? "切换终端" : "切换";
}

/** The account has to sign in once more, because there is nothing to switch to. */
export function needsSignIn(account: ProviderAccountInfo): boolean {
  if (account.is_active) return false;
  if (!account.desktop && !account.terminal) return true;
  return account.desktop === "missing" && account.terminal !== "saved";
}

/**
 * The account shown as the active one. The desktop app and the terminal can be
 * on different accounts, then it is the desktop app's.
 */
export function findActive<T extends ProviderAccountInfo>(accounts: T[]): T | undefined {
  return (
    accounts.find((account) => account.desktop === "active") ??
    accounts.find((account) => account.is_active || account.terminal === "active")
  );
}
