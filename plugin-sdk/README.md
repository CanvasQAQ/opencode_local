# OpenCode Local 插件开发 · API 2

普通插件用一个 `manifest.json` 和一个 `index.js` 就能运行。开发和安装都不需要客户端源码、发布私钥或 npm 依赖。目录示例可直接加载。

## 试运行

1. 打开项目，进入「插件管理 → 从目录加载」，选择 `template`，核对权限并确认。它只申请修改草稿。
2. 打开「插件命令」，搜索「插入提示词」。执行后查看输入框，插件不会发送消息。用插件设置按钮更改提示词后再试一次。
3. 复制 `template` 为新目录，修改清单里的 `id` 和 `name`。加载新目录即可并存。客户端运行上一次加载的副本，改代码后展开该插件，点击「重新加载」。新增权限时要再次确认。
4. 分享前更新 `version`。在 SDK 目录下用 Node.js 22 或更新版本运行以下命令。

```sh
node pack.cjs template
node pack.cjs examples/session-summary
```

只需发送 `dist/` 下对应的 `.chamber-plugin` 文件。接收者可拖入插件管理窗口，或选择「从文件安装」。未签名包需要用户确认。输出目录可作为第二个参数指定。同一 ID 代表同一插件，更新时保持 ID 不变。

[会话速览](examples/session-summary/index.js) 展示了会话菜单、消息菜单、侧面板、设置和事件。会话统计只包含客户端已经加载的消息。开发时可让编辑器加载 [api.d.ts](api.d.ts) 查看补全。复制模板到其他层级后相应调整注释中的相对路径。

## 清单与入口

```json
{
  "api": 2,
  "id": "my-notes",
  "name": "项目笔记",
  "version": "1.0.0",
  "permissions": [],
  "commands": [
    { "id": "show", "title": "查看笔记", "icon": "book", "menu": ["sidebar.panel"] }
  ],
  "settings": [
    { "key": "note", "title": "笔记", "type": "text", "default": "我的待办" }
  ]
}
```

```js
function activate(api) {
  api.commands.register('show', async () => {
    const text = await api.settings.get('note')
    await api.ui.show({ title: '项目笔记', text, view: 'sidebar' })
  })
}
```

- 插件、命令和设置 ID 以英文字母开头，后面可以包含数字、下划线、点、连字符，最多 64 个字符，避开原型属性和保留 ID `permission-review`。版本使用三段数字。
- `permissions` 必填，按需申请。后台插件可以省略 `commands`。在 `activate(api)` 中为每条命令注册同名回调。注册和事件订阅同步返回取消函数，其他 API 返回 Promise，记得 `await` 并处理失败。
- `settings` 支持 `text`（最多 4096 个字符）和 `boolean`。宿主生成设置表单，按连接、项目和插件保存。插件可以读取自己声明的设置。签名与未签名版本的数据分开存储。
- 客户端入口运行在独立 Worker 中，使用普通 JavaScript。不要写 `import`、`export` 或依赖 Node.js、DOM、React、客户端内部状态。多文件工程需自行构建成一个独立的 `index.js`，保留顶层 `function activate(api)`。打包器只读取清单、入口和显式声明的 `server.js`，整个文件不得超过 2 MB。
- 代码和默认设置对安装者可见，切勿嵌入凭据。普通插件无需签名。签名也不会授予 Worker 额外权限。原生审批扩展使用保留 ID `permission-review`，在客户端源码仓库执行 `npm run plugin:build` 即可免签打包。

## 可选的服务端脚本

双端插件仍使用 API 2。可参考 SDK 中的 `examples/context-images`。只需要服务端功能时，客户端入口可写成 `function activate(api) {}`。在清单中增加以下字段即可启用模型规则编辑。

```json
{
  "server": {
    "entry": "server.js",
    "imageLimitKey": "limits",
    "settings": [{ "key": "limits", "type": "modelLimits", "title": "每次请求的图片上限" }]
  }
}
```

`server.js` 使用顶层 `async function activateServer(input, settings)`，返回 OpenCode 服务端钩子对象。不要写静态导入或导出，宿主会创建模块入口。第一项参数是 OpenCode 提供的插件上下文，第二项是部署时保存的项目设置。上例中 `settings.limits` 是以完整 `providerID/modelID` 为键、1 至 9999 整数为值的对象。未设置的模型不在对象内。服务端支持零或一组 `modelLimits`。仅用于图片数量规则时填写 `imageLimitKey`，使客户端可在发送前提示本轮图片超限。没有服务端设置时只需声明 `entry`。

