import { useState, useEffect } from "react";
import { isTauriRuntime } from "../lib/platform";

export const CHECK_FOR_UPDATES_EVENT = "codex-switcher:check-for-updates";

/**
 * 中文版已关闭自动更新：不再联网检查官方更新，
 * 避免被官方英文版覆盖。手动点「检查更新」时给出说明。
 */
export function UpdateChecker() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const handleManualCheck = () => setVisible(true);
    window.addEventListener(CHECK_FOR_UPDATES_EVENT, handleManualCheck);
    return () => {
      window.removeEventListener(CHECK_FOR_UPDATES_EVENT, handleManualCheck);
    };
  }, []);

  if (!isTauriRuntime() || !visible) {
    return null;
  }

  return (
    <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 max-w-md w-full px-4">
      <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl shadow-xl p-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-medium text-gray-900 dark:text-gray-100" role="status">
            中文版已关闭自动更新，不会联网检查官方更新。
          </p>
          <button
            type="button"
            onClick={() => setVisible(false)}
            className="px-3 py-1.5 text-xs font-medium rounded-lg bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300 shrink-0"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
