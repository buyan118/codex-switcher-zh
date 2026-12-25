import { useCallback, useEffect, useRef, useState } from "react";
import { KEEP_MINIMIZED_STORAGE_KEY, readKeepMinimized, type DesktopReopenPreference } from "../lib/desktopReopen";
import type { CodexClosePreference } from "../lib/codexClosePreference";
import type { useCodexClosePreference } from "../hooks/useCodexClosePreference";
import type { useDesktopReopen } from "../hooks/useDesktopReopen";
import { CHECK_FOR_UPDATES_EVENT } from "./UpdateChecker";
import { readCarryChats, writeCarryChats } from "../lib/claudeChats";
import { invokeBackend, isTauriRuntime } from "../lib/platform";
import { PROVIDER_LABELS, PROVIDER_TABS } from "../lib/providers";
import { hasTrayAppChoice, toggleTrayApp, type TrayTitle } from "../lib/trayTitle";
import type { DockDisplayMode, ProviderTab } from "../types";

type TrayDisplayMode = "icon_and_session" | "active_usage_text" | "hidden";
interface DisplaySettings {
  tray_display_mode: TrayDisplayMode;
  dock_display_mode: DockDisplayMode | null;
  tray_title: TrayTitle | null;
  tray_apps: ProviderTab[];
}

interface CloseChoices {
  close: ReturnType<typeof useCodexClosePreference>;
  reopen: ReturnType<typeof useDesktopReopen>;
}

const SELECT_CLASS_NAME = "w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 disabled:opacity-50";

function SectionHeading({ children }: { children: string }) {
  return (
    <h3 className="border-t border-gray-100 pt-4 text-base font-semibold text-gray-900 first:border-t-0 first:pt-0 dark:border-gray-800 dark:text-gray-100">
      {children}
    </h3>
  );
}

/** How an app is closed, and whether it opens again if there is a choice. */
function CloseSettings({ appName, choices, savePreference, reopenHint, canFollowCodex = false }: {
  appName: string;
  choices: Pick<CloseChoices, "close"> & Partial<CloseChoices>;
  savePreference: (save: () => void) => void;
  reopenHint?: string;
  canFollowCodex?: boolean;
}) {
  const { close, reopen } = choices;
  const closeId = `${appName.toLowerCase()}-close-preference`;
  const reopenId = `${appName.toLowerCase()}-reopen-preference`;
  return (
    <>
      <label htmlFor={closeId} className="block text-sm font-medium text-gray-900 dark:text-gray-100">
        {appName} 关闭方式
      </label>
      <select id={closeId} value={canFollowCodex ? close.saved ?? "" : close.preference} onChange={(event) => savePreference(() => close.savePreference((event.target.value || null) as CodexClosePreference | null))} className={SELECT_CLASS_NAME}>
        {canFollowCodex && <option value="">与 Codex 相同</option>}
        <option value="ask">每次询问</option>
        <option value="graceful">正常关闭</option>
        <option value="force">强制关闭</option>
      </select>
      <p className="text-sm text-gray-500 dark:text-gray-400">
        正常关闭可让 {appName} 完成清理。强制关闭会立即停止它，未保存的工作可能会丢失。
      </p>
      {reopen && <>
      <label htmlFor={reopenId} className="block text-sm font-medium text-gray-900 dark:text-gray-100">
        关闭后重新打开 {appName}
      </label>
      <select id={reopenId} value={canFollowCodex ? reopen.saved ?? "" : reopen.preference} onChange={(event) => savePreference(() => reopen.savePreference((event.target.value || null) as DesktopReopenPreference | null))} className={SELECT_CLASS_NAME}>
        {canFollowCodex && <option value="">与 Codex 相同</option>}
        <option value="ask">每次询问</option>
        <option value="always">重新打开桌面应用</option>
        <option value="never">保持关闭</option>
      </select>
      <p className="text-sm text-gray-500 dark:text-gray-400">{reopenHint}</p>
      </>}
    </>
  );
}

interface SettingsModalProps {
  /** Its settings are shown below the general ones. */
  tab: ProviderTab;
  codex: CloseChoices;
  claude: CloseChoices;
  antigravityClose: CloseChoices["close"];
  savePreference: (save: () => void) => void;
  autoResumeSessions: boolean;
  onAutoResumeSessionsChange: (value: boolean) => void;
  autoSwitchEnabled: boolean;
  onAutoSwitchEnabledChange: (value: boolean) => void;
  onClose: () => void;
}

