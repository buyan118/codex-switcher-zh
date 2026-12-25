import { useEffect, useRef, useState } from "react";
import type { AccountInfo } from "../types";
import { invokeBackend, isTauriRuntime } from "../lib/platform";
import { AUTO_SWITCH_COOLDOWN_MS, AUTO_SWITCH_INTERVAL_MS, checkQuotaAutoSwitch } from "../lib/quotaAutoSwitch";

export function useQuotaAutoSwitch(options: {
  enabled: boolean;
  blocked: () => boolean;
  switchAccount: (target: AccountInfo, sourceId: string, reopen: boolean) => Promise<void>;
}) {
  const latest = useRef(options);
  latest.current = options;
  const inFlight = useRef(false);
  // Manual switching stays available during quota checks; only the switch itself blocks it.
  const switching = useRef(false);
  const cancelRequested = useRef(false);
  const nextAttempt = useRef(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Codex Switcher 运行期间将监控额度。");

  // Synchronous: a manual choice must win before React re-renders `blocked`.
  const cancelCheck = () => {
    cancelRequested.current = true;
    nextAttempt.current = Math.max(nextAttempt.current, Date.now() + AUTO_SWITCH_INTERVAL_MS);
  };

  useEffect(() => {
    if (!options.enabled || !isTauriRuntime()) return;
    let disposed = false;
    const check = async () => {
      if (disposed || !latest.current.enabled || inFlight.current || latest.current.blocked() || Date.now() < nextAttempt.current) return;
      inFlight.current = true;
      cancelRequested.current = false;
      setStatus("正在检查账号额度…");
      try {
        const result = await checkQuotaAutoSwitch({
          invoke: async <T,>(command: string, args?: Record<string, unknown>) => {
            // Only read commands use this timeout; account switching must finish.
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              return await Promise.race([
                invokeBackend<T>(command, args),
                new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("额度检查超时")), 15_000); }),
              ]);
            } finally { if (timer) clearTimeout(timer); }
          },
          cancelled: () => cancelRequested.current || disposed || !latest.current.enabled || latest.current.blocked(),
          switchAccount: async (...args) => {
            switching.current = true;
            setBusy(true);
            setStatus("额度已用完，正在切换账号…");
            await latest.current.switchAccount(...args);
          },
        });
        setStatus(result.message);
        if (result.switched) nextAttempt.current = Date.now() + AUTO_SWITCH_COOLDOWN_MS;
      } catch (error) {
        setStatus(`自动切换已暂停：${String(error)}。5 分钟后重试。`);
        nextAttempt.current = Date.now() + AUTO_SWITCH_COOLDOWN_MS;
      } finally {
        inFlight.current = false;
        switching.current = false;
        setBusy(false);
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), AUTO_SWITCH_INTERVAL_MS);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [options.enabled]);

  return { busy, switching, cancelCheck, status };
}