用 `node pack.cjs examples/context-images` 打包。在客户端导入包后，到「服务端」执行检测和部署。用户单独确认每次部署，Worker 不会得到 SSH 或服务器 API 权限。不要在脚本顶层执行操作，初始化逻辑放在 `activateServer` 内。脚本和设置会保存到远端项目，勿嵌入密钥。服务端运行时拥有服务账号的系统权限。

宿主会在钩子初始化后注册 `chamber-managed-<插件 ID>` 命令用于核对加载的包与规则，插件请勿占用此前缀。「已加载」表示客户端核对了运行标记和远端文件，仍需单独验证具体模型与钩子的行为。宿主读取 `server.js` 时只进行语法检查，不在客户端运行服务端脚本。

## 入口与展示

按 `⌘ Shift P` 或 `Ctrl Shift P` 打开命令面板。只面向消息、审批请求的命令需要从对应对象的菜单触发。用 `menu` 数组声明额外入口。只想出现在命令面板时可省略 `menu`。

| 位置 | 合适的用途 |
| --- | --- |
| `composer.toolbar` | 输入框快捷操作，用户可固定到工具栏。可用 `pinned: true` 建议初始固定 |
| `message.context` | 当前消息的操作，如字数统计 |
| `session.context` | 指定会话的操作，如导出 |
| `sidebar.panel` | 侧栏入口，如收藏 |
| `inspector.panel` | 右侧面板入口，如会话速览 |
| `permission.actions` | 待审批请求上的辅助操作 |
| `page` | 侧栏中的独立页面入口，建议用 `view: 'page'` 展示大视图 |

每条命令可选一个 `when` 条件。可用值为 `project.exists`、`session.exists`、`message.user`、`message.assistant`、`selection.exists`。条件控制显示，读取上下文仍要申请权限。回调接收按权限过滤的 `{ session, message, selection, permission }`，按入口取用，字段可能缺失。操作右键选中的会话要用 `context.session`，当前打开的会话可能不同。

`icon` 可用 `puzzle`、`file`、`download`、`languages`、`star`、`pencil`、`panel`、`terminal`、`bell`、`copy`、`book`、`chart`。展示内容调用 `api.ui.show({title, text, view, actions})`，`view` 可选 `panel`、`page`、`sidebar`、`dialog`（默认）。标题最多 100 个字符，正文使用纯文本，最多 512000 个字符。可选的 `actions` 是 `{title, command}` 数组，最多 8 项，只引用本插件已注册的命令。

## 权限与事件

插入草稿、保存文件、回复审批都需要用户主动执行命令。每次执行只能尝试其中一项一次，须在命令回调返回前调用，最长 30 秒，切换会话后失效。一次命令可额外调用一次 `ui.show`。需要连续操作时，可以用 `ui.show` 显示下一步按钮。后台事件回调可用于更新统计或发送通知，不能主动打开视图。

| 清单权限 | 对应方法 | 范围 |
| --- | --- | --- |
| 无需额外权限 | `commands.register`、`settings.get`、`ui.show` | 自己的命令、设置和展示 |
| `project.read` | `projects.current()` | 当前项目目录 |
| `session.read` | `sessions.current()`、`sessions.list()` | 可见会话的 ID 和标题 |
| `message.read` | `messages.list(sessionID?)` | 已加载消息的文本和角色 |
| `composer.read`、`composer.write` | `composer.get()`、`composer.insert(text)` | 分别读取和插入草稿，单次插入最多 64000 个字符 |
| `storage` | `storage.get(key)`、`storage.set(key, value)` | 本插件 JSON 数据，键用 1 至 100 个英文字母、数字、下划线、点或连字符，单项序列化后最多 256000 个字符 |
| `theme` | `theme.current()` | `light` 或 `dark` |
| `notification.send` | `notifications.send({title,body})` | 应用内通知 |
| `file.read` | `files.read(relativePath)` | 路径须匹配当前项目预览的文本文件 |
| `file.save` | `files.save(filename,text)` | 用户选择本地位置，纯文件名，支持 txt、md、json、csv，最多 4 MB |
| `permission.read` | `permissions.list()` | 待审批请求，排除交互提问 |
| `permission.reply` 和 `permission.read` | `permissions.reply(id, reply)` | 用户确认后回复 `once` 或 `reject` |
| `events` | `events.on(name, callback)` | 还需事件涉及的读取权限 |

事件包括 `project.changed`、`session.created`、`session.changed`、`session.idle`、`message.received`、`permission.requested`、`settings.changed`。例如声明 `events`、`session.read`、`notification.send` 后可在 `activate` 内订阅任务完成。

```js
api.events.on('session.idle', async (session) => {
  await api.notifications.send({ title: '任务完成', body: session.title })
})
```
