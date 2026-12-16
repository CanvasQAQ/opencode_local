# Windows 客户端打包

在 Windows 上只构建 x64 客户端。用 x64 Node.js 22.12.0 或更高版本，在仓库根目录的 PowerShell 中逐条执行，失败时先处理报错。

```powershell
# 首次构建或锁文件更新后
npm.cmd ci --include=dev --include=optional
node .\node_modules\electron\install.js

# 日常打包只需这一条
npm.cmd run dist:win
```

确认输出 `ASAR verified` 和 `Packaged`，向用户返回 `dist/client/` 下本次生成的 `*-win-x64.zip` 和对应的 `.zip.sha256` 路径。交付完整 ZIP，单独的 EXE 无法运行。

无需构建 macOS、运行 `test/packaged-mac.cjs`、打包插件或准备签名私钥。已有 Electron ZIP 或下载受限时，见 [Windows 构建说明](README.md#windows-x64-客户端)。
