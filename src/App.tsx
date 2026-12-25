import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useQuotaAutoSwitch } from "./hooks/useQuotaAutoSwitch";
import { AUTO_SWITCH_STORAGE_KEY, readAutoSwitchEnabled, runAutomaticDesktopSwitch } from "./lib/quotaAutoSwitch";
import { useAccounts } from "./hooks/useAccounts";
import { useProviderAccounts } from "./hooks/useProviderAccounts";
import { useAntigravity } from "./hooks/useAntigravity";
import { useClaudeAutoWarmup } from "./hooks/useClaudeAutoWarmup";
import { useProviderTimedWarmup } from "./hooks/useProviderTimedWarmup";
import { useDesktopReopen } from "./hooks/useDesktopReopen";
import { useCodexClosePreference } from "./hooks/useCodexClosePreference";
import { SessionRecoveryPanel } from "./components/SessionRecoveryPanel";
import { SettingsModal } from "./components/SettingsModal";
import { readsQuotaAlone } from "./lib/antigravity";
import { selectTrayTab } from "./lib/trayTitle";
import { PROVIDER_LABELS, PROVIDER_TABS } from "./lib/providers";
import { CLAUDE_REOPEN_STORAGE_KEY, desktopReopenArgs, finishForceClose } from "./lib/desktopReopen";
import { ANTIGRAVITY_CLOSE_PREFERENCE_STORAGE_KEY, CLAUDE_CLOSE_PREFERENCE_STORAGE_KEY } from "./lib/codexClosePreference";
import { useForceCloseCodexProcesses } from "./hooks/useForceCloseCodexProcesses";
import { AccountList, type AccountSort } from "./components/AccountList";
import { AccountCard, AddAccountModal, UpdateChecker, WindowResizeBorders } from "./components";
import { AntigravityTab } from "./components/AntigravityTab";
import { BetaBadge } from "./components/BetaBadge";
import { CloseAppDialog } from "./components/CloseAppDialog";
import { MaskIcon } from "./components/MaskIcon";
import { ProviderTabView } from "./components/ProviderTabView";
import { WarmupActions } from "./components/WarmupActions";
import type { AccountInfo, AccountWithUsage, CodexProcessInfo, DockDisplayMode, ExternalProvider, ProviderTab, ProviderWarmupSummary, UsageInfo, WarmupOutcome } from "./types";
import {
  exportFullBackupFile,
  importFullBackupFile,
  isTauriRuntime,
  invokeBackend,
} from "./lib/platform";
import {
  applyTheme,
  readStoredTheme,
  THEME_CHANGED_EVENT,
  THEME_STORAGE_KEY,
  type ThemeMode,
} from "./lib/theme";
import {
  AUTO_WARMUP_ACCOUNTS_STORAGE_KEY,
  AUTO_WARMUP_ALL_CHANGED_EVENT,
  AUTO_WARMUP_LEDGER_STORAGE_KEY,
  TIMED_WARMUP_LEDGER_STORAGE_KEY,
  readAutoWarmupAllEnabled,
  readTimedWarmupEnabled,
  readTimedWarmupTimes,
  writeAutoWarmupAllEnabled,
  writeTimedWarmupEnabled,
  writeTimedWarmupTimes,
} from "./lib/autoWarmup";
import {
  getAutoWarmupWindowKey,
  getAutoWarmupWindowKind,
  getDueAutoWarmupWindow,
  type AutoWarmupWindow,
  type AutoWarmupWindowKind,
} from "./lib/autoWarmupPolicy";
import { readProviderMaskedIds, toggleAllMasks, writeProviderMaskedIds } from "./lib/providerMasks";
import { getTauriWindow } from "./lib/tauriWindow";
import { finishSessionRecovery, readAutoResumeSessions, writeAutoResumeSessions, type RecoveryState } from "./lib/sessionRecovery";
import "./App.css";

const AUTO_WARMUP_CHECK_INTERVAL_MS = 30 * 1000;
const AUTO_WARMUP_RETRY_BACKOFF_MS = 60 * 1000;
const LIMIT_FULL_THRESHOLD = 99.5;
const ACCOUNT_SEARCH_THRESHOLD = 8;
const SWITCH_ACCOUNT_BLOCKED_EVENT = "switch-account-blocked";
const CLOSE_BEHAVIOR_REQUESTED_EVENT = "close-behavior-requested";
interface SwitchAccountBlockedPayload {
  /** Left out for Codex. */
  provider?: ExternalProvider;
  accountId?: string;
  error?: string;
}
interface CloseBehaviorRequestedPayload {
  requestId?: number;
}
type AutoWarmupLedger = Record<
  string,
  {
    lastSuccessfulWarmupAt?: number;
    lastAutoWindowKey?: string;
    lastAutoWindowKind?: AutoWarmupWindowKind;
  }
>;
// Desktop auto warm-ups run in the native scheduler (src-tauri/src/auto_warmup.rs)
// because macOS suspends this webview while the window is closed to the menu bar.
const NATIVE_AUTO_WARMUP_STARTED_EVENT = "auto-warmup-started";
const NATIVE_AUTO_WARMUP_FINISHED_EVENT = "auto-warmup-finished";
interface NativeAutoWarmupStartedPayload {
  accountId: string;
}
interface NativeAutoWarmupFinishedPayload {
  accountId: string;
  accountName: string;
  kind: AutoWarmupWindowKind;
  entry: AutoWarmupLedger[string] | null;
  error: string | null;
}
const isMacOs =
  typeof navigator !== "undefined" &&
  /(Mac|iPhone|iPod|iPad)/i.test(navigator.userAgent);

function readStoredStringArray(key: string): string[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

const PROVIDER_AUTO_WARMUP_FINISHED_EVENT = "provider-auto-warmup-finished";
interface ProviderAutoWarmupFinishedPayload {
  provider: ExternalProvider;
  accountId: string;
  accountName: string;
  outcome: WarmupOutcome | null;
  error: string | null;
}

const isLinux = typeof navigator !== "undefined" && /Linux/i.test(navigator.userAgent);

function describeDetails(summary: ProviderWarmupSummary): string {
  const { unconfirmed_accounts: unconfirmed, skipped_accounts: skipped } = summary;
  return (
    (unconfirmed > 0 ? `，${unconfirmed} 个未确认窗口` : "") +
    (skipped > 0 ? `，${skipped} 个已跳过（窗口已开启、本周额度已用完或未安装 Claude Code）` : "")
  );
}

function readStoredAutoWarmupLedger(): AutoWarmupLedger {
  if (typeof window === "undefined") return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(AUTO_WARMUP_LEDGER_STORAGE_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

    const entries: Array<[string, AutoWarmupLedger[string]]> = [];
    for (const [accountId, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;

      const entry: AutoWarmupLedger[string] = {};
      if (
        "lastSuccessfulWarmupAt" in value &&
        typeof value.lastSuccessfulWarmupAt === "number"
      ) {
        entry.lastSuccessfulWarmupAt = value.lastSuccessfulWarmupAt;
      }
      if ("lastAutoWindowKey" in value && typeof value.lastAutoWindowKey === "string") {
        entry.lastAutoWindowKey = value.lastAutoWindowKey;
      }
      if (
        "lastAutoWindowKind" in value &&
        (value.lastAutoWindowKind === "session" || value.lastAutoWindowKind === "weekly")
      ) {
        entry.lastAutoWindowKind = value.lastAutoWindowKind;
      }

      if (Object.keys(entry).length > 0) entries.push([accountId, entry]);
    }
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}

function readStoredTimedWarmupLedger(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(TIMED_WARMUP_LEDGER_STORAGE_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] =>
          typeof entry[0] === "string" && typeof entry[1] === "string"
      )
    );
  } catch {
    return {};
  }
}

function isLimitFull(usedPercent: number | null | undefined): boolean {
  return usedPercent !== null && usedPercent !== undefined && usedPercent >= LIMIT_FULL_THRESHOLD;
}

function getTimedWarmupTargets(accounts: AccountWithUsage[]): AccountWithUsage[] {
  return accounts.filter(
    (account) =>
      account.usage &&
      !account.usageLoading &&
      !account.usage.error &&
      !isLimitFull(account.usage.secondary_used_percent)
  );
}

interface ListState {
  /** `null` while the search is closed. */
  searchQuery: string | null;
  sort: AccountSort;
}
const INITIAL_LIST_STATE: ListState = { searchQuery: null, sort: "deadline_asc" };

