import type { AccountInfo, CodexProcessInfo, UsageInfo } from "../types";
import { desktopReopenArgs, finishForceClose } from "./desktopReopen.ts";
import { finishSessionRecovery, type RecoveryProgress, type RecoveryState } from "./sessionRecovery.ts";

export const AUTO_SWITCH_STORAGE_KEY = "auto-switch-exhausted-codex-account";
export const AUTO_SWITCH_INTERVAL_MS = 60_000;
export const AUTO_SWITCH_COOLDOWN_MS = 5 * 60_000;

export function readAutoSwitchEnabled(): boolean {
  try { return window.localStorage.getItem(AUTO_SWITCH_STORAGE_KEY) === "true"; }
  catch { return false; }
}

export function quotaState(usage: UsageInfo): "available" | "exhausted" | "unknown" {
  if (usage.error) return "unknown";
  // Credits can still fund requests after an included usage window is exhausted.
  if (usage.unlimited_credits === true || usage.has_credits === true) return "available";
  const windows = [
    [usage.primary_used_percent, usage.primary_window_minutes, usage.primary_resets_at],
    [usage.secondary_used_percent, usage.secondary_window_minutes, usage.secondary_resets_at],
  ].filter((window) => window.some((value) => value != null));
  if (windows.some(([used]) => used != null && Number.isFinite(used) && used >= 100)) return "exhausted";
  if (!windows.length || windows.some(([used]) => used == null || !Number.isFinite(used) || used < 0)) return "unknown";
  return "available";
}

interface AutoSwitchDependencies {
  invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  cancelled: () => boolean;
  switchAccount: (target: AccountInfo, sourceId: string, reopen: boolean) => Promise<void>;
}

export async function checkQuotaAutoSwitch({ invoke, cancelled, switchAccount }: AutoSwitchDependencies): Promise<{ message: string; switched: boolean }> {
  const result = (message: string, switched = false) => ({ message, switched });
  const active = await invoke<AccountInfo | null>("get_live_active_account_info");
  if (!active || active.auth_mode === "api_key") return result("正在等待 Codex 登录当前 ChatGPT 账号。");
  const usage = await invoke<UsageInfo>("get_usage", { accountId: active.id });
  const state = quotaState(usage);
  if (state !== "exhausted") return result(state === "available" ? "正在监控额度。当前账号仍有可用额度。" : "无法确认当前账号的额度，未进行切换。");
  const accounts = await invoke<AccountInfo[]>("list_accounts");
  const index = accounts.findIndex((account) => account.id === active.id);
  if (index < 0) return result("当前账号已变化，下一分钟再检查。");
  const candidates = [...accounts.slice(index + 1), ...accounts.slice(0, index)];
  for (const candidate of candidates) {
    if (cancelled()) return result("自动切换检查已取消。");
    if (candidate.auth_mode === "api_key") continue;
    let candidateUsage: UsageInfo;
    try { candidateUsage = await invoke<UsageInfo>("get_usage", { accountId: candidate.id }); }
    catch { continue; }
    if (quotaState(candidateUsage) !== "available") continue;
    // Recheck the source after candidate requests, which can take several seconds.
    const current = await invoke<AccountInfo | null>("get_live_active_account_info");
    if (current?.id !== active.id) return result("当前账号已变化，未自动切换。");
    if (quotaState(await invoke<UsageInfo>("get_usage", { accountId: active.id })) !== "exhausted") return result("当前账号的额度已变化，无需切换。");
    const desktop = await invoke<{ supported: boolean; desktop_count: number; active_count: number }>("get_codex_reopen_info");
    const reopen = desktop.active_count !== 0;
    if (reopen && (!desktop.supported || desktop.desktop_count !== desktop.active_count)) {
      return result("自动切换已暂停：正在运行的 Codex 进程无法自动重新打开。");
    }
    if (cancelled()) return result("自动切换检查已取消。");
    await switchAccount(candidate, active.id, reopen);
    return result("已自动切换账号，5 分钟后恢复监控。", true);
  }
  return result("没有其他账号确认有可用额度，下一分钟再检查。");
}

