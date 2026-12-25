import { useState, useEffect, type MutableRefObject } from "react";
import type {
  ExternalProvider,
  KillProviderProcessesResult,
  ProviderAccountInfo,
  ProviderAccountWithUsage,
  ProviderProcessInfo,
  UsageInfo,
  WarmupOutcome,
} from "../types";
import type { useCodexClosePreference } from "../hooks/useCodexClosePreference";
import type { useDesktopReopen } from "../hooks/useDesktopReopen";
import { describeSides, describeSwitch, findActive, isTerminalSwitch, needsSignIn } from "../lib/providerSides";
import { RUNNING_GUARD_PREFIX } from "../lib/providers";
import { AccountCard } from "./AccountCard";
import { AccountList, type AccountSort } from "./AccountList";
import { CloseAppDialog } from "./CloseAppDialog";
import { isTauriRuntime, pickCredentialFile, describeFileSource } from "../lib/platform";

export interface ProviderTabViewProps {
  provider: ExternalProvider;
  accounts: ProviderAccountWithUsage[];
  loading: boolean;
  error: string | null;
  processInfo: ProviderProcessInfo | null;
  maskedIds: Set<string>;
  isWarmingAll: boolean;
  isAddOpen: boolean;
  setIsAddOpen: (open: boolean) => void;
  closeModalOpen: boolean;
  setCloseModalOpen: (open: boolean) => void;
  pendingSwitchId: string | null;
  setPendingSwitchId: (id: string | null) => void;
  /** Outlives this view, which goes away when another tab is opened. */
  switchInFlightRef: MutableRefObject<boolean>;
  onToggleMask: (accountId: string) => void;
  onRefreshSingle: (accountId: string) => Promise<UsageInfo | null>;
  onCheckProcesses: () => Promise<ProviderProcessInfo | null>;
  onKillProcesses: (forceClose: boolean) => Promise<KillProviderProcessesResult>;
  onOpenApp: (isIntactRequired?: boolean) => Promise<void>;
  onImportCurrent: (name: string, isDesktopExpected?: boolean) => Promise<ProviderAccountInfo>;
  onImportFile: (path: string, name: string) => Promise<ProviderAccountInfo>;
  onClearAuth: () => Promise<void>;
  onSwitchAccount: (accountId: string) => Promise<string | null>;
  onDeleteAccount: (accountId: string) => Promise<void>;
  onRenameAccount: (accountId: string, newName: string) => Promise<void>;
  onWarmupAccount: (accountId: string) => Promise<WarmupOutcome>;
  /** Left out when the provider has no auto warm-up. */
  autoWarmup?: {
    isAllEnabled: boolean;
    accountIds: string[];
    getLabel: (usage: UsageInfo | undefined, isEnabled: boolean) => string;
    onToggle: (accountId: string) => void;
  };
  close: ReturnType<typeof useCodexClosePreference>;
  reopen: ReturnType<typeof useDesktopReopen>;
  listControls: {
    searchQuery: string | null;
    onSearchChange: (query: string) => void;
    sort: AccountSort;
    onSortChange: (sort: AccountSort) => void;
  };
  showToast: (message: string, isError?: boolean) => void;
}

const PROVIDER_META: Record<
  ExternalProvider,
  {
    label: string;
    appName: string;
    credentialHint: string;
    emptyHint: string;
    desktopName: string;
    closeNote: string;
  }
> = {
  claude: {
    label: "Claude",
    appName: "Claude",
    credentialHint:
      "添加已登录 Claude Desktop 和终端中 Claude Code 的账号。两者可同时保持打开。",
    emptyHint:
      "在此电脑上已登录 Claude Desktop 或 Claude Code 的账号会自动显示在这里。",
    desktopName: "Claude Desktop",
    closeNote:
      "Claude Desktop 中正在运行的任务将停止。终端中的 Claude Code 将继续运行。",
  },
};

