# Windows 安装包策略（单一 setup.exe）

> 平台说明：本文只覆盖 Windows 分发。macOS 走 `.dmg`，Linux 走 `.deb` / `.AppImage`，不在本文讨论范围。

oh-my-md 在 Windows 上只发布一个 NSIS 安装器 `oh-my-md_<版本>_x64-setup.exe`，与主流消费级产品（Git、VLC、VS Code）的"一个 exe"策略对齐。本文记录这套机制的边界、取舍与运维契约。

## 为什么只有一个 exe

历史上 Release 同时发布 NSIS setup.exe 与 WiX MSI 两种安装器。两者安装范围不同（NSIS 默认 per-user 写 `HKCU`，MSI 是 per-machine 写 `HKLM`），混装会在桌面产生双图标、在"设置 → 应用"产生双卸载项——静默安装（winget / Intune）下还会叠加安装。收敛到单一工件后，这类问题在结构上不存在。

三个渠道消费同一份字节：

| 渠道 | 形式 |
| --- | --- |
| 浏览器手动下载 | Release 页 / 更新器深链直下的同一个 setup.exe |
| 应用内自动更新 | Tauri updater 下载同一 setup.exe，验 minisign 签名后被动安装 |
| winget | `Zuixi.oh-my-md` manifest 哈希钉住同一资产的 SHA256（见下文） |

MSI **不再随 Release 发布**，但保留了本地自建能力：`tauri.conf.json` 的 WiX 配置与图标素材都在，受管环境（Intune / SCCM / 组策略）需要 MSI 时自行 `pnpm --filter @omd/desktop tauri build --bundles msi` 构建即可。

## 关键配置（tauri.conf.json）

| 配置 | 值 | 理由 |
| --- | --- | --- |
| `bundle.windows.nsis.installMode` | `currentUser` | 与主流一致：无需 UAC、装到用户目录、注册 `HKCU`；也使静默升级不需要提权 |
| `bundle.windows.webviewInstallMode` | `downloadBootstrapper` + `silent` | 见下文取舍 |
| `bundle.targets` | `"all"` | 本地构建仍产 MSI 供企业自建；CI 显式 `--bundles nsis` 只发 exe |

### WebView2 引擎的取舍

| 方案 | 体积 | 离线 | 结论 |
| --- | --- | --- | --- |
| `downloadBootstrapper`（现选） | 安装器 ~7 MB | 需联网下载引擎 | Win10/11 绝大多数预装 WebView2，未预装时静默下载，与 VS Code 同策略 |
| `embedBootstrapper` | +2 MB | 仍需联网 | 无收益 |
| `offlineInstaller` | +约 127 MB | 完全离线 | 体积不可接受 |

注意：**updater 更新包始终使用 downloadBootstrapper**，与安装器配置无关（Tauri 行为）。

## 静默安装守卫（MSI 残留检测）

`windows/installer-text.nsh` 中的 `NSIS_HOOK_PREINSTALL` 钩子只在**静默模式**（`/S`）下检测残留的 per-machine MSI 安装：

- 检测方式与 Tauri 内置 WixMode 迁移完全同源：枚举 `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall`（64 位视图，见下），匹配 `DisplayName == oh-my-md` 且 `Publisher == ohmy`，且 `UninstallString` 含 `msiexec`
- 命中 → 安装中止，**进程退出码 1603**，不写入任何文件
- 退出码语义（winget / Intune 按此解读）：**1603 = 静默安装检测到 MSI 残留**，需人工运行一次交互向导完成迁移

为什么拒绝而不是自动迁移：卸载 per-machine MSI 需要管理员权限，而 currentUser 静默安装以普通用户运行，自动卸载必然失败；静默失败比明确拒绝更糟。

交互（双击）与 passive（`/P`，应用内更新使用）模式**不加守卫**——这两种模式由安装向导的 reinstall 页引导用户完成 MSI 卸载（会弹出 msiexec 卸载界面与 UAC，属预期行为）。

实现细节（修改钩子时必读）：

1. **注册表视图**：NSIS 安装器是 32 位进程，`HKLM` 访问默认被重定向到 `WOW6432Node`；而 MSI（x64 打包）注册在 64 位视图。钩子里显式 `SetRegView 64`（模板 `.onInit` 的 SetContext 对 x64 构建其实已切换，显式重申是为了让钩子不依赖该初始化时序），**不要**事后恢复 `SetRegView 32`——安装其余部分预期 64 位视图。
2. **退出码**：NSIS Section 内的 `SetErrorLevel` 会被进程退出路径覆盖。正确做法是把码存入变量，在 `Function .onInstFailed`（Section `Abort` 触发）里重新 `SetErrorLevel`。
3. 测试注意：通过 `cmd /c ... %ERRORLEVEL%` 取码会拿到 wrapper 的 0；`Start-Process -Wait` 的 `ExitCode` 才是真实进程退出码。

## 命令行参数