function App() {
  const {
    accounts,
    loading,
    error,
    loadAccounts,
    refreshUsage,
    refreshSingleUsage,
    warmupAccount,
    warmupAllAccounts,
    switchAccount,
    deleteAccount,
    renameAccount,
    importFromFile,
    exportAccountsSlimText,
    importAccountsSlimText,
    startOAuthLogin,
    completeOAuthLogin,
    cancelOAuthLogin,
    loadMaskedAccountIds,
    saveMaskedAccountIds,
  } = useAccounts();

  const [onlyAppTab, setOnlyAppTab] = useState<ProviderTab | null>(null);
  const [pickedTab, setActiveProvider] = useState<ProviderTab | null>(null);
  const activeProvider = pickedTab ?? onlyAppTab ?? "codex";
  useEffect(() => {
    void invokeBackend<ProviderTab | null>("get_only_app_tab", { usesAntigravity: readsQuotaAlone() })
      .then(setOnlyAppTab)
      .catch(() => {});
  }, []);
  // A click reports its tab itself, also one on the tab already shown
  const shownAlone = pickedTab === null ? activeProvider : null;
  useEffect(() => {
    if (shownAlone) selectTrayTab(shownAlone, false);
  }, [shownAlone]);
  const pickTab = (tab: ProviderTab) => {
    setActiveProvider(tab);
    selectTrayTab(tab, true);
  };
  const activeExternalProvider = activeProvider === "claude" ? activeProvider : null;
  // Its account is chosen in Antigravity itself, so there is no list to manage
  const isAntigravity = activeProvider === "antigravity";
  const providerState = useProviderAccounts(activeExternalProvider);
  const claudeAuto = useClaudeAutoWarmup(activeProvider === "claude");
  const [providerMaskedIds, setProviderMaskedIds] = useState(readProviderMaskedIds);
  useEffect(() => writeProviderMaskedIds(providerMaskedIds), [providerMaskedIds]);
  const [providerAddOpen, setProviderAddOpen] = useState(false);
  const [providerCloseOpen, setProviderCloseOpen] = useState(false);
  const [antigravityCloseOpen, setAntigravityCloseOpen] = useState(false);
  const [antigravityOpening, setAntigravityOpening] = useState(false);
  const [providerPendingSwitchId, setProviderPendingSwitchId] = useState<string | null>(null);
  const [providerRefreshing, setProviderRefreshing] = useState(false);
  const [providerWarmingAll, setProviderWarmingAll] = useState(false);
  const [providerOpeningApp, setProviderOpeningApp] = useState(false);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [reloginAccount, setReloginAccount] = useState<AccountInfo | null>(null);
  const [isConfigModalOpen, setIsConfigModalOpen] = useState(false);
  const [configModalMode, setConfigModalMode] = useState<"slim_export" | "slim_import">(
    "slim_export"
  );
  const [configPayload, setConfigPayload] = useState("");
  const [configModalError, setConfigModalError] = useState<string | null>(null);
  const [configCopied, setConfigCopied] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [processInfo, setProcessInfo] = useState<CodexProcessInfo | null>(null);
  const [pendingSwitchAccountId, setPendingSwitchAccountId] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isOpeningCodex, setIsOpeningCodex] = useState(false);
  const [isExportingSlim, setIsExportingSlim] = useState(false);
  const [isImportingSlim, setIsImportingSlim] = useState(false);
  const [isExportingFull, setIsExportingFull] = useState(false);
  const [isImportingFull, setIsImportingFull] = useState(false);
  const [isWarmingAll, setIsWarmingAll] = useState(false);
  const [warmingUpId, setWarmingUpId] = useState<string | null>(null);
  const [refreshSuccess, setRefreshSuccess] = useState(false);
  const [warmupToast, setWarmupToast] = useState<{
    message: string;
    isError: boolean;
  } | null>(null);
  const [autoWarmupAllEnabled, setAutoWarmupAllEnabled] = useState(() => {
    return readAutoWarmupAllEnabled();
  });
  const [autoWarmupAccountIds, setAutoWarmupAccountIds] = useState<Set<string>>(
    () => new Set(readStoredStringArray(AUTO_WARMUP_ACCOUNTS_STORAGE_KEY))
  );
  const [autoWarmupLedger, setAutoWarmupLedger] =
    useState<AutoWarmupLedger>(() => readStoredAutoWarmupLedger());
  const [autoWarmupRunningIds, setAutoWarmupRunningIds] = useState<Set<string>>(
    new Set()
  );
  const [timedWarmupEnabled, setTimedWarmupEnabled] = useState(() =>
    readTimedWarmupEnabled()
  );
  const [timedWarmupTimes, setTimedWarmupTimes] = useState<string[]>(() =>
    readTimedWarmupTimes()
  );
  const [timedWarmupRunning, setTimedWarmupRunning] = useState(false);
  const [maskedAccounts, setMaskedAccounts] = useState<Set<string>>(new Set());
  const listedCount = (activeExternalProvider ? providerState.accounts : accounts).length;
  const isAccountSearchEnabled = !isAntigravity && listedCount >= ACCOUNT_SEARCH_THRESHOLD;
  const [listStates, setListStates] = useState<Record<ProviderTab, ListState>>({
    codex: INITIAL_LIST_STATE,
    claude: INITIAL_LIST_STATE,
    antigravity: INITIAL_LIST_STATE,
  });
  const { searchQuery, sort } = listStates[activeProvider];
  const changeListState = useCallback(
    (next: Partial<ListState>) =>
      setListStates((prev) => ({
        ...prev,
        [activeProvider]: { ...prev[activeProvider], ...next },
      })),
    [activeProvider]
  );
  const [isActionsMenuOpen, setIsActionsMenuOpen] = useState(false);
  const [isNavMenuOpen, setIsNavMenuOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [autoResumeSessions, setAutoResumeSessions] = useState(() => readAutoResumeSessions());
  const [recoveryState, setRecoveryState] = useState<RecoveryState | null>(null);
  const [autoSwitchEnabled, setAutoSwitchEnabled] = useState(readAutoSwitchEnabled);
  const autoSwitchEnabledRef = useRef(autoSwitchEnabled);
  autoSwitchEnabledRef.current = autoSwitchEnabled;
  const [isCompletingForceClose, setIsCompletingForceClose] = useState(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const forceCloseInFlightRef = useRef(false);
  const providerSwitchInFlightRef = useRef(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const stop = await listen("desktop-reopen-settings-requested", () => {
        // The app menu asks for a setting of Codex
        setActiveProvider("codex");
        setIsSettingsOpen(true);
      });
      if (disposed) stop();
      else unlisten = stop;
    }).catch((err) => console.error("Failed to listen for settings requests:", err));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const actionsMenuRef = useRef<HTMLDivElement | null>(null);
  const navMenuRef = useRef<HTMLDivElement | null>(null);
  const [themeMode, setThemeMode] = useState<ThemeMode>(readStoredTheme);
  const [isWindowMaximized, setIsWindowMaximized] = useState(false);
  const [closeBehaviorPromptOpen, setCloseBehaviorPromptOpen] = useState(false);
  const [closeBehaviorDontAskAgain, setCloseBehaviorDontAskAgain] = useState(false);
  const [isCompletingCloseBehavior, setIsCompletingCloseBehavior] = useState(false);
  const accountsRef = useRef(accounts);
  const autoWarmupAccountIdsRef = useRef(autoWarmupAccountIds);
  const autoWarmupLedgerRef = useRef(autoWarmupLedger);
  const autoWarmupRunningIdsRef = useRef(autoWarmupRunningIds);
  const autoWarmupRetryAfterRef = useRef<Record<string, number>>({});
  const timedWarmupRunningRef = useRef(timedWarmupRunning);
  // Tracks the last calendar date (YYYY-MM-DD) each scheduled time fired on,
  // so each time triggers at most once per day.
  const timedWarmupLastFireRef = useRef<Record<string, string>>(readStoredTimedWarmupLedger());

  useEffect(() => {
    accountsRef.current = accounts;
  }, [accounts]);

  useEffect(() => {
    // An empty list may still be loading
    if (listedCount > 0 && !isAccountSearchEnabled && searchQuery) {
      changeListState({ searchQuery: "" });
    }
  }, [changeListState, isAccountSearchEnabled, listedCount, searchQuery]);

  useEffect(() => {
    autoWarmupAccountIdsRef.current = autoWarmupAccountIds;
  }, [autoWarmupAccountIds]);

  useEffect(() => {
    autoWarmupRunningIdsRef.current = autoWarmupRunningIds;
  }, [autoWarmupRunningIds]);

  useEffect(() => {
    timedWarmupRunningRef.current = timedWarmupRunning;
  }, [timedWarmupRunning]);

  useEffect(() => {
    try {
      writeTimedWarmupEnabled(timedWarmupEnabled);
    } catch {
      // Ignore storage errors; timed warm-up still works for the current session.
    }
  }, [timedWarmupEnabled]);

  useEffect(() => {
    try {
      writeTimedWarmupTimes(timedWarmupTimes);
    } catch {
      // Ignore storage errors; timed warm-up still works for the current session.
    }
  }, [timedWarmupTimes]);

  useEffect(() => {
    if (loading || error) return;

    const validAccountIds = new Set(accounts.map((account) => account.id));

    setAutoWarmupAccountIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => validAccountIds.has(id)));
      return next.size === prev.size ? prev : next;
    });

    setAutoWarmupLedger((prev) => {
      const next = Object.fromEntries(
        Object.entries(prev).filter(([accountId]) => validAccountIds.has(accountId))
      );
      return Object.keys(next).length === Object.keys(prev).length ? prev : next;
    });

    for (const accountId of Object.keys(autoWarmupRetryAfterRef.current)) {
      if (!validAccountIds.has(accountId)) {
        delete autoWarmupRetryAfterRef.current[accountId];
      }
    }
  }, [accounts, error, loading]);

  useEffect(() => {
    autoWarmupLedgerRef.current = autoWarmupLedger;
    try {
      window.localStorage.setItem(
        AUTO_WARMUP_LEDGER_STORAGE_KEY,
        JSON.stringify(autoWarmupLedger)
      );
    } catch {
      // Ignore storage errors; auto warm-up still works for the current session.
    }
  }, [autoWarmupLedger]);

  useEffect(() => {
    try {
      writeAutoWarmupAllEnabled(autoWarmupAllEnabled);
    } catch {
      // Ignore storage errors; auto warm-up still works for the current session.
    }

    if (isTauriRuntime()) {
      void import("@tauri-apps/api/event")
        .then(({ emit }) => emit(AUTO_WARMUP_ALL_CHANGED_EVENT, autoWarmupAllEnabled))
        .catch((err) => console.error("Failed to sync tray auto warm-up:", err));
      // The ledger rides along so history from older builds migrates in the
      // same write that enables the native scheduler (newer entries win).
      void invokeBackend("set_auto_warmup_config", {
        enabledAll: autoWarmupAllEnabled,
        ledger: autoWarmupLedgerRef.current,
      }).catch((err) => console.error("Failed to sync native auto warm-up:", err));
    }
  }, [autoWarmupAllEnabled]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        AUTO_WARMUP_ACCOUNTS_STORAGE_KEY,
        JSON.stringify(Array.from(autoWarmupAccountIds))
      );
    } catch {
      // Ignore storage errors; auto warm-up still works for the current session.
    }

    if (isTauriRuntime()) {
      void invokeBackend("set_auto_warmup_config", {
        accountIds: Array.from(autoWarmupAccountIds),
        ledger: autoWarmupLedgerRef.current,
      }).catch((err) => console.error("Failed to sync native auto warm-up:", err));
    }
  }, [autoWarmupAccountIds]);

  const handleTitlebarDrag = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!isTauriRuntime() || event.button !== 0) return;
      void getTauriWindow()?.startDragging();
    },
    []
  );

  const handleTitlebarDoubleClick = useCallback(() => {
    if (!isTauriRuntime()) return;
    void getTauriWindow()?.toggleMaximize();
  }, []);

  const toggleMask = (accountId: string) => {
    setMaskedAccounts((prev) => {
      const next = new Set(prev);
      if (next.has(accountId)) {
        next.delete(accountId);
      } else {
        next.add(accountId);
      }
      void saveMaskedAccountIds(Array.from(next));
      return next;
    });
  };

  const allMasked =
    accounts.length > 0 && accounts.every((account) => maskedAccounts.has(account.id));

  const toggleMaskAll = () => {
    setMaskedAccounts((prev) => {
      const shouldMaskAll = !accounts.every((account) => prev.has(account.id));
      const next = shouldMaskAll ? new Set(accounts.map((account) => account.id)) : new Set<string>();
      void saveMaskedAccountIds(Array.from(next));
      return next;
    });
  };

  const checkProcesses = useCallback(async () => {
    try {
      const info = await invokeBackend<CodexProcessInfo>("check_codex_processes");
      setProcessInfo((prev) => {
        if (
          prev &&
          prev.can_switch === info.can_switch &&
          prev.count === info.count &&
          prev.background_count === info.background_count &&
          prev.pids.length === info.pids.length &&
          prev.pids.every((pid, index) => pid === info.pids[index])
        ) {
          return prev;
        }
        return info;
      });
      return info;
    } catch (err) {
      console.error("Failed to check processes:", err);
      return null;
    }
  }, []);

  // Check processes on mount and periodically
  useEffect(() => {
    checkProcesses();
    const interval = setInterval(checkProcesses, 5000);
    return () => clearInterval(interval);
  }, [checkProcesses]);

  // Load masked accounts from storage on mount
  useEffect(() => {
    loadMaskedAccountIds().then((ids) => {
      if (ids.length > 0) {
        setMaskedAccounts(new Set(ids));
      }
    });
  }, [loadMaskedAccountIds]);

  useEffect(() => {
    if (!isActionsMenuOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (!actionsMenuRef.current) return;
      if (!actionsMenuRef.current.contains(event.target as Node)) {
        setIsActionsMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isActionsMenuOpen]);

  useEffect(() => {
    if (!isNavMenuOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (!navMenuRef.current) return;
      if (!navMenuRef.current.contains(event.target as Node)) {
        setIsNavMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isNavMenuOpen]);

  useEffect(() => {
    applyTheme(themeMode);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, themeMode);
    } catch {
      // Ignore storage errors; theme still works for current session.
    }

    if (isTauriRuntime()) {
      void import("@tauri-apps/api/event")
        .then(({ emit }) => emit(THEME_CHANGED_EVENT, themeMode))
        .catch((err) => console.error("Failed to sync tray theme:", err));
    }
  }, [themeMode]);

  useEffect(() => {
    if (!isTauriRuntime() || isMacOs) return;

    const appWindow = getTauriWindow();
    if (!appWindow) return;

    let unlisten: (() => void) | undefined;

    const syncMaximizedState = async () => {
      try {
        setIsWindowMaximized(await appWindow.isMaximized());
      } catch (err) {
        console.error("Failed to read window state:", err);
      }
    };

    void syncMaximizedState();

    appWindow
      .onResized(() => {
        void syncMaximizedState();
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch((err) => {
        console.error("Failed to watch window resize:", err);
      });

    return () => {
      unlisten?.();
    };
  }, []);

  const handleSwitch = async (accountId: string) => {
    if (autoSwitcher.switching.current || forceCloseInFlightRef.current) return;
    autoSwitcher.cancelCheck();
    try {
      setSwitchingId(accountId);
      const latestProcessInfo = await checkProcesses();
      if (!latestProcessInfo) {
        showWarmupToast("无法检查正在运行的 Codex 进程，请重试。", true);
        return;
      }
      if (!latestProcessInfo.can_switch) {
        setPendingSwitchAccountId(accountId);
        setForceCloseConfirmOpen(true);
        return;
      }

      await switchAccount(accountId);
    } catch (err) {
      console.error("Failed to switch account:", err);
      const latestProcessInfo = await checkProcesses();
      if (latestProcessInfo && !latestProcessInfo.can_switch) {
        setPendingSwitchAccountId(accountId);
        setForceCloseConfirmOpen(true);
      } else {
        showWarmupToast(`切换失败：${formatWarmupError(err)}`, true);
      }
    } finally {
      setSwitchingId(null);
    }
  };

  const handleDelete = async (accountId: string) => {
    if (deleteConfirmId !== accountId) {
      setDeleteConfirmId(accountId);
      setTimeout(() => setDeleteConfirmId(null), 3000);
      return;
    }

    try {
      await deleteAccount(accountId);
      setDeleteConfirmId(null);
    } catch (err) {
      console.error("Failed to delete account:", err);
    }
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    setRefreshSuccess(false);
    try {
      await refreshUsage(undefined, { refreshMetadata: true });
      setRefreshSuccess(true);
      setTimeout(() => setRefreshSuccess(false), 2000);
    } finally {
      setIsRefreshing(false);
    }
  };

  const showWarmupToast = useCallback((message: string, isError = false) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setWarmupToast({ message, isError });
    toastTimerRef.current = setTimeout(() => setWarmupToast(null), isError ? 10000 : 2500);
  }, []);

  const formatWarmupError = useCallback((err: unknown) => {
    if (!err) return "未知错误";
    if (err instanceof Error && err.message) return err.message;
    if (typeof err === "string") return err;
    try {
      return JSON.stringify(err);
    } catch {
      return "未知错误";
    }
  }, []);

  const markSuccessfulWarmup = useCallback(
    (accountId: string, timestamp = Date.now(), window?: AutoWarmupWindow) => {
      delete autoWarmupRetryAfterRef.current[accountId];
      setAutoWarmupLedger((prev) => ({
        ...prev,
        [accountId]: {
          lastSuccessfulWarmupAt: timestamp,
          ...(window
            ? {
                lastAutoWindowKey: getAutoWarmupWindowKey(window),
                lastAutoWindowKind: window.kind,
              }
            : {}),
        },
      }));
    },
    []
  );

  const {
    forceCloseConfirmOpen,
    setForceCloseConfirmOpen,
    isForceClosingCodex: isKillingCodex,
    closeCodexProcesses,
  } = useForceCloseCodexProcesses({
    processCount: processInfo?.count ?? 0,
    checkProcesses,
    showToast: showWarmupToast,
    formatError: formatWarmupError,
  });
  const isForceClosingCodex = isKillingCodex || isCompletingForceClose;
  const desktopReopen = useDesktopReopen(forceCloseConfirmOpen);
  const codexClose = useCodexClosePreference(forceCloseConfirmOpen);
  const claudeReopen = useDesktopReopen(
    providerCloseOpen,
    CLAUDE_REOPEN_STORAGE_KEY,
    !isLinux,
    desktopReopen.preference
  );
  const claudeClose = useCodexClosePreference(
    providerCloseOpen,
    CLAUDE_CLOSE_PREFERENCE_STORAGE_KEY,
    codexClose.preference
  );
  const antigravityClose = useCodexClosePreference(
    antigravityCloseOpen,
    ANTIGRAVITY_CLOSE_PREFERENCE_STORAGE_KEY,
    codexClose.preference,
    true
  );
  const savePreference = (save: () => void) => {
    try {
      save();
    } catch (err) {
      showWarmupToast(`无法保存偏好设置：${formatWarmupError(err)}`, true);
    }
  };

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let unlistenAutoWarmup: (() => void) | undefined;
    let unlistenCloseBehavior: (() => void) | undefined;

    void (async () => {
      if (!isTauriRuntime()) return;
      const { listen } = await import("@tauri-apps/api/event");
      unlisten = await listen<SwitchAccountBlockedPayload>(
        SWITCH_ACCOUNT_BLOCKED_EVENT,
        async (event) => {
          const provider = event.payload?.provider;
          if (
            provider
              ? providerSwitchInFlightRef.current
              : forceCloseInFlightRef.current || autoSwitcher.switching.current
          ) {
            showWarmupToast("已有账号切换正在进行，请等其完成后再试。", true);
            return;
          }
          if (provider) {
            setActiveProvider(provider);
            setProviderPendingSwitchId(event.payload.accountId ?? null);
            setProviderCloseOpen(true);
            return;
          }
          autoSwitcher.cancelCheck();
          const latestProcessInfo = await checkProcesses();
          const accountId = event.payload?.accountId;

          if (accountId && latestProcessInfo && !latestProcessInfo.can_switch) {
            setPendingSwitchAccountId(accountId);
            setForceCloseConfirmOpen(true);
            return;
          }

          if (accountId && latestProcessInfo?.can_switch) {
            try {
              setSwitchingId(accountId);
              await switchAccount(accountId);
              setPendingSwitchAccountId(null);
              showWarmupToast("已从托盘切换账号。");
            } catch (err) {
              console.error("Failed to retry tray account switch:", err);
              showWarmupToast(`切换失败：${formatWarmupError(err)}`, true);
            } finally {
              setSwitchingId(null);
            }
            return;
          }

          showWarmupToast(
            event.payload?.error || "账号切换被阻止。",
            true
          );
        }
      );
      unlistenAutoWarmup = await listen<boolean>(
        AUTO_WARMUP_ALL_CHANGED_EVENT,
        ({ payload }) => {
          if (typeof payload === "boolean") {
            setAutoWarmupAllEnabled(payload);
          }
        }
      );
      unlistenCloseBehavior = await listen<CloseBehaviorRequestedPayload>(
        CLOSE_BEHAVIOR_REQUESTED_EVENT,
        ({ payload }) => {
          const requestId = payload?.requestId;
          if (typeof requestId === "number") {
            void invokeBackend("ack_close_behavior_prompt", { requestId });
          }
          setCloseBehaviorDontAskAgain(false);
          setCloseBehaviorPromptOpen(true);
        }
      );
    })();

    return () => {
      unlisten?.();
      unlistenAutoWarmup?.();
      unlistenCloseBehavior?.();
    };
  }, [checkProcesses, formatWarmupError, setForceCloseConfirmOpen, showWarmupToast, switchAccount]);

  const handleCloseBehaviorChoice = useCallback(
    async (mode: DockDisplayMode) => {
      try {
        setIsCompletingCloseBehavior(true);
        await invokeBackend("complete_close_behavior", {
          mode,
          dontAskAgain: closeBehaviorDontAskAgain,
        });
        setCloseBehaviorPromptOpen(false);
      } catch (err) {
        console.error("Failed to complete close behavior:", err);
        showWarmupToast(`关闭失败：${formatWarmupError(err)}`, true);
      } finally {
        setIsCompletingCloseBehavior(false);
      }
    },
    [closeBehaviorDontAskAgain, formatWarmupError, showWarmupToast]
  );

  const saveAutoResumeSessions = (enabled: boolean) => {
    try {
      writeAutoResumeSessions(enabled);
      setAutoResumeSessions(enabled);
    } catch (err) {
      showWarmupToast(`无法保存自动恢复偏好设置：${formatWarmupError(err)}`, true);
    }
  };

  const handleForceCloseConfirm = async () => {
    if (forceCloseInFlightRef.current || desktopReopen.checking) return;
    forceCloseInFlightRef.current = true;
    const accountId = pendingSwitchAccountId;
    const shouldReopen = desktopReopen.available && desktopReopen.reopen;
    let preparedRecoveryCount = 0;
    let reopened = false;
    let closeStarted = false;
    setIsCompletingForceClose(true);
    try {
      if (accountId && autoResumeSessions && shouldReopen) {
        preparedRecoveryCount = await invokeBackend<number>("prepare_codex_session_recovery");
      }
      try {
        desktopReopen.rememberSelection();
      } catch (err) {
        showWarmupToast(`无法保存偏好设置：${formatWarmupError(err)}`, true);
      }
      try {
        codexClose.rememberSelection();
      } catch (err) {
        showWarmupToast(`无法保存关闭偏好设置：${formatWarmupError(err)}`, true);
      }
      closeStarted = true;
      const result = await closeCodexProcesses(shouldReopen, codexClose.forceClose);
      if (!result?.processInfo?.can_switch) {
        if (preparedRecoveryCount > 0) {
          await invokeBackend("cancel_codex_session_recovery").catch(() => undefined);
        }
        return;
      }

      await finishForceClose(
        { canSwitch: true, reopenToken: result.reopenToken },
        accountId ? async () => {
          setSwitchingId(accountId);
          await switchAccount(accountId);
          showWarmupToast(`${codexClose.forceClose ? "已强制关闭" : "已关闭"} Codex 并切换账号。`);
        } : null,
        async (token) => {
          try {
            await invokeBackend("reopen_closed_codex_desktop", {
              ...desktopReopenArgs(token),
              recoverGoals: preparedRecoveryCount > 0,
              expectedAccountId: accountId,
            });
            reopened = true;
            showWarmupToast(accountId ? "账号已切换，Codex 桌面版已重新打开。" : "Codex 桌面版已重新打开。");
          } catch (err) {
            showWarmupToast(`Codex 已关闭${accountId ? "且账号已切换" : ""}，但重新打开失败：${formatWarmupError(err)}`, true);
          }
        },
      );
      const recoveryCount = preparedRecoveryCount;
      preparedRecoveryCount = 0;
      await finishSessionRecovery({
        preparedCount: recoveryCount,
        reopened,
        enabled: autoResumeSessions,
        hasAccountSwitch: !!accountId,
        invoke: invokeBackend,
        onStateChange: setRecoveryState,
        formatError: formatWarmupError,
      });
      if (shouldReopen && !result.reopenToken) {
        showWarmupToast("无法确定要重新打开的已关闭桌面应用，请手动打开 Codex。", true);
      }
    } catch (err) {
      if (preparedRecoveryCount > 0) {
        await invokeBackend("cancel_codex_session_recovery").catch(() => undefined);
      }
      // The target is cleared below, so an open dialog would only close Codex.
      setForceCloseConfirmOpen(false);
      console.error("Failed to close Codex and switch account:", err);
      showWarmupToast(closeStarted
        ? `关闭 Codex 后切换失败：${formatWarmupError(err)}`
        : `无法检查正在进行的对话，因此 Codex 保持打开且未切换账号：${formatWarmupError(err)}`, true);
    } finally {
      setPendingSwitchAccountId(null);
      setSwitchingId(null);
      setIsCompletingForceClose(false);
      forceCloseInFlightRef.current = false;
      void checkProcesses();
    }
  };

  const autoSwitcher = useQuotaAutoSwitch({
    enabled: autoSwitchEnabled,
    blocked: () => forceCloseInFlightRef.current || switchingId !== null || forceCloseConfirmOpen || isSettingsOpen || isAddModalOpen || reloginAccount !== null || loading,
    switchAccount: async (target, sourceId, reopen) => {
      if (reopen) {
        if (forceCloseInFlightRef.current) throw new Error("已有其他关闭或切换正在进行");
        forceCloseInFlightRef.current = true;
        setIsCompletingForceClose(true);
        try {
          await runAutomaticDesktopSwitch({
            accountId: target.id,
            sourceId,
            forceClose: codexClose.preference === "force",
            autoResumeSessions,
            isAutoSwitchEnabled: () => autoSwitchEnabledRef.current,
            invoke: invokeBackend,
            closeProcesses: closeCodexProcesses,
            switchAccount: async (accountId, expectedActiveId) => {
              setSwitchingId(accountId);
              await switchAccount(accountId, expectedActiveId);
            },
            onRecoveryStateChange: setRecoveryState,
            showToast: showWarmupToast,
            formatError: formatWarmupError,
          });
        } finally {
          setSwitchingId(null);
          setIsCompletingForceClose(false);
          forceCloseInFlightRef.current = false;
          void checkProcesses();
        }
      } else {
        setSwitchingId(target.id);
        try {
          const current = await invokeBackend<AccountInfo | null>("get_live_active_account_info");
          if (current?.id !== sourceId) throw new Error("切换前当前账号已发生变化");
          if (!autoSwitchEnabledRef.current) throw new Error("自动切换已关闭");
          await switchAccount(target.id, sourceId);
        } finally { setSwitchingId(null); }
      }
    },
  });

  const saveAutoSwitchEnabled = (enabled: boolean) => {
    try {
      window.localStorage.setItem(AUTO_SWITCH_STORAGE_KEY, String(enabled));
      autoSwitchEnabledRef.current = enabled;
      setAutoSwitchEnabled(enabled);
    } catch (error) {
      showWarmupToast(`无法保存自动切换偏好设置：${formatWarmupError(error)}`, true);
    }
  };

  const handleWarmupAccount = async (accountId: string, accountName: string) => {
    try {
      setWarmingUpId(accountId);
      await warmupAccount(accountId);
      markSuccessfulWarmup(accountId);
      showWarmupToast(`已为 ${accountName} 发送预热`);
    } catch (err) {
      console.error("Failed to warm up account:", err);
      showWarmupToast(
        `为 ${accountName} 预热失败：${formatWarmupError(err)}`,
        true
      );
    } finally {
      setWarmingUpId(null);
    }
  };

  const handleProviderWarmupAll = async () => {
    setProviderWarmingAll(true);
    try {
      const summary = await providerState.warmupAllAccounts();
      if (summary.total_accounts === 0) {
        showWarmupToast("没有可预热的账号", true);
      } else if (summary.failed_account_ids.length === 0) {
        showWarmupToast(
          summary.warmed_accounts === 0
            ? `未发送任何预热${describeDetails(summary)}`
            : `已为 ${summary.warmed_accounts} 个账号发送预热${describeDetails(summary)}`,
          summary.unconfirmed_accounts > 0
        );
      } else {
        showWarmupToast(
          `已预热 ${summary.warmed_accounts}/${summary.total_accounts}，失败：${summary.failed_account_ids.length}${describeDetails(summary)}`,
          true
        );
      }
    } catch (err) {
      showWarmupToast(`全部预热失败：${formatWarmupError(err)}`, true);
    } finally {
      setProviderWarmingAll(false);
    }
  };

  const refreshProviderUsage = providerState.refreshUsage;
  const warmUpClaudeOnTime = useCallback(async () => {
    try {
      const summary = await invokeBackend<ProviderWarmupSummary>("provider_warmup_all_accounts", {
        provider: "claude",
      });
      if (summary.warmed_accounts && activeExternalProvider === "claude") void refreshProviderUsage();
      if (summary.total_accounts === 0) return;
      const failed = summary.failed_account_ids.length;
      showWarmupToast(
        `Claude 定时预热：${summary.warmed_accounts} 个成功${failed ? `，${failed} 个失败` : ""}${describeDetails(summary)}`,
        failed > 0 || summary.unconfirmed_accounts > 0
      );
    } catch (err) {
      console.error("Timed Claude warm-up failed:", err);
      showWarmupToast("Claude 定时预热失败", true);
    }
  }, [activeExternalProvider, refreshProviderUsage, showWarmupToast]);
  const changeClaudeAuto = (next: { enabledAll?: boolean; accountIds?: string[] }) =>
    claudeAuto
      .change(next)
      .catch((err) =>
        showWarmupToast(`无法更改自动预热设置：${formatWarmupError(err)}`, true)
      );
  const refreshProviderAccount = providerState.refreshSingleUsage;
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      const stop = await listen<ProviderAutoWarmupFinishedPayload>(
        PROVIDER_AUTO_WARMUP_FINISHED_EVENT,
        ({ payload }) => {
          const name = readProviderMaskedIds().has(payload.accountId)
            ? "隐藏账号"
            : payload.accountName;
          if (payload.error) {
            showWarmupToast(
              `为 ${name} 自动预热失败：${payload.error}`,
              true
            );
            return;
          }
          const isUnconfirmed = payload.outcome === "unconfirmed";
          showWarmupToast(
            `已为 ${name} 发送自动 5 小时预热${isUnconfirmed ? "，但窗口未确认" : ""}`,
            isUnconfirmed
          );
          if (activeExternalProvider === payload.provider) {
            void refreshProviderAccount(payload.accountId).catch(() => {});
          }
        }
      );
      if (disposed) stop();
      else unlisten = stop;
    })().catch((err) => console.error("Failed to listen for Claude auto warm-ups:", err));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [activeExternalProvider, refreshProviderAccount, showWarmupToast]);
  const claudeTimer = useProviderTimedWarmup("claude", warmUpClaudeOnTime);
  const antigravity = useAntigravity(isAntigravity, !isLinux, showWarmupToast);

  const handleWarmupAll = async () => {
    try {
      setIsWarmingAll(true);
      const summary = await warmupAllAccounts();
      if (summary.total_accounts === 0) {
        showWarmupToast("没有可预热的账号", true);
        return;
      }

      const warmedAt = Date.now();
      const failedAccountIds = new Set(summary.failed_account_ids);
      accounts.forEach((account) => {
        if (!failedAccountIds.has(account.id)) {
          markSuccessfulWarmup(account.id, warmedAt);
        }
      });

      if (summary.failed_account_ids.length === 0) {
        showWarmupToast(
          `已为全部 ${summary.warmed_accounts} 个账号发送预热`
        );
      } else {
        showWarmupToast(
          `已预热 ${summary.warmed_accounts}/${summary.total_accounts}，失败：${summary.failed_account_ids.length}`,
          true
        );
      }
    } catch (err) {
      console.error("Failed to warm up all accounts:", err);
      showWarmupToast(`全部预热失败：${formatWarmupError(err)}`, true);
    } finally {
      setIsWarmingAll(false);
    }
  };

  const toggleAutoWarmupAccount = (accountId: string) => {
    setAutoWarmupAccountIds((prev) => {
      const next = new Set(prev);
      if (next.has(accountId)) {
        next.delete(accountId);
      } else {
        next.add(accountId);
      }
      return next;
    });
  };

  const getDueAutoWarmupForAccount = useCallback(
    (accountId: string, usage: UsageInfo | undefined) => {
      return getDueAutoWarmupWindow(usage, autoWarmupLedgerRef.current[accountId]);
    },
    []
  );

  const formatWindowDuration = (minutes: number | null | undefined): string => {
    if (!minutes || minutes <= 0) return "";
    if (minutes < 24 * 60) {
      return `${Math.ceil(minutes / 60)} 小时`;
    }
    return `${Math.ceil(minutes / (24 * 60))} 天`;
  };

  const getAutoWarmupLabel = useCallback(
    (
      usage: UsageInfo | undefined,
      isEnabled: boolean,
      isRunning: boolean
    ) => {
      if (isRunning) return "预热中…";
      if (!isEnabled) return "关";
      if (!usage || usage.error) return "开";

      const windowKind = getAutoWarmupWindowKind(usage);
      if (windowKind === "session" && isLimitFull(usage.secondary_used_percent)) {
        const weeklyDuration = formatWindowDuration(usage.secondary_window_minutes);
        return weeklyDuration ? `等待 ${weeklyDuration}` : "等待重置";
      }
      if (windowKind === "session") {
        return formatWindowDuration(usage.primary_window_minutes) || "5 小时";
      }
      if (windowKind === "weekly") {
        return formatWindowDuration(usage.secondary_window_minutes) || "7 天";
      }

      return "开";
    },
    []
  );

  const headerAutoWarmupLabel = useMemo(() => {
    if (autoWarmupRunningIds.size > 0) return "自动预热中…";
    return autoWarmupAllEnabled || autoWarmupAccountIds.size > 0
      ? "自动：开"
      : "自动：关";
  }, [autoWarmupAccountIds.size, autoWarmupAllEnabled, autoWarmupRunningIds]);

  const timedWarmupTargetsReady = useMemo(
    () =>
      accounts.length > 0 &&
      accounts.every((account) => account.usage && !account.usageLoading),
    [accounts]
  );

  const timedWarmupTargetCount = useMemo(
    () => getTimedWarmupTargets(accounts).length,
    [accounts]
  );

  const backOffAutoWarmupRetry = useCallback((accountId: string) => {
    autoWarmupRetryAfterRef.current[accountId] =
      Date.now() + AUTO_WARMUP_RETRY_BACKOFF_MS;
  }, []);

  const runAutoWarmupForAccount = useCallback(
    async (accountId: string, accountName: string) => {
      setAutoWarmupRunningIds((prev) => new Set(prev).add(accountId));

      try {
        let freshUsage: UsageInfo;
        try {
          freshUsage = await refreshSingleUsage(accountId);
        } catch (err) {
          console.error("Auto warm-up usage refresh failed:", err);
          backOffAutoWarmupRetry(accountId);
          return;
        }

        const window = getDueAutoWarmupForAccount(accountId, freshUsage);
        if (!window) return;

        await warmupAccount(accountId);
        markSuccessfulWarmup(accountId, Date.now(), window);
        const modeLabel = window.kind === "session" ? "5 小时" : "每周";
        showWarmupToast(`已发送自动${modeLabel}预热：${accountName}`);
      } catch (err) {
        console.error("Auto warm-up failed:", err);
        backOffAutoWarmupRetry(accountId);
        showWarmupToast(
          `为 ${accountName} 自动预热失败：${formatWarmupError(err)}`,
          true
        );
      } finally {
        setAutoWarmupRunningIds((prev) => {
          const next = new Set(prev);
          next.delete(accountId);
          return next;
        });
      }
    },
    [
      backOffAutoWarmupRetry,
      formatWarmupError,
      getDueAutoWarmupForAccount,
      markSuccessfulWarmup,
      refreshSingleUsage,
      showWarmupToast,
      warmupAccount,
    ]
  );

  // Mirror the native scheduler's progress (it keeps running while this
  // webview is suspended, so these events may arrive late, after a wake-up).
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      const unlistenStarted = await listen<NativeAutoWarmupStartedPayload>(
        NATIVE_AUTO_WARMUP_STARTED_EVENT,
        ({ payload }) => {
          setAutoWarmupRunningIds((prev) => new Set(prev).add(payload.accountId));
        }
      );
      const unlistenFinished = await listen<NativeAutoWarmupFinishedPayload>(
        NATIVE_AUTO_WARMUP_FINISHED_EVENT,
        ({ payload }) => {
          setAutoWarmupRunningIds((prev) => {
            const next = new Set(prev);
            next.delete(payload.accountId);
            return next;
          });

          if (payload.error) {
            showWarmupToast(
              `为 ${payload.accountName} 自动预热失败：${payload.error}`,
              true
            );
            return;
          }

          const entry = payload.entry;
          if (entry) {
            setAutoWarmupLedger((prev) => ({ ...prev, [payload.accountId]: entry }));
          }
          const modeLabel = payload.kind === "session" ? "5 小时" : "每周";
          showWarmupToast(`已发送自动${modeLabel}预热：${payload.accountName}`);
          void refreshSingleUsage(payload.accountId).catch(() => {});
        }
      );

      if (disposed) {
        unlistenStarted();
        unlistenFinished();
      } else {
        unlisteners.push(unlistenStarted, unlistenFinished);
      }
    })();

    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [refreshSingleUsage, showWarmupToast]);

  useEffect(() => {
    // The desktop app hands auto warm-up to the native scheduler.
    if (isTauriRuntime()) return;
    if (!autoWarmupAllEnabled && autoWarmupAccountIds.size === 0) return;

    const checkAutoWarmup = () => {
      for (const account of accountsRef.current) {
        const autoEnabled =
          autoWarmupAllEnabled || autoWarmupAccountIdsRef.current.has(account.id);
        if (!autoEnabled || autoWarmupRunningIdsRef.current.has(account.id)) continue;

        const retryAfter = autoWarmupRetryAfterRef.current[account.id];
        if (retryAfter && Date.now() < retryAfter) continue;

        if (!getDueAutoWarmupForAccount(account.id, account.usage)) continue;

        void runAutoWarmupForAccount(account.id, account.name);
      }
    };

    checkAutoWarmup();
    const interval = window.setInterval(
      checkAutoWarmup,
      AUTO_WARMUP_CHECK_INTERVAL_MS
    );

    return () => window.clearInterval(interval);
  }, [
    autoWarmupAccountIds.size,
    autoWarmupAllEnabled,
    getDueAutoWarmupForAccount,
    runAutoWarmupForAccount,
  ]);

  const runTimedWarmup = useCallback(async () => {
    const targets = getTimedWarmupTargets(accountsRef.current);
    if (targets.length === 0) return;

    setTimedWarmupRunning(true);
    try {
      const warmedAt = Date.now();
      let warmed = 0;
      let failed = 0;
      for (const account of targets) {
        try {
          await warmupAccount(account.id);
          markSuccessfulWarmup(account.id, warmedAt);
          warmed += 1;
        } catch (err) {
          console.error("Timed warm-up failed:", err);
          failed += 1;
        }
      }

      if (failed === 0) {
        showWarmupToast(
          `已为 ${warmed} 个账号发送定时预热`
        );
      } else {
        showWarmupToast(`定时预热：${warmed} 个成功，${failed} 个失败`, true);
      }
    } finally {
      setTimedWarmupRunning(false);
    }
  }, [markSuccessfulWarmup, showWarmupToast, warmupAccount]);

  useEffect(() => {
    if (!timedWarmupEnabled || timedWarmupTimes.length === 0) return;

    const checkTimedWarmup = () => {
      if (timedWarmupRunningRef.current) return;

      const now = new Date();
      const todayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
      const currentTime = `${String(now.getHours()).padStart(2, "0")}:${String(
        now.getMinutes()
      ).padStart(2, "0")}`;

      // Only fire during the scheduled minute itself; a missed time (e.g. while
      // asleep) is skipped rather than warmed late at the wrong moment.
      if (!timedWarmupTimes.includes(currentTime)) return;
      if (timedWarmupLastFireRef.current[currentTime] === todayKey) return;
      if (!timedWarmupTargetsReady || timedWarmupTargetCount === 0) return;

      // Mark before running so a slow warm-up can't double-fire on the next tick.
      timedWarmupLastFireRef.current[currentTime] = todayKey;
      try {
        window.localStorage.setItem(
          TIMED_WARMUP_LEDGER_STORAGE_KEY,
          JSON.stringify(timedWarmupLastFireRef.current)
        );
      } catch {
        // Ignore storage errors; timed warm-up still works for the current session.
      }
      void runTimedWarmup();
    };

    checkTimedWarmup();
    const interval = window.setInterval(
      checkTimedWarmup,
      AUTO_WARMUP_CHECK_INTERVAL_MS
    );

    return () => window.clearInterval(interval);
  }, [
    timedWarmupEnabled,
    timedWarmupTimes,
    timedWarmupTargetsReady,
    timedWarmupTargetCount,
    runTimedWarmup,
  ]);

  const handleExportSlimText = async () => {
    setConfigModalMode("slim_export");
    setConfigModalError(null);
    setConfigPayload("");
    setConfigCopied(false);
    setIsConfigModalOpen(true);

    try {
      setIsExportingSlim(true);
      const payload = await exportAccountsSlimText();
      setConfigPayload(payload);
      showWarmupToast(`精简文本已导出（共 ${accounts.length} 个账号）。`);
    } catch (err) {
      console.error("Failed to export slim text:", err);
      const message = err instanceof Error ? err.message : String(err);
      setConfigModalError(message);
      showWarmupToast("精简文本导出失败", true);
    } finally {
      setIsExportingSlim(false);
    }
  };

  const openImportSlimTextModal = () => {
    setConfigModalMode("slim_import");
    setConfigModalError(null);
    setConfigPayload("");
    setConfigCopied(false);
    setIsConfigModalOpen(true);
  };

  const handleImportSlimText = async () => {
    if (!configPayload.trim()) {
      setConfigModalError("请先粘贴精简文本字符串。");
      return;
    }

    try {
      setIsImportingSlim(true);
      setConfigModalError(null);
      const summary = await importAccountsSlimText(configPayload);
      setMaskedAccounts(new Set());
      setIsConfigModalOpen(false);
      showWarmupToast(
        `已导入 ${summary.imported_count} 个，跳过 ${summary.skipped_count} 个（共 ${summary.total_in_payload} 个）`
      );
    } catch (err) {
      console.error("Failed to import slim text:", err);
      const message = err instanceof Error ? err.message : String(err);
      setConfigModalError(message);
      showWarmupToast("精简文本导入失败", true);
    } finally {
      setIsImportingSlim(false);
    }
  };

  const handleExportFullFile = async () => {
    try {
      setIsExportingFull(true);
      const exported = await exportFullBackupFile();
      if (!exported) return;
      showWarmupToast("完整加密文件已导出。");
    } catch (err) {
      console.error("Failed to export full encrypted file:", err);
      showWarmupToast("完整文件导出失败", true);
    } finally {
      setIsExportingFull(false);
    }
  };

  const handleImportFullFile = async () => {
    try {
      setIsImportingFull(true);
      const summary = await importFullBackupFile();
      if (!summary) return;
      const accountList = await loadAccounts();
      await refreshUsage(accountList);
      const maskedIds = await loadMaskedAccountIds();
      setMaskedAccounts(new Set(maskedIds));
      showWarmupToast(
        `已导入 ${summary.imported_count} 个，跳过 ${summary.skipped_count} 个（共 ${summary.total_in_payload} 个）`
      );
    } catch (err) {
      console.error("Failed to import full encrypted file:", err);
      showWarmupToast("完整文件导入失败", true);
    } finally {
      setIsImportingFull(false);
    }
  };

  const handleOpenCodexApp = async () => {
    try {
      setIsOpeningCodex(true);
      await invokeBackend("open_codex_app");
      showWarmupToast("Codex 应用已打开。");
      setTimeout(() => {
        void checkProcesses();
      }, 1500);
    } catch (err) {
      console.error("Failed to open Codex app:", err);
      showWarmupToast(`打开 Codex 失败：${formatWarmupError(err)}`, true);
    } finally {
      setIsOpeningCodex(false);
    }
  };

  const handleOpenProviderApp = async () => {
    setProviderOpeningApp(true);
    try {
      await providerState.openApp();
      showWarmupToast("Claude 应用已打开。");
    } catch (err) {
      showWarmupToast(`打开 Claude 失败：${formatWarmupError(err)}`, true);
    } finally {
      setProviderOpeningApp(false);
    }
  };

  const handleOpenAntigravity = async () => {
    setAntigravityOpening(true);
    try {
      await invokeBackend("antigravity_open_app");
      showWarmupToast("Antigravity 已打开。");
      setTimeout(() => void antigravity.checkProcesses(), 1500);
    } catch (err) {
      showWarmupToast(`打开 Antigravity 失败：${formatWarmupError(err)}`, true);
    } finally {
      setAntigravityOpening(false);
    }
  };

  const handleProviderRefresh = async () => {
    setProviderRefreshing(true);
    setRefreshSuccess(false);
    try {
      if (!(await providerState.refreshUsage())) return;
      setRefreshSuccess(true);
      setTimeout(() => setRefreshSuccess(false), 2000);
    } finally {
      setProviderRefreshing(false);
    }
  };

  const hasRunningProcesses = processInfo && processInfo.count > 0;
  const pendingSwitchAccount = useMemo(
    () => accounts.find((account) => account.id === pendingSwitchAccountId),
    [accounts, pendingSwitchAccountId]
  );

  const areAllProviderMasked =
    providerState.accounts.length > 0 &&
    providerState.accounts.every((account) => providerMaskedIds.has(account.id));
  const shownApp = isAntigravity
    ? {
        name: "Antigravity",
        count: isLinux ? undefined : antigravity.processInfo?.count,
        terminals: 0,
        onClose: () => setAntigravityCloseOpen(true),
        isCloseDisabled: false,
        canOpen: !isLinux,
        onOpen: () => void handleOpenAntigravity(),
        isOpening: antigravityOpening,
        isOpenDisabled: antigravityOpening,
        allMasked: providerMaskedIds.has("antigravity"),
        onToggleMaskAll: () => setProviderMaskedIds((prev) => toggleAllMasks(prev, ["antigravity"])),
        onRefresh: antigravity.readQuota,
        isRefreshing: antigravity.running === "quota",
      }
    : activeExternalProvider
    ? {
        name: "Claude",
        count: providerState.processInfo?.count,
        terminals: providerState.processInfo?.background_count ?? 0,
        onClose: () => {
          setProviderPendingSwitchId(null);
          setProviderCloseOpen(true);
        },
        isCloseDisabled: false,
        canOpen: !isLinux,
        onOpen: () => void handleOpenProviderApp(),
        isOpening: providerOpeningApp,
        isOpenDisabled: providerOpeningApp,
        allMasked: areAllProviderMasked,
        onToggleMaskAll: () =>
          setProviderMaskedIds((prev) =>
            toggleAllMasks(prev, providerState.accounts.map((account) => account.id))
          ),
        onRefresh: () => void handleProviderRefresh(),
        isRefreshing: providerRefreshing,
      }
    : {
        name: "Codex",
        count: processInfo?.count,
        terminals: 0,
        onClose: () => {
          setPendingSwitchAccountId(null);
          setForceCloseConfirmOpen(true);
        },
        isCloseDisabled: isForceClosingCodex || autoSwitcher.busy,
        canOpen: true,
        onOpen: () => void handleOpenCodexApp(),
        isOpening: isOpeningCodex,
        isOpenDisabled: isOpeningCodex || isCompletingForceClose || switchingId !== null,
        allMasked,
        onToggleMaskAll: toggleMaskAll,
        onRefresh: () => void handleRefresh(),
        isRefreshing,
      };
  const listControls = {
    searchQuery: isAccountSearchEnabled ? searchQuery : null,
    onSearchChange: (query: string) => changeListState({ searchQuery: query }),
    sort,
    onSortChange: (next: AccountSort) => changeListState({ sort: next }),
  };

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 dark:bg-gray-950 dark:text-gray-100">
      <WindowResizeBorders isMaximized={isWindowMaximized} />
      <header className="sticky top-0 z-40 border-b border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900">
        <div className="flex h-9 items-center bg-white px-3 dark:bg-gray-900">
          <div
            onMouseDown={handleTitlebarDrag}
            onDoubleClick={handleTitlebarDoubleClick}
            className={`h-full flex-1 select-none cursor-default ${isMacOs ? "ml-18 mr-2" : "mr-3"}`}
          />
          {isTauriRuntime() && !isMacOs && (
            <div className="flex items-center gap-1">
              <button
                onClick={() => {
                  void getTauriWindow()?.minimize();
                }}
                className="flex h-8 w-8 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-100"
                title="最小化"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                  <path d="M5 12h14" strokeWidth="2" strokeLinecap="round" />
                </svg>
              </button>
              <button
                onClick={() => {
                  void getTauriWindow()?.toggleMaximize();
                }}
                className="flex h-8 w-8 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-100"
                title={isWindowMaximized ? "还原" : "最大化"}
              >
                {isWindowMaximized ? (
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                    <path d="M9 9h10v10H9z" strokeWidth="2" />
                    <path d="M5 15V5h10" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                ) : (
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                    <rect x="5" y="5" width="14" height="14" strokeWidth="2" />
                  </svg>
                )}
              </button>
              <button
                onClick={() => {
                  void getTauriWindow()?.close();
                }}
                className="flex h-8 w-8 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-red-500 hover:text-white dark:text-gray-400 dark:hover:bg-red-500 dark:hover:text-white"
                title="关闭"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                  <path d="M6 6l12 12M18 6L6 18" strokeWidth="2" strokeLinecap="round" />
                </svg>
              </button>
            </div>
          )}
        </div>

        <div className="max-w-5xl mx-auto px-6 py-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_max-content] md:items-center md:gap-4">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100 tracking-tight">
                    {PROVIDER_LABELS[activeProvider]} 切换器
                  </h1>
                  {activeProvider !== "codex" && <BetaBadge />}
                  {shownApp.count !== undefined && (
                    <div className="inline-flex items-center gap-1">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs border ${shownApp.count > 0
                            ? "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-700"
                            : "bg-green-50 text-green-700 border-green-200 dark:bg-green-900/30 dark:text-green-300 dark:border-green-700"
                          }`}
                      >
                        <span
                          className={`inline-block w-1.5 h-1.5 rounded-full ${shownApp.count > 0 ? "bg-amber-500" : "bg-green-500"
                            }`}
                        ></span>
                        <span
                          title={
                            shownApp.terminals > 0
                              ? "终端中的 Claude Code 不会影响切换，也不会被关闭"
                              : undefined
                          }
                        >
                          {shownApp.count} 个 {shownApp.name} 正在运行
                          {shownApp.terminals > 0 && ` · 终端中 ${shownApp.terminals} 个`}
                        </span>
                      </span>
                      {shownApp.count > 0 && (
                        <button
                          onClick={shownApp.onClose}
                          disabled={shownApp.isCloseDisabled}
                          className="inline-flex items-center rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700 transition-colors hover:bg-red-100 disabled:opacity-50 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300 dark:hover:bg-red-900/30"
                          title={`关闭正在运行的 ${shownApp.name} 进程`}
                        >
                          关闭
                        </button>
                      )}
                    </div>
                  )}
                  {isTauriRuntime() && shownApp.count === 0 && shownApp.canOpen && (
                    <button
                      onClick={shownApp.onOpen}
                      disabled={shownApp.isOpenDisabled}
                      className="inline-flex items-center rounded-md border border-green-200 bg-green-50 px-2 py-0.5 text-xs font-medium text-green-700 transition-colors hover:bg-green-100 disabled:opacity-50 dark:border-green-800 dark:bg-green-900/20 dark:text-green-300 dark:hover:bg-green-900/30"
                      title={`打开 ${shownApp.name} 应用`}
                    >
                      {shownApp.isOpening ? "正在打开…" : `打开 ${shownApp.name}`}
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0 md:ml-4 md:w-max md:flex-nowrap md:justify-end">
              <button
                onClick={shownApp.onToggleMaskAll}
                className="flex h-10 w-10 items-center justify-center rounded-lg bg-gray-100 text-gray-700 transition-colors hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700 shrink-0"
                title={shownApp.allMasked ? "显示所有账号名称和邮箱" : "隐藏所有账号名称和邮箱"}
              >
                <MaskIcon masked={shownApp.allMasked} />
              </button>
              <button
                onClick={shownApp.onRefresh}
                disabled={shownApp.isRefreshing || (isAntigravity && (!antigravity.isInstalled || antigravity.running !== null))}
                className="flex h-10 w-10 items-center justify-center rounded-lg bg-gray-100 text-gray-700 transition-colors hover:bg-gray-200 disabled:opacity-50 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700 shrink-0"
                title={shownApp.isRefreshing ? "正在刷新全部用量" : "刷新全部用量"}
              >
                <span className={shownApp.isRefreshing ? "animate-spin inline-block" : ""}>↻</span>
              </button>
              {isAccountSearchEnabled && (
                <button
                  onClick={() => changeListState({ searchQuery: searchQuery === null ? "" : null })}
                  className={`flex h-10 w-10 items-center justify-center rounded-lg transition-colors shrink-0 ${
                    searchQuery !== null
                      ? "bg-gray-900 text-white hover:bg-gray-800 dark:bg-black dark:text-white dark:hover:bg-neutral-900"
                      : "bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
                  }`}
                  title={searchQuery !== null ? "隐藏账号搜索" : "搜索账号"}
                >
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="11" cy="11" r="7" />
                    <path d="m20 20-3.5-3.5" strokeLinecap="round" />
                  </svg>
                </button>
              )}

              <div className="relative" ref={navMenuRef}>
                <button
                  onClick={() => {
                    setIsNavMenuOpen((prev) => !prev);
                  }}
                  className={`flex h-10 w-10 items-center justify-center rounded-lg transition-colors shrink-0 ${
                    isNavMenuOpen
                      ? "bg-gray-900 text-white hover:bg-gray-800 dark:bg-black dark:text-white dark:hover:bg-neutral-900"
                      : "bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
                  }`}
                  title="菜单"
                >
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                    <circle cx="12" cy="5" r="1.6" />
                    <circle cx="12" cy="12" r="1.6" />
                    <circle cx="12" cy="19" r="1.6" />
                  </svg>
                </button>
                {isNavMenuOpen && (
                  <div className="absolute right-0 z-50 mt-2 w-64 rounded-xl border border-gray-200 bg-white p-2 text-gray-700 shadow-xl dark:border-neutral-800 dark:bg-black dark:text-white">
                    <button
                      onClick={() => {
                        setIsNavMenuOpen(false);
                        setIsSettingsOpen(true);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-gray-100 dark:text-white dark:hover:bg-neutral-900"
                    >
                      设置
                    </button>
                    <button
                      onClick={() => {
                        setIsNavMenuOpen(false);
                        setThemeMode((prev) => (prev === "dark" ? "light" : "dark"));
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-gray-100 dark:text-white dark:hover:bg-neutral-900"
                    >
                      <span>外观</span>
                      <span className="text-[11px] text-gray-400 dark:text-gray-500">
                        {themeMode === "dark" ? "☾ 深色" : "☀ 浅色"}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Provider Switcher Tabs */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3 dark:border-gray-800">
            <div className="flex items-center gap-1.5">
            {/* The browser version only serves Codex */}
            {isTauriRuntime() && PROVIDER_TABS.map((tab) => {
              const isSelected = activeProvider === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => pickTab(tab)}
                  className={`rounded-lg px-3.5 py-1.5 text-sm font-medium transition-colors ${
                    isSelected
                      ? "bg-gray-900 text-white shadow-sm dark:bg-gray-100 dark:text-gray-900"
                      : "text-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-100"
                  }`}
                >
                  {PROVIDER_LABELS[tab]}
                </button>
              );
            })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {activeExternalProvider ? (
                <WarmupActions
                  key={activeExternalProvider}
                  warmingAll={providerWarmingAll}
                  warmupDisabled={providerState.accounts.length === 0}
                  onWarmupAll={() => void handleProviderWarmupAll()}
                  autoLabel={
                    claudeAuto.config?.enabled_all || claudeAuto.config?.account_ids.length
                      ? "自动：开"
                      : "自动：关"
                  }
                  autoEnabled={!!claudeAuto.config?.enabled_all}
                  autoDisabled={!claudeAuto.config || providerState.accounts.length === 0}
                  autoTitle="新额度窗口开启时预热每个账号"
                  onToggleAuto={() =>
                    void changeClaudeAuto({ enabledAll: !claudeAuto.config?.enabled_all })
                  }
                  timerEnabled={claudeTimer.enabled}
                  timerRunning={claudeTimer.running}
                  timerTimes={claudeTimer.times}
                  onTimerEnabledChange={claudeTimer.setEnabled}
                  onTimerTimesChange={claudeTimer.setTimes}
                />
              ) : isAntigravity ? antigravity.isInstalled && (
                <WarmupActions
                  key="antigravity"
                  isSingle
                  warmingAll={antigravity.running === "warmup"}
                  warmupDisabled={antigravity.running !== null || !antigravity.quota?.email}
                  onWarmupAll={antigravity.warmUp}
                  autoLabel={antigravity.auto?.enabled ? "自动：开" : "自动：关"}
                  autoEnabled={!!antigravity.auto?.enabled}
                  autoDisabled={!antigravity.canToggleAuto}
                  autoTitle="新额度窗口开启时预热"
                  onToggleAuto={antigravity.toggleAuto}
                  timerEnabled={antigravity.timer.enabled}
                  timerRunning={antigravity.timer.running}
                  timerTimes={antigravity.timer.times}
                  onTimerEnabledChange={antigravity.timer.setEnabled}
                  onTimerTimesChange={antigravity.timer.setTimes}
                />
              ) : (
                <WarmupActions
                  key="codex"
                  warmingAll={isWarmingAll}
                  warmupDisabled={accounts.length === 0}
                  onWarmupAll={() => void handleWarmupAll()}
                  autoLabel={headerAutoWarmupLabel}
                  autoEnabled={autoWarmupAllEnabled}
                  autoDisabled={accounts.length === 0}
                  autoTitle="新额度窗口开启时预热每个账号"
                  onToggleAuto={() => setAutoWarmupAllEnabled((prev) => !prev)}
                  timerEnabled={timedWarmupEnabled}
                  timerRunning={timedWarmupRunning}
                  timerTimes={timedWarmupTimes}
                  onTimerEnabledChange={setTimedWarmupEnabled}
                  onTimerTimesChange={setTimedWarmupTimes}
                />
              )}
              {!isAntigravity && <div className="relative" ref={actionsMenuRef}>
                <button
                  onClick={() => setIsActionsMenuOpen((prev) => !prev)}
                  className="h-9 px-4 text-sm font-medium rounded-lg bg-gray-900 text-white transition-colors hover:bg-gray-800 dark:bg-black dark:hover:bg-neutral-900 shrink-0 whitespace-nowrap"
                >
                  账号 ▾
                </button>
                {isActionsMenuOpen && (
                  <div className="absolute right-0 z-50 mt-2 w-56 rounded-xl border border-gray-200 bg-white p-2 text-gray-700 shadow-xl dark:border-neutral-800 dark:bg-black dark:text-white">
                    <button
                      onClick={() => {
                        setIsActionsMenuOpen(false);
                        if (activeExternalProvider) setProviderAddOpen(true);
                        else setIsAddModalOpen(true);
                      }}
                      className="w-full rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-gray-100 dark:text-white dark:hover:bg-neutral-900"
                    >
                      + 添加账号
                    </button>
                    {!activeExternalProvider && (
                      <>
                        <button
                          onClick={() => {
                            setIsActionsMenuOpen(false);
                            void handleExportSlimText();
                          }}
                          disabled={isExportingSlim}
                          className="w-full rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-gray-100 disabled:opacity-50 dark:text-white dark:hover:bg-neutral-900"
                        >
                          {isExportingSlim ? "导出中…" : "导出精简文本"}
                        </button>
                        <button
                          onClick={() => {
                            setIsActionsMenuOpen(false);
                            openImportSlimTextModal();
                          }}
                          disabled={isImportingSlim}
                          className="w-full rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-gray-100 disabled:opacity-50 dark:text-white dark:hover:bg-neutral-900"
                        >
                          {isImportingSlim ? "导入中…" : "导入精简文本"}
                        </button>
                        <button
                          onClick={() => {
                            setIsActionsMenuOpen(false);
                            void handleExportFullFile();
                          }}
                          disabled={isExportingFull}
                          className="w-full rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-gray-100 disabled:opacity-50 dark:text-white dark:hover:bg-neutral-900"
                        >
                          {isExportingFull ? "导出中…" : "导出完整加密文件"}
                        </button>
                        <button
                          onClick={() => {
                            setIsActionsMenuOpen(false);
                            void handleImportFullFile();
                          }}
                          disabled={isImportingFull}
                          className="w-full rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-gray-100 disabled:opacity-50 dark:text-white dark:hover:bg-neutral-900"
                        >
                          {isImportingFull ? "导入中…" : "导入完整加密文件"}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>}
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-5xl mx-auto px-6 pt-4 pb-8">
        {isAntigravity && (
          <AntigravityTab
            antigravity={antigravity}
            isMasked={providerMaskedIds.has("antigravity")}
            onToggleMask={() => setProviderMaskedIds((prev) => toggleAllMasks(prev, ["antigravity"]))}
            isCloseOpen={antigravityCloseOpen}
            setIsCloseOpen={setAntigravityCloseOpen}
            close={antigravityClose}
            showToast={showWarmupToast}
          />
        )}
        {activeExternalProvider ? (
          <ProviderTabView
            key={activeExternalProvider}
            provider={activeExternalProvider}
            accounts={providerState.accounts}
            loading={providerState.loading}
            error={providerState.error}
            processInfo={providerState.processInfo}
            maskedIds={providerMaskedIds}
            isWarmingAll={providerWarmingAll}
            isAddOpen={providerAddOpen}
            setIsAddOpen={setProviderAddOpen}
            closeModalOpen={providerCloseOpen}
            setCloseModalOpen={setProviderCloseOpen}
            pendingSwitchId={providerPendingSwitchId}
            setPendingSwitchId={setProviderPendingSwitchId}
            switchInFlightRef={providerSwitchInFlightRef}
            onToggleMask={(id) =>
              setProviderMaskedIds((prev) => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
            onRefreshSingle={providerState.refreshSingleUsage}
            onCheckProcesses={providerState.checkProcesses}
            onKillProcesses={providerState.killProcesses}
            onOpenApp={providerState.openApp}
            onImportCurrent={providerState.importCurrent}
            onImportFile={providerState.importFromFile}
            onClearAuth={providerState.clearAuth}
            onSwitchAccount={providerState.switchAccount}
            close={claudeClose}
            reopen={claudeReopen}
            listControls={listControls}
            onDeleteAccount={providerState.deleteAccount}
            onRenameAccount={providerState.renameAccount}
            onWarmupAccount={providerState.warmupAccount}
            autoWarmup={
              claudeAuto.config
                ? {
                    isAllEnabled: claudeAuto.config.enabled_all,
                    accountIds: claudeAuto.config.account_ids,
                    getLabel: (usage, isEnabled) => getAutoWarmupLabel(usage, isEnabled, false),
                    onToggle: (id) => {
                      const ids = claudeAuto.config?.account_ids ?? [];
                      void changeClaudeAuto({
                        accountIds: ids.includes(id)
                          ? ids.filter((other) => other !== id)
                          : [...ids, id],
                      });
                    },
                  }
                : undefined
            }
            showToast={showWarmupToast}
          />
        ) : activeProvider === "codex" && (
        <>
        {autoSwitchEnabled && (
          <section aria-label="自动切换账号" className="mb-4 rounded-xl border border-gray-200 bg-white p-4 text-sm dark:border-gray-700 dark:bg-gray-900">
            <div className="flex justify-between gap-4">
              <h2 className="font-semibold">自动切换账号</h2>
              <button onClick={() => saveAutoSwitchEnabled(false)} className="underline">关闭自动切换</button>
            </div>
            <p role="status" className="mt-2 text-gray-600 dark:text-gray-300">{autoSwitcher.status}</p>
          </section>
        )}
        {recoveryState && (
          <SessionRecoveryPanel state={recoveryState} onDismiss={() => setRecoveryState(null)} />
        )}
        <AccountList
          accounts={accounts}
          activeAccount={accounts.find((account) => account.is_active)}
          loading={loading}
          error={error}
          emptyHint="添加你的第一个 Codex 账号即可开始使用"
          onAdd={() => setIsAddModalOpen(true)}
          hasExpiry
          {...listControls}
          renderCard={(account) => (
            <AccountCard
              account={account}
              onRelogin={() => setReloginAccount(account)}
              onSwitch={() => handleSwitch(account.id)}
              onWarmup={() => handleWarmupAccount(account.id, account.name)}
              onDelete={() => handleDelete(account.id)}
              onRefresh={() => refreshSingleUsage(account.id, { refreshMetadata: true })}
              onRename={(newName) => renameAccount(account.id, newName)}
              switching={switchingId === account.id}
              switchDisabled={switchingId !== null || isForceClosingCodex || autoSwitcher.busy}
              appRunning={hasRunningProcesses ?? false}
              warmingUp={
                isWarmingAll ||
                warmingUpId === account.id ||
                autoWarmupRunningIds.has(account.id)
              }
              masked={maskedAccounts.has(account.id)}
              onToggleMask={() => toggleMask(account.id)}
              autoWarmupEnabled={autoWarmupAllEnabled || autoWarmupAccountIds.has(account.id)}
              autoWarmupManagedByAll={autoWarmupAllEnabled}
              autoWarmupLabel={getAutoWarmupLabel(
                account.usage,
                autoWarmupAllEnabled || autoWarmupAccountIds.has(account.id),
                autoWarmupRunningIds.has(account.id)
              )}
              onToggleAutoWarmup={() => toggleAutoWarmupAccount(account.id)}
            />
          )}
        />
        </>
        )}
      </main>

      {/* Refresh Success Toast */}
      {refreshSuccess && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 px-4 py-3 bg-green-600 text-white rounded-lg shadow-lg text-sm flex items-center gap-2">
          <span>✓</span> 用量刷新成功
        </div>
      )}

      {/* Warm-up Toast */}
      {warmupToast && (
        <div
          className={`fixed bottom-20 left-1/2 -translate-x-1/2 px-4 py-3 rounded-lg shadow-lg text-sm ${
            warmupToast.isError
              ? "bg-red-600 text-white"
              : "bg-amber-100 text-amber-900 border border-amber-300 dark:bg-amber-900/30 dark:text-amber-200 dark:border-amber-700"
          }`}
        >
          {warmupToast.message}
        </div>
      )}

      {/* Delete Confirmation Toast */}
      {deleteConfirmId && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 px-4 py-3 bg-red-600 text-white rounded-lg shadow-lg text-sm">
          再次点击删除以确认移除
        </div>
      )}

      {isSettingsOpen && (
        <SettingsModal
          tab={activeProvider}
          codex={{ close: codexClose, reopen: desktopReopen }}
          claude={{ close: claudeClose, reopen: claudeReopen }}
          antigravityClose={antigravityClose}
          savePreference={savePreference}
          autoResumeSessions={autoResumeSessions}
          onAutoResumeSessionsChange={saveAutoResumeSessions}
          autoSwitchEnabled={autoSwitchEnabled}
          onAutoSwitchEnabledChange={saveAutoSwitchEnabled}
          onClose={() => setIsSettingsOpen(false)}
        />
      )}

      {forceCloseConfirmOpen && (
        <CloseAppDialog
          appName="Codex"
          desktopName="Codex 桌面版"
          processCount={processInfo?.count ?? 0}
          isSwitch={pendingSwitchAccount !== undefined}
          pendingName={pendingSwitchAccount?.name}
          close={codexClose}
          reopen={desktopReopen}
          isClosing={isForceClosingCodex}
          busy={isForceClosingCodex || autoSwitcher.busy}
          reopenNote="终端和 IDE 会话不会重新打开。"
          onCancel={() => {
            setPendingSwitchAccountId(null);
            setForceCloseConfirmOpen(false);
          }}
          onConfirm={() => void handleForceCloseConfirm()}
        >
          {pendingSwitchAccount && (
            <div className="space-y-2 rounded-lg bg-gray-50 dark:bg-gray-800 p-3">
              <label className="flex items-start gap-2 text-sm font-medium text-gray-900 dark:text-gray-100">
                <input
                  type="checkbox"
                  checked={autoResumeSessions}
                  onChange={(event) => saveAutoResumeSessions(event.target.checked)}
                  disabled={isCompletingForceClose || desktopReopen.checking || !desktopReopen.available || !desktopReopen.reopen}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-orange-600 disabled:opacity-50"
                />
                切换后自动恢复被中断的对话
              </label>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {desktopReopen.checking
                  ? "正在检查 Codex 桌面版能否重新打开…"
                  : !desktopReopen.available
                    ? "需要受支持的 Codex 桌面版应用才能重新打开。"
                    : !desktopReopen.reopen
                      ? "启用桌面版重新打开后才能自动恢复对话，可在设置中更改。"
                      : "继续因额度耗尽而停止的对话，以及在 macOS 和 Windows 上因重启被中断的正在进行的对话。此偏好保存在设置中。"}
              </p>
            </div>
          )}
        </CloseAppDialog>
      )}

      {closeBehaviorPromptOpen && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-2xl w-full max-w-md mx-4 shadow-xl">
            <div className="p-5 border-b border-gray-100 dark:border-gray-800">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                将 Codex Switcher 保留在 Dock 中？
              </h2>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-sm text-gray-600 dark:text-gray-300">
                关闭窗口后，Codex Switcher 可以保留在 Dock 中，也可以仅驻留在菜单栏。
              </p>
              <p className="text-sm text-gray-600 dark:text-gray-300">
                之后可随时在托盘弹窗中更改。
              </p>
              <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                <input
                  type="checkbox"
                  checked={closeBehaviorDontAskAgain}
                  onChange={(event) => setCloseBehaviorDontAskAgain(event.target.checked)}
                  className="h-4 w-4 accent-gray-900 dark:accent-gray-100"
                />
                <span>不再询问</span>
              </label>
            </div>
            <div className="flex flex-col gap-2 p-5 border-t border-gray-100 dark:border-gray-800 sm:flex-row sm:justify-end">
              <button
                onClick={() => setCloseBehaviorPromptOpen(false)}
                disabled={isCompletingCloseBehavior}
                className="px-4 py-2.5 text-sm font-medium rounded-lg bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 transition-colors disabled:opacity-50"
              >
                取消
              </button>
              <button
                onClick={() => void handleCloseBehaviorChoice("show_in_dock")}
                disabled={isCompletingCloseBehavior}
                className="px-4 py-2.5 text-sm font-medium rounded-lg bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 transition-colors disabled:opacity-50"
              >
                保留在 Dock
              </button>
              <button
                onClick={() => void handleCloseBehaviorChoice("menu_bar_only")}
                disabled={isCompletingCloseBehavior}
                className="px-4 py-2.5 text-sm font-medium rounded-lg bg-gray-900 hover:bg-gray-800 dark:bg-gray-100 dark:hover:bg-gray-200 text-white dark:text-gray-900 transition-colors disabled:opacity-50"
              >
                仅菜单栏
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Account Modal */}
      <AddAccountModal
        key={reloginAccount?.id ?? (isAddModalOpen ? "add-open" : "closed")}
        isOpen={isAddModalOpen || reloginAccount !== null}
        reloginAccount={accounts.find((account) => account.id === reloginAccount?.id) ?? reloginAccount}
        masked={reloginAccount !== null && maskedAccounts.has(reloginAccount.id)}
        onClose={() => { setIsAddModalOpen(false); setReloginAccount(null); }}
        onImportFile={importFromFile}
        onStartOAuth={startOAuthLogin}
        onCompleteOAuth={completeOAuthLogin}
        onCancelOAuth={cancelOAuthLogin}
      />

      {/* Import/Export Config Modal */}
      {isConfigModalOpen && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-2xl w-full max-w-2xl mx-4 shadow-xl">
            <div className="flex items-center justify-between p-5 border-b border-gray-100 dark:border-gray-800">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                {configModalMode === "slim_export" ? "导出精简文本" : "导入精简文本"}
              </h2>
              <button
                onClick={() => setIsConfigModalOpen(false)}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
              >
                ✕
              </button>
            </div>
            <div className="p-5 space-y-4">
              {configModalMode === "slim_import" ? (
                <p className="text-sm text-amber-700 dark:text-amber-200 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-700 rounded-lg px-3 py-2">
                  现有账号会保留，仅导入缺失的账号。
                </p>
              ) : (
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  此精简字符串包含账号密钥，请妥善保管、不要外泄。
                </p>
              )}
              <textarea
                value={configPayload}
                onChange={(e) => setConfigPayload(e.target.value)}
                readOnly={configModalMode === "slim_export"}
                placeholder={
                  configModalMode === "slim_export"
                    ? isExportingSlim
                      ? "生成中…"
                      : "导出字符串将显示在此处"
                    : "在此处粘贴配置字符串"
                }
                className="w-full h-48 px-4 py-3 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg text-sm text-gray-800 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:border-gray-400 dark:focus:border-gray-500 focus:ring-1 focus:ring-gray-400 dark:focus:ring-gray-500 font-mono"
              />
              {configModalError && (
                <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 rounded-lg text-red-600 dark:text-red-300 text-sm">
                  {configModalError}
                </div>
              )}
            </div>
            <div className="flex gap-3 p-5 border-t border-gray-100 dark:border-gray-800">
              <button
                onClick={() => setIsConfigModalOpen(false)}
                className="px-4 py-2.5 text-sm font-medium rounded-lg bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 transition-colors"
              >
                关闭
              </button>
              {configModalMode === "slim_export" ? (
                <button
                  onClick={async () => {
                    if (!configPayload) return;
                    try {
                      await navigator.clipboard.writeText(configPayload);
                      setConfigCopied(true);
                      setTimeout(() => setConfigCopied(false), 1500);
                    } catch {
                      setConfigModalError("剪贴板不可用，请手动复制。");
                    }
                  }}
                  disabled={!configPayload || isExportingSlim}
                  className="px-4 py-2.5 text-sm font-medium rounded-lg bg-gray-900 hover:bg-gray-800 dark:bg-gray-100 dark:hover:bg-gray-200 text-white dark:text-gray-900 transition-colors disabled:opacity-50"
                >
                  {configCopied ? "已复制" : "复制字符串"}
                </button>
              ) : (
                <button
                  onClick={handleImportSlimText}
                  disabled={isImportingSlim}
                  className="px-4 py-2.5 text-sm font-medium rounded-lg bg-gray-900 hover:bg-gray-800 dark:bg-gray-100 dark:hover:bg-gray-200 text-white dark:text-gray-900 transition-colors disabled:opacity-50"
                >
                  {isImportingSlim ? "导入中…" : "导入缺失账号"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      <UpdateChecker />

    </div>
  );
}

export default App;