export function SettingsModal({
  tab,
  codex,
  claude,
  antigravityClose,
  savePreference,
  autoResumeSessions,
  onAutoResumeSessionsChange,
  autoSwitchEnabled,
  onAutoSwitchEnabledChange,
  onClose,
}: SettingsModalProps) {
  const [displaySettings, setDisplaySettings] = useState<DisplaySettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keepMinimized, setKeepMinimized] = useState(readKeepMinimized);
  const [minimizedError, setMinimizedError] = useState(false);
  const [carryChats, setCarryChats] = useState(readCarryChats);
  const [carryChatsError, setCarryChatsError] = useState(false);
  const requestId = useRef(0);
  const desktop = isTauriRuntime();
  const canCloseApps = desktop && !/Linux/i.test(navigator.userAgent);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void import("@tauri-apps/api/app")
      .then(({ getVersion }) => getVersion())
      .then((version) => { if (active) setAppVersion(version); })
      .catch((err) => console.error("Failed to read app version:", err));
    return () => { active = false; };
  }, [desktop]);

  const saveKeepMinimized = (enabled: boolean) => {
    try {
      window.localStorage.setItem(KEEP_MINIMIZED_STORAGE_KEY, String(enabled));
      setKeepMinimized(enabled);
      setMinimizedError(false);
    } catch {
      setMinimizedError(true);
    }
  };

  const saveCarryChats = (enabled: boolean) => {
    try {
      writeCarryChats(enabled);
      setCarryChats(enabled);
      setCarryChatsError(false);
    } catch {
      setCarryChatsError(true);
    }
  };

  const handleCheckForUpdates = () => {
    window.dispatchEvent(new Event(CHECK_FOR_UPDATES_EVENT));
    onClose();
  };

  const loadDisplaySettings = useCallback(async () => {
    const currentRequest = ++requestId.current;
    try {
      const settings = await invokeBackend<DisplaySettings>("get_display_settings");
      if (currentRequest === requestId.current) {
        setDisplaySettings(settings);
        setError(null);
      }
    } catch (err) {
      if (currentRequest === requestId.current) setError(String(err));
    }
  }, []);

  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const stop = await listen("app-settings-changed", () => {
        void loadDisplaySettings();
      });
      if (disposed) stop();
      else {
        unlisten = stop;
        void loadDisplaySettings();
      }
    }).catch((err) => {
      if (!disposed) setError(String(err));
    });
    return () => {
      disposed = true;
      requestId.current += 1;
      unlisten?.();
    };
  }, [desktop, loadDisplaySettings]);

  const changeDisplaySetting = async (command: string, args: Record<string, unknown>) => {
    setSaving(true);
    setError(null);
    try {
      await invokeBackend(command, args);
      // Changing tray visibility can also adjust the Dock mode, and vice versa.
      await loadDisplaySettings();
    } catch (err) {
      requestId.current += 1;
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const trayTitle = displaySettings?.tray_display_mode === "hidden" ? null : displaySettings?.tray_title;
  const changeTrayTitle = (change: Partial<TrayTitle>) =>
    void changeDisplaySetting("set_tray_title", { title: { ...trayTitle, ...change } });

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
      <div role="dialog" aria-modal="true" aria-labelledby="settings-title" className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-2xl w-full max-w-md mx-4 shadow-xl">
        <div className="p-5 border-b border-gray-100 dark:border-gray-800">
          <h2 id="settings-title" className="text-lg font-semibold text-gray-900 dark:text-gray-100">设置</h2>
        </div>
        <div className="p-5 space-y-3 max-h-[65vh] overflow-y-auto">
          {desktop && (
            <>
              <SectionHeading>通用设置</SectionHeading>
              {displaySettings ? (
                <>
                  <label htmlFor="tray-display-mode" className="block text-sm font-medium text-gray-900 dark:text-gray-100">托盘</label>
                  <select
                    id="tray-display-mode"
                    value={displaySettings.tray_display_mode}
                    disabled={saving}
                    onChange={(event) => void changeDisplaySetting("set_tray_display_mode", { mode: event.target.value })}
                    className={SELECT_CLASS_NAME}
                  >
                    <option value="icon_and_session">图标 + 用量</option>
                    <option value="active_usage_text">仅用量</option>
                    <option value="hidden">隐藏</option>
                  </select>
                  {trayTitle && (
                    <>
                      <label htmlFor="tray-limits" className="block text-sm font-medium text-gray-900 dark:text-gray-100">托盘中显示的限额</label>
                      <select
                        id="tray-limits"
                        value={trayTitle.limits}
                        disabled={saving}
                        onChange={(event) => changeTrayTitle({ limits: event.target.value as TrayTitle["limits"] })}
                        className={SELECT_CLASS_NAME}
                      >
                        <option value="auto">自动</option>
                        <option value="session">5 小时</option>
                        <option value="week">每周</option>
                        <option value="both">5 小时与每周</option>
                      </select>
                      {hasTrayAppChoice(trayTitle, displaySettings.tray_apps) && (
                        <>
                          <label htmlFor="tray-apps" className="block text-sm font-medium text-gray-900 dark:text-gray-100">托盘中的应用</label>
                          <select
                            id="tray-apps"
                            value={trayTitle.follows_tab ? "tab" : "chosen"}
                            disabled={saving}
                            onChange={(event) => changeTrayTitle({ follows_tab: event.target.value === "tab" })}
                            className={SELECT_CLASS_NAME}
                          >
                            <option value="chosen">所选应用</option>
                            <option value="tab">当前选中的标签页</option>
                          </select>
                          {trayTitle.follows_tab ? (
                            <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                              <input
                                type="checkbox"
                                checked={!trayTitle.hides_tab_name}
                                disabled={saving}
                                onChange={(event) => changeTrayTitle({ hides_tab_name: !event.target.checked })}
                                className="h-4 w-4 accent-orange-600"
                              />
                              显示应用名称（GPT、CLD、AGY）
                            </label>
                          ) : (
                            <div className="flex flex-wrap gap-x-5 gap-y-2">
                              {displaySettings.tray_apps.map((app) => (
                                <label key={app} className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                                  <input
                                    type="checkbox"
                                    checked={!trayTitle.hidden_apps.includes(app)}
                                    disabled={saving}
                                    onChange={() => changeTrayTitle({ hidden_apps: toggleTrayApp(trayTitle.hidden_apps, app) })}
                                    className="h-4 w-4 accent-orange-600"
                                  />
                                  {PROVIDER_LABELS[app]}
                                </label>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        显示剩余额度。自动模式下，多个应用时显示 5 小时限额；单个应用时显示两种限额，或在图标旁优先显示 5 小时限额。没有已登录账号的应用不会显示。
                      </p>
                    </>
                  )}
                  {displaySettings.dock_display_mode !== null && (
                    <>
                      <label htmlFor="dock-display-mode" className="block text-sm font-medium text-gray-900 dark:text-gray-100">Dock 图标</label>
                      <select
                        id="dock-display-mode"
                        value={displaySettings.dock_display_mode}
                        disabled={saving}
                        onChange={(event) => void changeDisplaySetting("set_dock_display_mode", { mode: event.target.value })}
                        className={SELECT_CLASS_NAME}
                      >
                        <option value="show_in_dock">在 Dock 中显示</option>
                        <option value="menu_bar_only">仅菜单栏</option>
                      </select>
                      <p className="text-xs text-gray-500 dark:text-gray-400">Dock 图标与托盘图标至少保留一个可见，以便你重新打开 Codex Switcher。</p>
                    </>
                  )}
                </>
              ) : !error && <p className="text-sm text-gray-500 dark:text-gray-400">正在加载显示设置…</p>}
              {error && <p role="alert" className="text-sm text-red-600 dark:text-red-300">无法更新显示设置：{error}</p>}
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-900 dark:text-gray-100">应用更新</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {appVersion ? `版本 v${appVersion}。` : ""}启动时及每 6 小时自动检查。
                  </p>
                </div>
                <button type="button" onClick={handleCheckForUpdates}
                  className="shrink-0 rounded-lg border border-gray-300 dark:border-gray-700 px-3 py-2 text-xs font-medium text-gray-900 dark:text-gray-100 hover:bg-gray-100 dark:hover:bg-gray-800">
                  检查更新
                </button>
              </div>
            </>
          )}
          {tab === "codex" && (
            <>
              <SectionHeading>Codex 设置</SectionHeading>
              <CloseSettings
                appName="Codex"
                choices={codex}
                savePreference={savePreference}
                reopenHint="适用于 macOS 和 Windows 上检测到的 Codex 桌面应用。切换账号时，切换成功后应用将重新打开。"
              />
              {desktop && /Windows/i.test(navigator.userAgent) && (
                <>
                  <label className="flex items-center gap-2 text-sm font-medium text-gray-900 dark:text-gray-100">
                    <input type="checkbox" checked={keepMinimized} onChange={(event) => saveKeepMinimized(event.target.checked)} className="h-4 w-4 accent-orange-600" />
                    重启时保持 Codex 最小化
                  </label>
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    如果 Codex 在强制关闭前处于最小化状态，重新打开时将保持在任务栏中。否则恢复其之前的窗口大小和位置。
                  </p>
                  {minimizedError && <p role="alert" className="text-sm text-red-600 dark:text-red-300">无法保存最小化窗口偏好设置。</p>}
                </>
              )}
              <label className="flex items-center gap-2 text-sm font-medium text-gray-900 dark:text-gray-100">
                <input
                  type="checkbox"
                  checked={autoResumeSessions}
                  onChange={(event) => onAutoResumeSessionsChange(event.target.checked)}
                  className="h-4 w-4 accent-orange-600"
                />
                切换后自动恢复被中断的对话
              </label>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                启用桌面应用重新打开时，切换后将继续最近因额度耗尽而停止的对话。在 macOS 和 Windows 上，还会继续因重启而中断的进行中对话。已结束的对话和等待输入的对话不会处理。Switcher 会检查每个续接是否已启动。
              </p>
              <label className="flex items-start gap-2 text-sm font-medium text-gray-900 dark:text-gray-100">
                <input type="checkbox" checked={autoSwitchEnabled} onChange={(event) => onAutoSwitchEnabledChange(event.target.checked)} disabled={!desktop} className="mt-0.5 h-4 w-4 shrink-0 accent-orange-600" />
                当前账号额度耗尽时自动切换
              </label>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Switcher 运行期间，每分钟检查一次，并改用下一个已确认有额度的已保存 ChatGPT 账号。当仅有受支持的桌面会话在运行时，将自动关闭并重新打开 Codex（即使手动重新打开已关闭），并在上方启用时恢复被中断的对话。除非上方选择了强制关闭，否则使用正常关闭；未保存的工作可能会丢失。切换后，VS Code 和 Antigravity 中的 Codex 扩展也会被中断。切换或出错后暂停五分钟。
              </p>
            </>
          )}
          {tab === "claude" && canCloseApps && (
            <>
              <SectionHeading>Claude 设置</SectionHeading>
              <CloseSettings
                appName="Claude"
                choices={claude}
                savePreference={savePreference}
                reopenHint="适用于 Claude Desktop。切换账号时，切换成功后它将重新打开。"
                canFollowCodex
              />
              <label className="flex items-start gap-2 text-sm font-medium text-gray-900 dark:text-gray-100">
                <input type="checkbox" checked={carryChats} onChange={(event) => saveCarryChats(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-orange-600" />
                切换 Claude 账号时保留 Claude Code 对话
              </label>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                切换 Claude Desktop 时，会将 Code 标签页的对话列表复制到你要切换到的账号。之后在该账号中可使用所有已保存账号（包括其他组织的账号）在此电脑上的对话标题、项目路径和对话内容。关闭此项将停止后续复制，已复制的内容保留不变。
              </p>
              {carryChatsError && <p role="alert" className="text-sm text-red-600 dark:text-red-300">无法保存 Claude 对话偏好设置。</p>}
            </>
          )}
          {tab === "antigravity" && canCloseApps && (
            <>
              <SectionHeading>Antigravity 设置</SectionHeading>
              <CloseSettings
                appName="Antigravity"
                choices={{ close: antigravityClose }}
                savePreference={savePreference}
                canFollowCodex
              />
            </>
          )}
          {canCloseApps && (
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {`如需设置 ${PROVIDER_TABS.filter((other) => other !== tab).map((other) => PROVIDER_LABELS[other]).join(" 和 ")}，请选中相应标签页并在那里打开设置。`}
            </p>
          )}
        </div>
        <div className="flex justify-end p-5 border-t border-gray-100 dark:border-gray-800">
          <button onClick={onClose} disabled={saving} className="px-4 py-2 text-sm font-medium rounded-lg bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 disabled:opacity-50">完成</button>
        </div>
      </div>
    </div>
  );
}