export async function runAutomaticDesktopSwitch(options: {
  accountId: string;
  sourceId: string;
  forceClose: boolean;
  autoResumeSessions: boolean;
  isAutoSwitchEnabled: () => boolean;
  invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  closeProcesses: (
    reopenDesktop: boolean,
    forceClose: boolean,
    requireAllDesktops: boolean,
  ) => Promise<{ processInfo: CodexProcessInfo | null; reopenToken: string | null } | null>;
  switchAccount: (accountId: string, sourceId: string) => Promise<void>;
  onRecoveryStateChange: (state: RecoveryState) => void;
  showToast: (message: string, isError?: boolean) => void;
  formatError: (err: unknown) => string;
  createProgressChannel?: (onMessage: (progress: RecoveryProgress) => void) => Promise<unknown>;
}): Promise<void> {
  const {
    accountId,
    sourceId,
    forceClose,
    autoResumeSessions,
    isAutoSwitchEnabled,
    invoke,
    closeProcesses,
    switchAccount,
    onRecoveryStateChange,
    showToast,
    formatError,
    createProgressChannel,
  } = options;
  let preparedRecoveryCount = 0;
  let reopened = false;
  // Set while Codex is closed and nothing has tried to reopen it yet.
  let pendingReopenToken: string | null = null;
  try {
    const current = await invoke<AccountInfo | null>("get_live_active_account_info");
    if (current?.id !== sourceId) throw new Error("关闭 Codex 前当前账号已变化");
    if (!isAutoSwitchEnabled()) throw new Error("关闭 Codex 前自动切换已被关闭");
    if (autoResumeSessions) {
      preparedRecoveryCount = await invoke<number>("prepare_codex_session_recovery");
      if (!isAutoSwitchEnabled()) throw new Error("关闭 Codex 前自动切换已被关闭");
    }
    const result = await closeProcesses(true, forceClose, true);
    pendingReopenToken = result?.reopenToken ?? null;
    if (!result?.processInfo?.can_switch) {
      throw new Error("无法确认 Codex 已关闭，未切换账号");
    }
    if (!result.reopenToken) {
      throw new Error("Codex 已关闭，但未捕获桌面端重开令牌，未切换账号");
    }
    await finishForceClose(
      { canSwitch: true, reopenToken: result.reopenToken },
      async () => {
        const activeBeforeSwitch = await invoke<AccountInfo | null>("get_live_active_account_info");
        if (activeBeforeSwitch?.id !== sourceId) throw new Error("切换前当前账号已变化");
        await switchAccount(accountId, sourceId);
        showToast(`已在${forceClose ? "强制关闭" : "关闭"} Codex 后切换账号。`);
      },
      async (token) => {
        pendingReopenToken = null;
        await invoke("reopen_closed_codex_desktop", {
          ...desktopReopenArgs(token),
          recoverGoals: preparedRecoveryCount > 0,
          expectedAccountId: accountId,
        });
        reopened = true;
        showToast("账号已切换，Codex 桌面端已重新打开。");
      },
    );
    // A tray switch can land before the desktop is back: keep that choice, but
    // do not continue conversations on an account whose quota was not checked.
    if (preparedRecoveryCount > 0 && reopened) {
      const current = await invoke<AccountInfo | null>("get_live_active_account_info");
      if (current?.id !== accountId) throw new Error("当前账号已变化，未恢复被中断的对话");
    }
    const recoveryCount = preparedRecoveryCount;
    preparedRecoveryCount = 0;
    await finishSessionRecovery({
      preparedCount: recoveryCount,
      reopened,
      enabled: autoResumeSessions,
      hasAccountSwitch: true,
      invoke,
      onStateChange: onRecoveryStateChange,
      formatError,
      createProgressChannel,
    });
    if (!reopened) throw new Error("账号已切换，但 Codex 未重新打开，请手动打开 Codex");
  } catch (err) {
    if (preparedRecoveryCount > 0) {
      await invoke("cancel_codex_session_recovery").catch(() => undefined);
    }
    let message = formatError(err);
    // Nobody may be at the computer, so do not leave Codex closed.
    if (pendingReopenToken) {
      message += await invoke("reopen_closed_codex_desktop", desktopReopenArgs(pendingReopenToken)).then(
        () => "。Codex 桌面端已重新打开",
        (reopenErr) => `。Codex 桌面端无法重新打开：${formatError(reopenErr)}`,
      );
    }
    showToast(`自动切换已暂停：${message}`, true);
    throw new Error(message);
  }
}
