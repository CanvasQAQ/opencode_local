# OpenChamber 界面引入评估

2026-12-15 · OpenChamber v1.24.2 · `614d7f76e581a132a86575c03d3fa9aad5e624b6`

**结论**　已接入的按钮、单行输入框、Slot、类名工具和两份静态主题未发现新增外发路径。完整应用含访问第三方服务的代码，以下风险均已通过排除相应模块规避。所列请求没有显示会上传聊天正文或项目文件。

## 可能对外发送的信息

| 编号 | 风险与触发条件 | 本地处理 |
| --- | --- | --- |
| UI-01 中 | 原版[模型列表](https://github.com/openchamber/openchamber/blob/614d7f76e581a132a86575c03d3fa9aad5e624b6/packages/ui/src/components/model-picker/ModelPickerList.tsx#L732)使用供应商图标。[图标加载逻辑](https://github.com/openchamber/openchamber/blob/614d7f76e581a132a86575c03d3fa9aad5e624b6/packages/ui/src/hooks/useProviderLogo.ts#L65-L127)在本地图标缺失或加载失败时可能向 models.dev 请求 SVG，路径包含处理后的供应商标识，可能暴露内部命名。 | 沿用本地模型列表，未引入图标加载器。 |
| UI-02 中 | 原版[服务端更新检查](https://github.com/openchamber/openchamber/blob/614d7f76e581a132a86575c03d3fa9aad5e624b6/packages/web/server/lib/package-manager.js#L124-L150)会向[更新服务](https://github.com/openchamber/openchamber/blob/614d7f76e581a132a86575c03d3fa9aad5e624b6/packages/web/server/lib/package-manager.js#L22)提交版本、设备类型、系统和架构。该函数在 reportUsage 未明确为 false 时还会带安装 ID，可关联多次请求。 | 未引入原版 Web 服务、更新器或使用情况上报。 |
| UI-03 低 | 原版[配置模块](https://github.com/openchamber/openchamber/blob/614d7f76e581a132a86575c03d3fa9aad5e624b6/packages/ui/src/stores/useConfigStore.ts#L623-L654)获取模型元数据时可在代理失败后直接访问 models.dev/api.json，第三方可看到请求来源。 | 保留现有 SSH 通道和指定 Server 的模型配置。 |

## 已验证的范围

- [构建入口](scripts/build.cjs#L43)检查实际依赖清单，在写出产物前拒绝直接打包 upstream 目录和清单外的上游文件。[样式构建](scripts/openchamber.cjs#L13)核对六个新增文件的 SHA-256，仅将选定的十六进制颜色写入样式。新增的四项 npm 依赖与上游 bun.lock 的版本和 SHA-512 一致。安装依赖可能访问 npm。
- [Electron 主进程](desktop/main.cjs#L88)保留本机来源限制、进程隔离和禁止新窗口的设置。[内容安全策略](desktop/server.cjs#L24)仅允许内嵌图片或 Blob，连接限于本机应用及其 WebSocket。核对依据为 [Electron 安全建议](https://www.electronjs.org/docs/latest/tutorial/security)。
- [Electron 测试](test/ui.cjs#L64)使用临时用户目录和本机模拟服务。另一个端口模拟不可信来源，跨域请求和图标加载均未命中该服务。检查了渲染进程资源记录与明暗主题切换。43 项单元测试通过。
- 本次检查针对 macOS 开发构建及上述交互。没有进行 Windows 实机测试、系统级全流量抓包或远端 Server 审计。聊天、附件、工具调用仍可经现有通道到达指定 Server，后续外发由远端配置决定。
