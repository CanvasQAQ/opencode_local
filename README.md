# Chamber Local

OpenChamber 的本地桌面版本，面向 OpenCode 1.x。支持 Windows x64 和 macOS Apple Silicon，通过 SSH 连接 Linux 上的 OpenCode Server，在桌面管理项目、会话和文件。

## 使用

1. 解压对应平台的 ZIP。Windows 运行目录中的 `Chamber Local.exe`，macOS 打开 `Chamber Local.app`。Windows 包未签名，macOS 包使用临时签名，未经公证。
2. 准备可通过密钥或 SSH agent 登录的主机，确认主机指纹。客户端使用系统 OpenSSH，不处理 SSH 密码及交互式 MFA。SSH 别名应仅包含登录设置，避免附带端口转发。
3. 输入 SSH 主机和远端 OpenCode Server 的端口。SSH 用户名可留空，SSH 端口沿用系统配置。
4. 连接后添加 Linux 上的已有项目目录（支持符号链接，应用自动使用 Server 返回的规范路径），点击“打开此目录”即可开始对话。可设置启动时自动连接，恢复最近使用的项目和会话。

默认开启“服务未运行时自动启动”和“启动应用时自动连接”。填写启动前缀后，应用会先连接已有 Server，必要时启动服务。该字段接受一个可执行程序名或绝对路径，程序应能接收 `opencode serve` 及其参数。应用会通过远端登录 shell 的 PATH 查找启动器，也支持绝对路径。启动前缀使用普通文本输入，最近连接会自动回填。客户端优先复用已有服务。通过 SSH 启动的服务以后台方式运行。断开或退出客户端只关闭本地连接，Server 和远端任务继续运行。重新连接时复用已有 Server。

模型、Agent、工具和命令由所连接的 Server 提供。输入栏会恢复会话使用的 Agent 和模型，或选中服务配置中的默认项，并显示具体名称。无法确定时可以直接从列表选择。默认显示各供应商的默认模型，可按需开启“使用服务端完整模型列表”。具体功能可用性取决于 Server 的接口和配置。

## 功能

- 项目切换、会话搜索、创建、改名、分叉、压缩、归档与删除。
- 流式对话、消息队列、草稿、附件、文件引用、命令选择。
- 权限确认支持允许一次、始终允许和拒绝，结果由 Server 处理。支持提问回复、消息重试、编辑、撤销与恢复。
- 文件浏览和搜索、只读预览、会话及 Git 差异。
- 服务端终端、工具状态、工作树查看。
- 断线重连、连接记录、浅色与深色外观。

Enter 发送，Shift+Enter 换行。空输入框按 ↑ 载入最近一次输入。Ctrl / ⌘ + N 打开新会话，K 搜索会话，B 切换侧栏。`@` 引用文件，`/` 选择命令。

附件会随消息发送到远端。撤销与恢复可能修改远端项目文件。终端关闭面板后仍可运行，点击“结束终端”会停止对应进程。应用不提供独立的 Git 提交、推送或插件安装面板。

## 本地数据

界面资源随应用打包，SSH 转发与本地接口仅监听回环地址。应用不提供遥测、云同步、分享或自动更新，模型请求由所连接的 Server 处理。

连接参数、项目路径、最近会话和偏好保存在应用用户目录的 `profiles.json`。启动前缀以普通文本保存，旧版本保存的前缀会自动迁移。删除连接记录可移除对应的本地设置。应用不主动保存聊天正文，退出后草稿和待发送队列不会恢复。

## 构建

需要 Node.js 22+。依赖安装可能访问 npm 和 Electron 下载服务。

```sh
npm ci
npm run build
npm start
npm test
npm run test:ui
npm ci --prefix test/transport --ignore-scripts
npm run test:transport
```

UI 测试使用模拟服务，传输测试使用临时回环 SSH 服务器与一次性密钥，验证启动服务后断开、重连和隧道意外中断时服务仍然存活。

```sh
npm run dist
node test/packaged-mac.cjs
```

可分别运行 `npm run dist:mac` 和 `npm run dist:win`。打包脚本使用本机 Electron 缓存或 `ELECTRON_CACHE_DIR` 中的分发 ZIP，校验摘要后构建，不自动下载或发布。Electron 版本与依赖版本见锁文件。Windows 包为交叉构建，仍需在 Windows 上验证运行。

## 源码来源

本项目使用 [OpenChamber](https://github.com/openchamber/openchamber) 的部分源码，配合本地 Electron 外壳、SSH 连接管理和中文工作区。保留上游 MIT 声明，来源提交和文件摘要记录在 `vendor/manifest.json`。构建所需上游文件已包含在 `vendor/openchamber`，无需克隆完整上游仓库。
