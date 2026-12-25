import type { ReactNode } from "react";
import type { useCodexClosePreference } from "../hooks/useCodexClosePreference";
import type { useDesktopReopen } from "../hooks/useDesktopReopen";

interface CloseAppDialogProps {
  appName: string;
  desktopName: string;
  processCount: number;
  /** The account is switched once the app is closed. */
  isSwitch: boolean;
  /** Accounts can be switched only while it is closed. */
  blocksSwitching?: boolean;
  pendingName?: string;
  close: ReturnType<typeof useCodexClosePreference>;
  /** Left out for an app that stays closed. */
  reopen?: ReturnType<typeof useDesktopReopen>;
  isClosing: boolean;
  /** Why it cannot be confirmed yet. */
  notice?: string;
  error?: string | null;
  busy: boolean;
  closeNote?: string;
  reopenNote?: string;
  onCancel: () => void;
  onConfirm: () => void;
  children?: ReactNode;
}

/** Asks before an app is closed, also to switch its account. */
export function CloseAppDialog({
  appName,
  desktopName,
  processCount,
  isSwitch,
  blocksSwitching = true,
  pendingName,
  close,
  reopen,
  isClosing,
  notice,
  error,
  busy,
  closeNote,
  reopenNote,
  onCancel,
  onConfirm,
  children,
}: CloseAppDialogProps) {
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
      <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-2xl w-full max-w-md max-h-[calc(100dvh-2rem)] flex flex-col mx-4 shadow-xl">
        <div className="p-5 border-b border-gray-100 dark:border-gray-800">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
            关闭正在运行的 {appName} 进程？
          </h2>
        </div>
        <div className="p-5 space-y-3 overflow-y-auto">
          <p className="text-sm text-gray-600 dark:text-gray-300">
            将{close.forceClose ? "强制关闭" : "正常关闭"} {processCount} 个 {appName} 进程
            {blocksSwitching && "，这些进程目前会阻止切换账号"}。
            {closeNote && ` ${closeNote}`}
          </p>
          <div className="space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-3 dark:border-gray-700 dark:bg-gray-800">
            {close.preference !== "ask" ? (
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {appName} 将被{close.forceClose ? "强制关闭" : "正常关闭"}。你可以在设置中更改。
              </p>
            ) : (
              <>
                <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                  <input type="checkbox" checked={close.forceClose} onChange={(event) => close.setForceClose(event.target.checked)} disabled={busy} className="h-4 w-4 accent-red-600" />
                  强制关闭 {appName}
                </label>
                <label className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
                  <input type="checkbox" checked={close.remember} onChange={(event) => close.setRemember(event.target.checked)} disabled={busy} className="h-4 w-4 accent-orange-600" />
                  记住此选择
                </label>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {close.forceClose
                    ? `立即停止 ${appName}。未保存的工作可能会丢失。`
                    : `让 ${appName} 正常退出，以便完成清理。`}
                </p>
              </>
            )}
          </div>
          {pendingName && (
            <p className="text-sm text-gray-600 dark:text-gray-300">
              关闭 {appName} 后，Codex Switcher 将切换到{" "}
              <span className="font-medium text-gray-900 dark:text-gray-100">
                {pendingName}
              </span>
              .
            </p>
          )}
          {reopen && <div className="space-y-2 rounded-lg bg-gray-50 dark:bg-gray-800 p-3">
            {reopen.checking ? (
              <p className="text-sm text-gray-500 dark:text-gray-400">正在检查可重新打开的桌面应用…</p>
            ) : reopen.available && reopen.preference !== "ask" ? (
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {reopen.preference === "always"
                  ? `${desktopName} 将自动重新打开。`
                  : `${desktopName} 将保持关闭。`}{" "}
                你可以在设置中更改。
              </p>
            ) : reopen.available ? (
              <>
                <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                  <input type="checkbox" checked={reopen.reopen} onChange={(event) => reopen.setReopen(event.target.checked)} disabled={busy} className="h-4 w-4 accent-orange-600" />
                  关闭后重新打开 {desktopName}
                </label>
                <label className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
                  <input type="checkbox" checked={reopen.remember} onChange={(event) => reopen.setRemember(event.target.checked)} disabled={busy} className="h-4 w-4 accent-orange-600" />
                  记住此选择
                </label>
                <p className="text-xs text-gray-500 dark:text-gray-400">之后可以在设置中更改。{reopenNote && ` ${reopenNote}`}</p>
              </>
            ) : (
              <p className="text-sm text-gray-500 dark:text-gray-400">未找到可重新打开的受支持桌面应用。将只关闭 {appName}。</p>
            )}
          </div>}
          {children}
          {notice && (
            <p role="status" className="text-sm text-gray-600 dark:text-gray-300">{notice}</p>
          )}
          {error && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-300">{error}</p>
          )}
          {close.forceClose && (
            <p className="text-sm text-red-600 dark:text-red-300">{appName} 中未保存的工作可能会丢失。</p>
          )}
        </div>
        <div className="flex shrink-0 justify-end gap-3 p-5 border-t border-gray-100 dark:border-gray-800">
          <button
            onClick={onCancel}
            disabled={busy}
            className="px-4 py-2.5 text-sm font-medium rounded-lg bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 transition-colors disabled:opacity-50"
          >
            取消
          </button>
          <button
            onClick={onConfirm}
            disabled={isClosing || reopen?.checking || notice !== undefined}
            className={`px-4 py-2.5 text-sm font-medium rounded-lg text-white transition-colors disabled:opacity-50 ${close.forceClose ? "bg-red-600 hover:bg-red-700" : "bg-orange-600 hover:bg-orange-700"}`}
          >
            {isClosing
              ? (close.forceClose ? "正在强制关闭…" : "正在关闭…")
              : isSwitch
                ? "关闭并切换账号"
                : `关闭 ${appName}`}
          </button>
        </div>
      </div>
    </div>
  );
}
