# Codex Switcher 中文版（汉化说明）

基于 Lampese/codex-switcher v0.2.29（MIT 协议）汉化。界面文字直译为简体中文，自动更新已关闭，避免被官方英文版覆盖。

## 自动更新关闭改动

- `src-tauri/tauri.conf.json`：删除 `plugins.updater` 配置，`bundle.createUpdaterArtifacts` 改为 `false`，产品名/窗口标题改为「Codex Switcher 中文版」。
- `src-tauri/src/lib.rs`：删除 `tauri_plugin_updater` 插件注册。
- `src-tauri/capabilities/default.json`：删除 `updater:default` 权限。
- `src-tauri/Cargo.toml`：删除 `tauri-plugin-updater` 依赖。
- 前端更新检查改为禁用提示，不再联网检查官方更新。

## 打包 Windows 安装包（二选一）

### 方案 A：GitHub Actions 云端打包（推荐，不用在自己电脑装工具链）

1. 把本目录推送到自己的 GitHub 仓库（新建一个仓库即可，不要推到原作者仓库）。
2. 打开仓库的 Actions 页，选择 **Build Windows Chinese Edition**，点 **Run workflow**。
3. 等构建完成，在该次运行页面底部下载 artifact `codex-switcher-zh-windows`，里面是 NSIS `.exe` 和 MSI `.msi` 安装包。
4. 安装包未做代码签名，Windows 弹「未知发布者」时点「更多信息 → 仍要运行」。

注意：仓库自带的原版 `build.yml` 是原作者的发版流程（需要签名密钥），不要用它；只用新增的 `build-windows-zh.yml`。

### 方案 B：在自己的 Windows 电脑本地打包

1. 安装 Node.js 20+、pnpm 9（`npm install -g pnpm@9`）、Rust（https://rustup.rs，选 MSVC 工具链）、Visual Studio 2022 Build Tools（勾选「使用 C++ 的桌面开发」）。
2. 在本目录执行：

   ```powershell
   pnpm install --frozen-lockfile
   pnpm tauri:win build --target x86_64-pc-windows-msvc
   ```

3. 安装包在 `src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis\`（`.exe`）和 `...\bundle\msi\`（`.msi`）。

## 原版更新后重新汉化步骤

1. 在本目录添加上游并拉取：`git remote add upstream https://github.com/Lampese/codex-switcher.git`（已加过可跳过），`git fetch upstream`。
2. 合并新版本：`git merge upstream/main`，冲突多半出现在界面文案处，保留中文、吸收新功能代码。
3. 搜索新增英文界面文案并翻译：重点看 `src/App.tsx`、`src/TrayMenu.tsx`、`src/components/`、`src/lib/`、`src/hooks/`、`src-tauri/src/tray.rs` 的 diff。
4. 确认自动更新仍关闭（上面五处改动别被合并冲掉，尤其 `tauri.conf.json` 的 updater 配置和 `lib.rs` 的插件注册）。
5. 本地验证前端：`pnpm install --frozen-lockfile && pnpm build`。
6. 按方案 A 或 B 重新打包，覆盖安装即可（identifier 未改，账号数据保留）。

## 说明

- 后端（Rust）返回的个别错误信息可能仍是英文，界面主文案已汉化。
- 本汉化版与原作者无关，问题不要报到原仓库。
