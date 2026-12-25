import { useEffect, useState } from "react";
import type { useAntigravity } from "../hooks/useAntigravity";
import type { useCodexClosePreference } from "../hooks/useCodexClosePreference";
import { antigravityUsage } from "../lib/antigravity";
import { invokeBackend, openExternalUrl } from "../lib/platform";
import { CloseAppDialog } from "./CloseAppDialog";
import { MaskIcon } from "./MaskIcon";
import { UsageBar } from "./UsageBar";

const INSTALL_URL = "https://antigravity.google/docs/getting-started";

interface AntigravityTabProps {
  antigravity: ReturnType<typeof useAntigravity>;
  isMasked: boolean;
  onToggleMask: () => void;
  isCloseOpen: boolean;
  setIsCloseOpen: (isOpen: boolean) => void;
  close: ReturnType<typeof useCodexClosePreference>;
  showToast: (message: string, isError?: boolean) => void;
}

export function AntigravityTab({
  antigravity,
  isMasked,
  onToggleMask,
  isCloseOpen,
  setIsCloseOpen,
  close,
  showToast,
}: AntigravityTabProps) {
  const { isInstalled, checkInstalled, quota, auto, changeAuto, running, error, mayReadAlone } = antigravity;
  const { isAutoElsewhere, warmsPartner, readQuota, processInfo, checkProcesses } = antigravity;
  const [isClosing, setIsClosing] = useState(false);
  const [closeCheck, setCloseCheck] = useState<"running" | "done" | "failed">("running");
  const [closeError, setCloseError] = useState<string | null>(null);

  // The count shown so far can be some seconds old
  useEffect(() => {
    if (!isCloseOpen) return;
    setCloseCheck("running");
    setCloseError(null);
    let isOutdated = false;
    void checkProcesses().then((info) => {
      if (!isOutdated) setCloseCheck(info ? "done" : "failed");
    });
    return () => {
      isOutdated = true;
    };
  }, [checkProcesses, isCloseOpen]);

  const handleClose = async () => {
    setIsClosing(true);
    setCloseError(null);
    try {
      try {
        // Otherwise the choice is only for this time
        if (close.remember) close.rememberSelection();
      } catch (err) {
        showToast(`无法保存偏好设置：${String(err)}`, true);
      }
      await invokeBackend("antigravity_close_app", { force: close.forceClose });
      const after = await checkProcesses();
      if (!after) {
        setCloseError("无法确认 Antigravity 是否已关闭，请重试。");
        return;
      }
      if (after.count > 0) {
        setCloseError(
          `Antigravity 仍在运行。${close.forceClose ? "" : "请改用强制关闭再试。"}`
        );
        return;
      }
      setIsCloseOpen(false);
      showToast("已关闭 Antigravity。");
    } catch (err) {
      setCloseError(String(err));
    } finally {
      setIsClosing(false);
    }
  };
  const closeDialog = isCloseOpen && (
    <CloseAppDialog
      appName="Antigravity"
      desktopName="Antigravity"
      processCount={processInfo?.count ?? 0}
      isSwitch={false}
      blocksSwitching={false}
      notice={
        closeCheck === "failed"
          ? "无法确认 Antigravity 是否正在运行，请取消后重试。"
          : closeCheck === "running"
            ? "正在检查 Antigravity 是否正在运行…"
            : undefined
      }
      error={closeError}
      // The choice is always offered, with the saved one selected
      close={{ ...close, preference: "ask" }}
      isClosing={isClosing}
      busy={isClosing}
      onCancel={() => setIsCloseOpen(false)}
      onConfirm={() => void handleClose()}
    />
  );

  if (isInstalled === null && !error) return closeDialog || null;
  if (isInstalled === false) {
    return (
      <div className="py-20 text-center">
        {closeDialog}
        <h2 className="mb-2 text-xl font-semibold text-gray-900 dark:text-gray-100">
          尚未安装 Antigravity CLI
        </h2>
        <p className="mx-auto mb-6 max-w-md text-gray-500 dark:text-gray-400">
          此标签页通过 Google 官方命令行工具 agy 工作。请先安装它，然后重新检查。
        </p>
        <div className="flex justify-center gap-2">
          <button
            onClick={() => void openExternalUrl(INSTALL_URL)}
            className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-800 dark:bg-gray-100 dark:text-gray-900 dark:hover:bg-gray-200"
          >
            安装方法
          </button>
          <button
            onClick={() => void checkInstalled()}
            className="rounded-lg bg-gray-100 px-4 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
          >
            重新检查
          </button>
          {auto?.enabled && (
            <button
              onClick={() => void changeAuto({ enabled: false })}
              className="rounded-lg bg-gray-100 px-4 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
            >
              关闭自动预热
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <section className="rounded-xl border border-emerald-400 bg-white p-5 shadow-sm dark:bg-gray-900">
      {closeDialog}
      <div className="mb-3 flex min-w-0 items-center gap-2">
        <span className="h-2 w-2 shrink-0 rounded-full bg-green-500" />
        <h3
          className={`min-w-0 flex-1 truncate font-semibold text-gray-900 dark:text-gray-100 ${isMasked && quota?.email ? "select-none blur-sm" : ""}`}
        >
          {quota?.email ?? "已登录 Antigravity 的账号"}
        </h3>
        {quota && (
          <button
            onClick={readQuota}
            disabled={running !== null}
            className="p-1 text-gray-400 transition-colors hover:text-gray-600 disabled:opacity-50 dark:text-gray-500 dark:hover:text-gray-300"
            title="刷新用量"
          >
            <span className={`inline-block h-4 w-4 text-base leading-none ${running === "quota" ? "animate-spin" : ""}`}>↻</span>
          </button>
        )}
        {quota?.email && (
          <button
            onClick={onToggleMask}
            className="p-1 text-gray-400 transition-colors hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300"
            title={isMasked ? "显示信息" : "隐藏信息"}
          >
            <MaskIcon masked={isMasked} />
          </button>
        )}
      </div>

      {quota && (
        <div className="mb-3">
          <UsageBar isProvider usage={antigravityUsage(quota)} />
        </div>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-300">
          {error}
        </p>
      )}

      <p className="mb-3 text-xs text-gray-400 dark:text-gray-500">
        {quota ? `上次更新：${new Date(quota.read_at * 1000).toLocaleTimeString("zh-CN")}` : "尚未读取用量"}
      </p>

      <div className="mt-3 flex gap-2">
        {quota ? (
          <button
            disabled
            className="flex-1 cursor-default rounded-lg border border-gray-200 bg-gray-100 px-4 py-2 text-sm font-medium text-gray-500 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400"
          >
            ✓ 当前使用中
          </button>
        ) : (
          <button
            onClick={readQuota}
            disabled={running !== null}
            className="flex-1 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-800 disabled:opacity-50 dark:bg-gray-100 dark:text-gray-900 dark:hover:bg-gray-200"
          >
            {running === "quota" ? "正在读取…" : "读取用量"}
          </button>
        )}
        <button
          onClick={antigravity.warmUp}
          disabled={running !== null || !quota?.email}
          title={
            !quota?.email
              ? "请先读取用量"
              : running === "warmup"
                ? "正在发送预热请求…"
                : "为每个所选分组中 5 小时窗口尚未开启的分组各发送一条短消息"
          }
          aria-label="预热"
          className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-700 transition-colors hover:bg-amber-100 disabled:opacity-50 dark:bg-amber-900/20 dark:text-amber-300 dark:hover:bg-amber-900/40"
        >
          <span className={running === "warmup" ? "animate-pulse" : ""}>⚡</span>
        </button>
        <button
          onClick={antigravity.toggleAuto}
          disabled={!antigravity.canToggleAuto}
          aria-pressed={!!auto?.enabled}
          title={auto?.enabled ? "关闭自动预热" : "开启自动预热"}
          className={`whitespace-nowrap rounded-lg px-3 py-2 text-xs font-medium transition-colors disabled:opacity-60 ${
            auto?.enabled
              ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300"
              : "bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
          }`}
        >
          ♻ {auto?.enabled ? "开" : "关"}
        </button>
      </div>
      {auto?.enabled && (
        <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
          {auto.problem ? `自动预热正在等待：${auto.problem}。` : ""}
          {auto.next_at
            ? `下次自动预热检查：${new Date(auto.next_at * 1000).toLocaleString("zh-CN", { weekday: "short", hour: "2-digit", minute: "2-digit" })}`
            : "自动预热即将开始"}
        </p>
      )}
      {isAutoElsewhere && (
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
          自动预热已为 <span className={isMasked ? "select-none blur-sm" : ""}>{auto?.email}</span> 开启，
          而非当前显示的账号。如需用于此账号，请关闭自动预热后再重新开启。
        </p>
      )}
      <label className="mt-4 flex items-start gap-2 text-sm text-gray-700 dark:text-gray-200">
        <input
          type="checkbox"
          checked={warmsPartner}
          onChange={(e) => void changeAuto({ withPartner: e.target.checked, email: quota?.email })}
          disabled={!auto || !quota?.email || running === "warmup" || isAutoElsewhere}
          className="mt-0.5 h-4 w-4 accent-amber-600"
        />
        <span>
          同时预热 Antigravity 内的 Claude 和 GPT 模型
          <span className="block text-xs text-gray-500 dark:text-gray-400">
            不是 Claude 和 Codex 标签页中的你的账号。试用时一条消息约消耗 Antigravity 内 Claude 与 GPT 每周额度的 1%。
          </span>
        </span>
      </label>
      <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
        此标签页使用已登录 Antigravity 的账号运行 Google 的 agy。{" "}
        {mayReadAlone
          ? "此标签页打开期间，每 5 分钟读取一次用量。"
          : "读取一次用量后，此标签页打开期间将每 5 分钟读取一次。"}{" "}
        如需使用其他账号，请在 Antigravity 中切换。
      </p>
    </section>
  );
}