| 参数 | 含义 |
| --- | --- |
| `/S` | 静默安装（无人值守） |
| `/P` | 被动安装（只显示进度条，应用内更新使用 `/P /UPDATE /R`） |
| `/NS` | 跳过创建快捷方式 |
| `/UPDATE` | 更新模式（由 updater 传入） |
| `/R` | 安装完成后重启应用 |
| `/D=<目录>` | 指定安装目录（必须为最后一个参数） |

企业批量部署：`setup.exe /S` 即可（遇到 MSI 残留退出码 1603，见上）。

## 更新器深链

check-only 安装（如历史 MSI 装）在应用内点"下载安装包"时，前端直接打开：

```
https://github.com/Zuixi/oh-my-md/releases/download/v<版本>/oh-my-md_<版本>_x64-setup.exe
```

- URL 构造器：`apps/desktop/src/constants.ts` 的 `windowsSetupAssetUrl(version, arch)`
- 打开失败时回退到 Release 列表页（`RELEASES_URL`）
- 该 URL 形状与 `scripts/update-manifest.mjs` 的 `immutableUrl` 一致，且被 release workflow 双重钉死（windows 与 publish 两个 job 都会在资产名缺失时 fail）

## WinGet 发布（`Zuixi.oh-my-md`）

通过 `winget install Zuixi.oh-my-md` 安装时，命令行下载不附带浏览器 Mark-of-the-Web（MOTW）标记，可避免浏览器的 SmartScreen 拦截，并支持 `winget upgrade` 一键升级。

- **首次上架**：使用 `scripts/generate-winget-manifests.mjs` 生成符合 `microsoft/winget-pkgs` 规范的 4 份 manifest（version / installer / en-US / zh-CN），向 `microsoft/winget-pkgs` 提交首个 PR：
  ```sh
  node scripts/generate-winget-manifests.mjs \
    --version 0.1.6 \
    --sha256 <SHA256SUMS.txt 中 x64-setup.exe 的哈希> \
    --release-date 2026-11-25 \
    --out <winget-pkgs 本地克隆路径>
  ```
- **后续自动发布**：`.github/workflows/winget.yml` 监听正式 Release 的 `published` 事件（跳过 draft 与 prerelease），通过 `vedantmgoyal9/winget-releaser` 自动向 `microsoft/winget-pkgs` 提交版本更新 PR。需在仓库 Secrets 中配置具 `public_repo` 权限的 `WINGET_TOKEN`；未配置时 workflow 会跳过并输出提示，不阻断主发版流程。

## 资产不可变策略

**已发布 Release 的资产字节永不替换。** 任何修复都以新版本号发新 Release。原因：winget manifest 与 `SHA256SUMS.txt` 都钉住资产哈希，替换字节会让所有已分发渠道的校验静默失败。

## 安装包作者与版权元数据

`bundle.publisher` 现在是作者名 `Qing Zee`，同时写入 NSIS 的 ARP `Publisher`、MSI 的 `Manufacturer` 与卸载匹配键；`bundle.copyright` 进入 exe 的 `LegalCopyright`；`homepage`、`license`、`longDescription` 供安装器、AppImage 与 desktop 元数据使用。TS（`apps/desktop/src/constants.ts`）、Rust（`src-tauri/src/build_info.rs`）与 `tauri.conf.json` 三处的作者/版权字符串由 `apps/desktop/test/crossLayerConstants.test.ts` 强制一致，改名时一次改三处即可。

**NSIS 与 MSI 的升级标识不依赖 publisher**：NSIS 的卸载键是 `...\Uninstall\<productName>`，MSI 的 `UpgradeCode` 由 productName 派生，因此后续再改 publisher 不会破坏同格式升级。唯一例外是**跨格式的 MSI 残留检测**：Tauri 内置的 WixMode 迁移页按 `DisplayName + Publisher` 精确匹配，publisher 一旦改名就看不到旧值注册的 MSI。为此 `windows/installer-text.nsh` 的 `NSIS_HOOK_PREINSTALL` 额外扫描 `OMD_LEGACY_PUBLISHER`（`oh-my-md Contributors`），并保留旧的静默 1603 保护。再次改名 publisher 时必须把当前值加入 `NSIS_HOOK_PREINSTALL` 的遗留匹配，否则旧 MSI 会被当成新安装并排安装。

当前包未签名（SmartScreen 会警告）。签名落地时，`bundle.publisher` 还应与签名证书 subject 校准；改动仍遵循上面的遗留匹配规则。

## 已知行为（非 bug）

- passive 应用内更新在"NSIS + MSI 双装"机器上会先弹 msiexec 卸载向导 + UAC，然后完成升级——一次性，之后收敛为单安装
- 静默安装遇 MSI 残留直接失败（1603），不做静默迁移——跨格式迁移必须人工跑一次向导
- 用 `oh-my-md Contributors` 时期的 MSI 安装的用户：内置迁移页匹配不到旧 Publisher，安装向导会在写入文件前提示先从「设置 → 应用」卸载旧 MSI，再重新运行安装程序
