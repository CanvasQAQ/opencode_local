# 开发阶段验证

开发阶段按改动范围运行单元测试和桌面 UI 测试。常规验证不构建安装包，用户要求打包或发布时再执行下方步骤。

局部修改优先运行对应的后台测试，例如 `npm run test:ui -- settings`（设置）、`npm run test:ui -- sidebar`（侧栏）或 `npm run test:ui -- navigation`（两者共用一次启动）。其他范围见 [本地开发和测试](README.md#本地开发和测试)。跨模块回归用 `npm run test:ui`。常规验证保持窗口隐藏，查看 `.work/` 下的截图核对布局。

# Windows 客户端打包

在 Windows 上只构建 x64 客户端。用 x64 Node.js 22.12.0 或更高版本，在仓库根目录的 PowerShell 中逐条执行，失败时先处理报错。

```powershell
# 首次构建或锁文件更新后
npm.cmd ci --include=dev --include=optional
node .\node_modules\electron\install.js

# 日常打包只需这一条
npm.cmd run dist:win
```

确认输出 `ASAR verified` 和 `Packaged`，向用户返回本次生成的 NSIS 安装包 `dist/client/OpenCode-Local-<版本>-win-x64-setup.exe` 和对应的 `.exe.sha256` 校验文件路径。安装包按当前用户安装，可自选安装目录。`win-unpacked` 仅供本机试运行。

首次打包可能需要下载 NSIS 及其资源。无需构建 macOS、运行 `test/packaged-mac.cjs` 或打包插件。已有 Electron ZIP 或下载受限时，见 [Windows 构建说明](README.md#windows-x64-客户端)。