function describeWarmup(provider: ExternalProvider, name: string, outcome: WarmupOutcome): string {
  if (provider === "claude") {
    if (outcome === "started") return `已为 ${name} 开启 5 小时窗口`;
    if (outcome === "weekly_limit") return `${name} 本周额度已用完，因此未发送任何内容`;
    if (outcome === "already_open") return `${name} 的 5 小时窗口已经开启`;
    if (outcome === "open") return `已为 ${name} 发送预热，5 小时窗口已开启`;
    return `已为 ${name} 发送预热，但 Claude 未确认窗口已开启`;
  }
  return `已为 ${name} 发送预热`;
}

export function ProviderTabView({
  provider,
  accounts,
  loading,
  error,
  processInfo,
  maskedIds,
  isWarmingAll,
  isAddOpen,
  setIsAddOpen,
  closeModalOpen,
  setCloseModalOpen,
  pendingSwitchId,
  setPendingSwitchId,
  switchInFlightRef,
  onToggleMask,
  onRefreshSingle,
  onCheckProcesses,
  onKillProcesses,
  onOpenApp,
  onImportCurrent,
  onImportFile,
  onClearAuth,
  onSwitchAccount,
  onDeleteAccount,
  onRenameAccount,
  onWarmupAccount,
  autoWarmup,
  close,
  reopen,
  listControls,
  showToast,
}: ProviderTabViewProps) {
  const meta = PROVIDER_META[provider];

  const [addMode, setAddMode] = useState<"current" | "fresh" | "file">("current");
  const [addName, setAddName] = useState("");
  const [addFilePath, setAddFilePath] = useState<string | null>(null);
  const [addLoading, setAddLoading] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [freshForceClose, setFreshForceClose] = useState(false);
  const [reopenAfterFresh, setReopenAfterFresh] = useState(true);
  const [freshCleared, setFreshCleared] = useState(false);

  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [closingApp, setClosingApp] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [closeCheck, setCloseCheck] = useState<"running" | "done" | "failed">("running");

  // The count shown so far can be some seconds old when the tray asks for a switch
  useEffect(() => {
    setCloseCheck("running");
    if (!closeModalOpen) return;
    let isOutdated = false;
    void onCheckProcesses().then((info) => {
      if (!isOutdated) setCloseCheck(info ? "done" : "failed");
    });
    return () => {
      isOutdated = true;
    };
  }, [closeModalOpen, onCheckProcesses, pendingSwitchId]);

  useEffect(() => {
    if (isAddOpen && addMode === "fresh") {
      void onCheckProcesses();
    }
  }, [addMode, isAddOpen, onCheckProcesses]);

  const [warmingUpIds, setWarmingUpIds] = useState<ReadonlySet<string>>(new Set());
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  const fmtErr = (err: unknown) =>
    err instanceof Error ? err.message : typeof err === "string" ? err : JSON.stringify(err);

  const hasRunning = (processInfo?.count ?? 0) > 0;
  const activeAccount = findActive(accounts);
  const pendingAccount = accounts.find((a) => a.id === pendingSwitchId);
  // The tray can ask for a switch before this tab has loaded
  const closeNotice = closeCheck !== "done"
    ? closeCheck === "failed"
      ? `无法确认 ${meta.appName} 是否正在运行，请取消后重试。`
      : `正在检查 ${meta.appName} 是否正在运行…`
    : pendingSwitchId === null || pendingAccount
      ? pendingAccount && needsSignIn(pendingAccount)
        ? `请先在 ${meta.appName} 中登录此账号一次，之后即可切换到该账号。`
        : undefined
      : loading
        ? "正在加载账号…"
        : "未找到要切换到的账号。";
  const shownName = (account: ProviderAccountInfo) =>
    maskedIds.has(account.id) ? "此账号" : account.name;

  const handleSwitch = async (account: ProviderAccountInfo) => {
    if (switchInFlightRef.current) return;
    switchInFlightRef.current = true;
    const accountId = account.id;
    setSwitchingId(accountId);
    try {
      // Tried first, so that the app is not closed for a switch that cannot work
      const note = await onSwitchAccount(accountId);
      showToast(note ?? `已切换 ${meta.label} 账号。`, note !== null);
    } catch (err) {
      const message = fmtErr(err);
      if (message.startsWith(RUNNING_GUARD_PREFIX)) {
        setPendingSwitchId(accountId);
        setCloseModalOpen(true);
        return;
      }
      showToast(`切换失败：${message}`, true);
    } finally {
      switchInFlightRef.current = false;
      setSwitchingId(null);
    }
  };

  const handleConfirmCloseAndSwitch = async () => {
    if (switchInFlightRef.current) return;
    switchInFlightRef.current = true;
    setClosingApp(true);
    setCloseError(null);
    try {
      try {
        close.rememberSelection();
        reopen.rememberSelection();
      } catch (err) {
        showToast(`无法保存偏好设置：${fmtErr(err)}`, true);
      }
      await onKillProcesses(close.forceClose);
      const after = await onCheckProcesses();
      if (!after) {
        setCloseError(`无法确认 ${meta.appName} 是否已关闭，请重试。`);
        return;
      }
      if (!after.can_switch) {
        const isMethodShown = close.preference === "ask" && !close.remember;
        setCloseError(
          `${meta.appName} 仍在运行。` +
            (close.forceClose
              ? ""
              : isMethodShown
                ? "请改用强制关闭再试。"
                : "可在设置中选择强制关闭。")
        );
        return;
      }

      const shouldReopen = reopen.available && reopen.reopen;
      let note: string | null = null;
      try {
        if (pendingSwitchId) note = await onSwitchAccount(pendingSwitchId);
      } catch (err) {
        if (!shouldReopen) throw err;
        let message = `切换失败：${fmtErr(err)}`;
        try {
          await onOpenApp(true);
        } catch (openErr) {
          message += `。${meta.appName} 未能重新打开：${fmtErr(openErr)}`;
        }
        showToast(message, true);
        setCloseModalOpen(false);
        setPendingSwitchId(null);
        return;
      }

      if (shouldReopen) {
        try {
          await onOpenApp();
          showToast(
            note ??
              (pendingSwitchId
                ? `已切换 ${meta.label} 账号并重新打开 ${meta.appName}。`
                : `${meta.appName} 已重启。`),
            note !== null
          );
        } catch (err) {
          showToast(
            `${note ?? (pendingSwitchId ? "已切换账号" : `已关闭 ${meta.appName}`)}，但重新打开 ${meta.appName} 失败：${fmtErr(err)}`,
            true
          );
        }
      } else {
        showToast(
          note ??
            (pendingSwitchId
              ? `已关闭 ${meta.appName} 并切换账号。`
              : `已关闭 ${meta.appName}。`),
          note !== null
        );
      }
      setCloseModalOpen(false);
      setPendingSwitchId(null);
    } catch (err) {
      showToast(`操作失败：${fmtErr(err)}`, true);
    } finally {
      switchInFlightRef.current = false;
      setClosingApp(false);
    }
  };

  const closeAddModal = () => {
    setIsAddOpen(false);
    setAddName("");
    setAddFilePath(null);
    setAddError(null);
    setFreshCleared(false);
    setFreshForceClose(false);
    setReopenAfterFresh(true);
  };

  const saveCurrentSession = async () => {
    await onImportCurrent(addName.trim(), addMode === "fresh");
    showToast(`已保存当前 ${meta.label} 会话。`);
  };

  const handleFreshClear = async () => {
    const latest = await onCheckProcesses();
    if (latest && latest.count > 0) {
      await onKillProcesses(freshForceClose);
      const after = await onCheckProcesses();
      if (!after || after.count > 0) {
        setAddError(
          after
            ? `${meta.appName} 仍在运行。请启用强制关闭后重试。`
            : `无法确认 ${meta.appName} 是否已关闭，请重试。`
        );
        return;
      }
    }

    await onClearAuth();
    setFreshCleared(true);

    if (reopenAfterFresh && isTauriRuntime()) {
      try {
        await onOpenApp();
        showToast(`已清除本地 ${meta.label} 登录凭据并打开 ${meta.appName}。`);
      } catch (reopenErr) {
        setAddError(
          `本地 ${meta.label} 登录凭据已清除，但打开 ${meta.appName} 失败：${fmtErr(reopenErr)}。请手动打开 ${meta.appName} 并登录，然后点击下方的“保存已登录账号”。`
        );
      }
    } else {
      showToast(`已清除本地 ${meta.label} 登录凭据。`);
    }
  };

  const handleAddSubmit = async () => {
    setAddLoading(true);
    setAddError(null);
    try {
      if (addMode === "current") {
        await saveCurrentSession();
        closeAddModal();
      } else if (addMode === "fresh") {
        if (!freshCleared) {
          await handleFreshClear();
          return;
        }
        await saveCurrentSession();
        closeAddModal();
      } else {
        if (!addFilePath) {
          setAddError("请选择凭据文件。");
          return;
        }
        await onImportFile(addFilePath, addName.trim());
        showToast(`已导入 ${meta.label} 账号。`);
        closeAddModal();
      }
    } catch (err) {
      setAddError(fmtErr(err));
    } finally {
      setAddLoading(false);
    }
  };

  const handleDelete = async (accountId: string) => {
    if (deleteConfirmId !== accountId) {
      setDeleteConfirmId(accountId);
      setTimeout(() => setDeleteConfirmId(null), 3000);
      return;
    }
    try {
      await onDeleteAccount(accountId);
      setDeleteConfirmId(null);
      showToast("账号已移除。");
    } catch (err) {
      showToast(`删除失败：${fmtErr(err)}`, true);
    }
  };

  const handleWarmup = async (account: ProviderAccountInfo) => {
    setWarmingUpIds((prev) => new Set(prev).add(account.id));
    try {
      const outcome = await onWarmupAccount(account.id);
      showToast(
        describeWarmup(provider, shownName(account), outcome),
        provider === "claude" && outcome === "unconfirmed"
      );
    } catch (err) {
      showToast(`预热失败：${fmtErr(err)}`, true);
    } finally {
      setWarmingUpIds((prev) => new Set([...prev].filter((id) => id !== account.id)));
    }
  };

  const renderCard = (account: ProviderAccountWithUsage) => {
    // The email comes with the first quota, so a name is asked for only after it
    const isNameAsked =
      account.is_name_missing &&
      account.usage &&
      !account.usageLoading &&
      !maskedIds.has(account.id);
    const details = [
      describeSides(account),
      isNameAsked && "邮箱未知，点击名称可修改",
    ].filter(Boolean);
    const isAuto =
      !!autoWarmup && (autoWarmup.isAllEnabled || autoWarmup.accountIds.includes(account.id));
    return (
      <AccountCard
        // A name being edited must not end up on the account shown next
        key={account.id}
        account={account}
        isCurrent={account === activeAccount}
        appName={meta.appName}
        details={details.join(" · ") || null}
        switchLabel={describeSwitch(account)}
        needsSignIn={needsSignIn(account)}
        // Only a switch of the desktop app has to close it
        appRunning={hasRunning && !isTerminalSwitch(account) && !needsSignIn(account)}
        masked={maskedIds.has(account.id)}
        switching={switchingId === account.id}
        switchDisabled={switchingId !== null || closingApp}
        warmingUp={isWarmingAll || warmingUpIds.has(account.id)}
        onSwitch={() => void handleSwitch(account)}
        onWarmup={() => handleWarmup(account)}
        onRefresh={() => onRefreshSingle(account.id)}
        onRename={(newName) => onRenameAccount(account.id, newName)}
        onDelete={() => void handleDelete(account.id)}
        onToggleMask={() => onToggleMask(account.id)}
        autoWarmupEnabled={isAuto}
        autoWarmupManagedByAll={autoWarmup?.isAllEnabled}
        autoWarmupLabel={autoWarmup?.getLabel(account.usage, isAuto)}
        onToggleAutoWarmup={autoWarmup && (() => autoWarmup.onToggle(account.id))}
      />
    );
  };

  return (
    <>
      <AccountList
        accounts={accounts}
        activeAccount={activeAccount}
        loading={loading}
        error={error}
        label={meta.label}
        emptyHint={meta.emptyHint}
        onAdd={() => {
          setAddMode("current");
          setAddError(null);
          setIsAddOpen(true);
        }}
        {...listControls}
        renderCard={renderCard}
      />

      {/* Add Account Modal */}
      {isAddOpen && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-2xl w-full max-w-lg mx-4 shadow-xl">
            <div className="flex items-center justify-between p-5 border-b border-gray-100 dark:border-gray-800">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                添加 {meta.label} 账号
              </h2>
              <button
                onClick={closeAddModal}
                disabled={addLoading}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 disabled:opacity-50"
              >
                ✕
              </button>
            </div>

            <div className="flex border-b border-gray-100 dark:border-gray-800">
              {(
                [
                  { id: "current", label: "当前会话" },
                  { id: "fresh", label: "重新登录" },
                  { id: "file", label: "导入文件" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => {
                    setAddMode(tab.id);
                    setAddError(null);
                  }}
                  className={`flex-1 px-3 py-3 text-sm font-medium whitespace-nowrap transition-colors ${
                    addMode === tab.id
                      ? "text-gray-900 dark:text-gray-100 border-b-2 border-gray-900 dark:border-gray-100 -mb-px"
                      : "text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="p-5 space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  账号名称（可选）
                </label>
                <input
                  type="text"
                  value={addName}
                  onChange={(e) => setAddName(e.target.value)}
                  placeholder="留空则使用 Claude 提供的邮箱（如有）"
                  className="w-full px-4 py-2.5 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:border-gray-400"
                />
              </div>

              {addMode === "current" ? (
                <div className="space-y-3">
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    {meta.credentialHint}
                  </p>
                </div>
              ) : addMode === "fresh" ? (
                <div className="space-y-3 text-sm">
                  <p className="text-gray-500 dark:text-gray-400">
                    清除本地 {meta.appName} 登录令牌/Cookie，但不在服务器端退出登录，因此此前保存的账号仍然有效。当前已保存账号中任何已轮换的令牌会先备份。
                    {provider === "claude" &&
                      "终端中的 Claude Code 不受影响：如需添加仅在那里使用的账号，请运行 claude 并使用 /login。"}
                  </p>

                  {freshCleared ? (
                    <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 space-y-2">
                      <p className="font-medium text-emerald-800 dark:text-emerald-200">
                        本地 {meta.appName} 登录凭据已清除
                      </p>
                      <p className="text-xs text-emerald-700 dark:text-emerald-300">
                        请在 {meta.appName} 中登录你的新账号，然后点击下方的{" "}
                        <span className="font-semibold">保存已登录账号</span>。
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setFreshCleared(false);
                          setAddError(null);
                          void onCheckProcesses();
                        }}
                        disabled={addLoading}
                        className="text-xs font-medium text-emerald-700 dark:text-emerald-300 underline hover:text-emerald-900 dark:hover:text-emerald-100 disabled:opacity-50"
                      >
                        再次清除
                      </button>
                    </div>
                  ) : (
                    <>
                      {hasRunning && (
                        <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200">
                          有 {processInfo?.count} 个 {meta.appName} 进程正在运行，
                          清除登录凭据前将先关闭它们。
                        </div>
                      )}

                      <div className="space-y-2 rounded-lg bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 p-3">
                        {isTauriRuntime() && (
                          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                            <input
                              type="checkbox"
                              checked={reopenAfterFresh}
                              onChange={(e) => setReopenAfterFresh(e.target.checked)}
                              disabled={addLoading}
                              className="h-4 w-4 accent-emerald-600"
                            />
                            清除后重新打开 {meta.appName}
                          </label>
                        )}
                        <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                          <input
                            type="checkbox"
                            checked={freshForceClose}
                            onChange={(e) => setFreshForceClose(e.target.checked)}
                            disabled={addLoading}
                            className="h-4 w-4 accent-red-600"
                          />
                          强制关闭
                        </label>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    选择凭据文件
                  </label>
                  <div className="flex gap-2">
                    <div className="flex-1 px-4 py-2.5 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg text-sm text-gray-600 dark:text-gray-300 truncate">
                      {describeFileSource(addFilePath)}
                    </div>
                    <button
                      onClick={async () => {
                        const selected = await pickCredentialFile();
                        if (typeof selected === "string") setAddFilePath(selected);
                      }}
                      className="px-4 py-2.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 border border-gray-200 dark:border-gray-700 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-200"
                    >
                      浏览…
                    </button>
                  </div>
                  <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                    添加时登录状态会被更新，因此使用此文件的另一台电脑需要重新登录。
                  </p>
                </div>
              )}

              {addError && (
                <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 rounded-lg text-red-600 dark:text-red-300 text-sm">
                  {addError}
                </div>
              )}
            </div>

            <div className="flex gap-3 p-5 border-t border-gray-100 dark:border-gray-800">
              <button
                onClick={closeAddModal}
                disabled={addLoading}
                className="flex-1 px-4 py-2.5 text-sm font-medium rounded-lg bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 disabled:opacity-50"
              >
                取消
              </button>
              <button
                onClick={() => void handleAddSubmit()}
                disabled={addLoading}
                className="flex-1 px-4 py-2.5 text-sm font-medium rounded-lg bg-gray-900 hover:bg-gray-800 dark:bg-gray-100 dark:hover:bg-gray-200 text-white dark:text-gray-900 disabled:opacity-50"
              >
                {addMode === "fresh"
                  ? freshCleared
                    ? addLoading
                      ? "正在保存…"
                      : "保存已登录账号"
                    : addLoading
                      ? "正在清除…"
                      : hasRunning
                        ? reopenAfterFresh && isTauriRuntime()
                          ? `退出、清除凭据并重新打开 ${meta.appName}`
                          : "退出并清除凭据"
                        : reopenAfterFresh && isTauriRuntime()
                          ? `清除凭据并打开 ${meta.appName}`
                          : "清除本地凭据"
                  : addLoading
                    ? "正在保存…"
                    : addMode === "current"
                      ? "保存当前会话"
                      : "导入文件"}
              </button>
            </div>
          </div>
        </div>
      )}

      {closeModalOpen && (
        <CloseAppDialog
          appName={meta.appName}
          desktopName={meta.desktopName}
          processCount={processInfo?.count ?? 0}
          isSwitch={pendingSwitchId !== null}
          pendingName={pendingAccount && shownName(pendingAccount)}
          notice={closeNotice}
          error={closeError}
          close={close}
          reopen={reopen}
          isClosing={closingApp}
          busy={closingApp}
          closeNote={meta.closeNote}
          onCancel={() => {
            setCloseError(null);
            setCloseModalOpen(false);
            setPendingSwitchId(null);
          }}
          onConfirm={() => void handleConfirmCloseAndSwitch()}
        />
      )}

      {deleteConfirmId && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 px-4 py-3 bg-red-600 text-white rounded-lg shadow-lg text-sm z-50">
          再次点击删除以确认移除
        </div>
      )}
    </>
  );
}
