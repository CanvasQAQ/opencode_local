# Align 插件开发 · API 2

普通插件用一个 `manifest.json` 和一个 `index.js` 就能运行。开发和安装都不需要客户端源码或 npm 依赖。目录示例可直接加载。

## 试运行

1. 打开项目，进入「插件管理 → 从目录加载」，选择 `template`，核对权限并确认。它只申请修改草稿。
2. 打开「插件命令」，搜索「插入提示词」。执行后查看输入框，插件不会发送消息。用插件设置按钮更改提示词后再试一次。
3. 复制 `template` 为新目录，修改清单里的 `id` 和 `name`。加载新目录即可并存。客户端运行上一次加载的副本，改代码后展开该插件，点击「重新加载」。新增权限时要再次确认。
4. 分享前更新 `version`。在 SDK 目录下用 Node.js 22 或更新版本运行以下命令。

```sh
node pack.cjs template
node pack.cjs examples/session-summary
node pack.cjs examples/status-demo
node pack.cjs examples/host-status
```

打包时可用第二个参数指定输出目录，默认为 `dist/`。只需发送对应的 `.chamber-plugin` 文件。接收者可拖入插件管理窗口，或选择「从文件安装」，核对权限后确认。同一 ID 代表同一插件，更新时保持 ID 不变。

[会话速览](examples/session-summary/index.js) 展示了会话菜单、消息菜单、侧面板、设置和事件。会话统计只包含客户端已经加载的消息。开发时可让编辑器加载 [api.d.ts](api.d.ts) 查看补全。复制模板到其他层级后相应调整注释中的相对路径。

[状态栏演示](examples/status-demo/index.js) 使用模拟数据，无需额外权限。从目录加载 `examples/status-demo` 后，将指针停在左下角的进度环上查看完成度。点击后选「自动演示」可每秒更新进度和折线图，再点「暂停演示」停止。也可手动「推进一步」或「切换图标」。点击折线图，选「更新样本」可同时切换图表样式，选「查看详情」可查看完整数列。在命令面板执行「切换快捷入口」，可以添加或移除一个直接打开详情的图标。

[主机内存](examples/host-status/index.js) 只申请读取 Linux 主机的 `/proc/meminfo`。从目录加载 `examples/host-status` 后，首次点击左下角的「主机内存」图标，选择「授权并刷新」。同一 SSH 账号下切换项目或重连时会自动恢复。进度环每分钟更新一次，悬停查看使用率和更新时间，点击可立即刷新。在插件管理中撤销授权后，图标回到未授权状态。示例根据 `MemTotal` 和 `MemAvailable` 估算整台主机的内存占用，缺少任一字段时显示暂不可用。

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
- `permissions` 必填，按需申请。无需用户操作的后台插件可以省略 `commands`。在 `activate(api)` 中为每条命令注册同名回调。命令注册和事件订阅同步返回取消函数，`status.create` 同步返回状态项，其余 API 返回 Promise，记得 `await` 并处理失败。
- `settings` 支持 `text`（最多 4096 个字符）和 `boolean`。宿主生成设置表单，按连接、项目和插件 ID 保存。插件可以读取自己声明的设置。
- 客户端入口运行在独立 Worker 中，使用普通 JavaScript。不要写 `import`、`export` 或依赖 Node.js、DOM、React、客户端内部状态。多文件工程需自行构建成一个独立的 `index.js`，保留顶层 `function activate(api)`。打包器只读取清单、入口和显式声明的 `server.js`，整个文件不得超过 2 MB。
- 代码和默认设置对安装者可见，切勿嵌入凭据。

## 从当前主机读取数据

普通 Worker 可以通过 `api.host` 访问当前在线项目的 SSH 主机。客户端通过独立的 SSH 通道转发请求，复用同一连接上的远端 `python3 -I` 进程。无需部署 `server.js`，请求也不经过 OpenCode API。远端需要 Python 3.7 或更新版本，并允许 SSH 执行命令。

### 声明权限和访问范围

在清单中按需选择权限，并列出插件要访问的具体资源。下面的片段演示三种声明。实际插件只保留要用的部分，修改请求地址后重新打包。

```json
{
  "permissions": ["host.read", "host.exec", "host.network"],
  "host": {
    "files": ["/proc/meminfo"],
    "commands": [{ "program": "uname", "args": ["-s"] }],
    "requests": [{ "url": "https://example.com/status", "method": "GET" }]
  }
}
```

每类最多 16 项，不可重复。宿主会补全默认值，并将 `host` 序列化为 UTF-8 JSON，合计最多 4096 字节。调用时的路径、程序和参数、请求地址和方法必须与声明精确匹配。只申请必要的权限，勿在清单、设置和示例中写入密钥。

| 权限 | 声明 | 可用方法 |
| --- | --- | --- |
| `host.read` | `files` 中的文件或目录路径。省略列表时只能获取连接信息和授权状态 | `readText(path)`、`stat(path)` |
| `host.exec` | `commands` 中的程序和固定参数，至少一项 | `exec(program, args?)` |
| `host.network` | `requests` 中的完整地址和方法，至少一项 | `fetch(url, options?)` |

### 获取主机信息和授权

声明任一 `host.*` 权限后，调用 `await api.host.current()` 即可获取 `HostInfo`。其中 `id`、`name`、`host`、`user`、`sshPort` 分别为连接标识、显示名称、SSH 主机、用户名和端口。用户名可以为空，未指定端口时返回 `null`。读取这些信息无需额外授权，插件不会收到 SSH 凭据。

用 `authorized` 判断插件能否在当前主机上访问声明的资源。`authorization` 表示授权来源，兼容旧客户端时可继续只检查 `authorized`。

| `authorization` | `authorized` | 适用范围 |
| --- | --- | --- |
| `none` | `false` | 当前没有可用授权 |
| `host` | `true` | 当前 SSH 账号下的所有项目 |
| `bundled` | `true` | 当前构建的可信预装插件，启用后可在所有连接上使用已声明的资源 |

在用户主动执行的命令回调中调用 `await api.host.authorize()`。已有授权时直接返回 `true`。首次申请时，用户在 Align 内查看文件、命令和网络请求的分组摘要，可展开核对完整参数。允许返回 `true`，取消返回 `false`。未声明远端资源时调用会报错。启动、事件回调和定时器都不能主动申请授权。

- **普通插件**在同一 SSH 账号下只需授权一次。切换项目后，命令的工作目录与项目相对路径会跟随当前项目变化。建议主机级工具使用绝对路径，避免无意中运行项目目录下的同名程序。
- **授权保存在本机**，按插件包内容摘要及配置中的 SSH 主机、用户名、端口匹配。重连、切换回来、重启、重新启用或重新加载相同内容时，适用的授权会自动恢复。插件内容变化后需重新授权，即使版本号未变。
- **撤销授权**可在「插件管理」展开插件后逐条操作。卸载插件或删除同一 SSH 账号的最后一条连接记录也会清除对应授权。撤销后应停止刷新并清空已显示的数据，避免旧请求的迟到结果覆盖新状态。
- **可信预装插件**沿用客户端的启用确认，启用后无需单独申请主机授权。客户端核对预装来源及包内容是否与当前构建完全一致。手动安装、从文件替换或从开发目录加载的副本均按普通插件处理。所有插件仍须遵守清单中的资源范围和请求限制。

`api.host.onChange(callback)` 同步返回取消订阅函数，无需额外申请 `events`。Worker 就绪时会收到一次与 `current()` 同格式的快照，其中已包含恢复的授权。授权或撤销后会再次收到更新。下例需要在清单声明 `host.read`、`host.files` 中的 `/proc/meminfo` 和命令 `authorize`。完整交互见[主机内存示例](examples/host-status/index.js)。

```js
function activate(api) {
  let current
  api.host.onChange(async (host) => {
    current = host
    if (!host.authorized) {
      // 清空旧数据，显示授权入口。
      return
    }
    try {
      const text = await api.host.readText('/proc/meminfo')
      if (host !== current) return
      // 在这里解析 text 并更新状态项。
    } catch {
      if (host !== current) return
      // 显示读取失败和重试入口。
    }
  })
  api.commands.register('authorize', async () => {
    await api.host.authorize()
  })
}
```

### 操作和限制

上方三种权限的清单示例还支持以下调用。请把清单和代码里的示例网址一起换成实际地址。程序退出码和 HTTP 状态码需要插件自行检查。

```js
async function readStatus(api) {
  if (!(await api.host.current()).authorized) return
  const system = await api.host.exec('uname', ['-s'])
  if (system.code !== 0) throw Error('系统信息读取失败')
  const response = await api.host.fetch('https://example.com/status')
  if (!response.ok) throw Error('状态请求失败 HTTP ' + response.status)
  return { system: system.stdout.trim(), status: response.body }
}
```

- `await api.host.readText(path)` 读取普通 UTF-8 文本文件，拒绝符号链接。`await api.host.stat(path)` 返回 `{ type, size, mtimeMs }`，类型为 `file`、`directory` 或 `other`。符号链接归入 `other`。路径最长 512 个字符，支持绝对路径、`~/` 开头的路径和项目相对路径。禁止 `..` 路径段及控制字符。
- `await api.host.exec(program, args)` 返回 `{ code, stdout, stderr }`。程序使用简单名称或路径，工作目录是远端项目目录。参数按数组传递，不经过 Shell 展开。`args` 默认为空数组，最多 32 个固定参数，每个最多 1024 个字符。检查退出码后再解析输出。命令以远端 SSH 账号权限执行，可能修改文件、读取敏感数据或访问网络。
- `await api.host.fetch(url, { method, headers, body })` 从 SSH 主机发出请求，返回 `{ status, ok, body }`，正文为文本。选项可省略。地址必须是完整的 HTTP 或 HTTPS URL，最多 2048 个字符，不能包含凭据或片段。地址的大小写和末尾斜杠也要匹配。方法默认为 `GET`，只有 `POST` 可带 UTF-8 文本正文，最多 64 KiB。请求不跟随重定向。
- 请求头最多 32 个，合计最多 16 KiB。名称为 1 至 128 个 ASCII 字母、数字或连字符，值为可打印的 ASCII 字符。禁止逐跳、路由、代理、来源伪造及 Cookie 相关头。
- 远端操作每次限时 10 秒，同一连接最多并发 4 次，输出上限为 256 KiB。客户端不会自动重试，通道故障后至少等待 3 秒再请求。定时刷新应避免请求重叠，并为失败或取消授权提供可恢复的状态。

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

用 `node pack.cjs examples/context-images` 打包。在客户端导入包后，到「服务端」执行检测和部署。用户单独确认每次部署，部署本身不会授予 Worker 主机访问或服务器 API 权限。不要在脚本顶层执行操作，初始化逻辑放在 `activateServer` 内。脚本和设置会保存到远端项目，勿嵌入密钥。服务端运行时拥有服务账号的系统权限。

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

## 侧栏底部的状态项

在 `activate` 里调用 `api.status.create` 即可添加图标。试用下例时，先在清单的 `commands` 中声明 `{ "id": "advance", "title": "推进一步" }`。每次点击增加 10 个百分点，到达 100% 后再点击可归零。

```js
async function activate(api) {
  let value = 30
  function display() {
    return {
      icon: { type: 'ring', value, max: 100 },
      tooltip: '模拟进度 ' + value + '%',
    }
  }
  const item = api.status.create({
    id: 'progress',
    location: 'sidebar.footer',
    title: '进度示例',
    ...display(),
    onClick: { type: 'command', command: 'advance' },
  })
  await item.ready
  api.commands.register('advance', async () => {
    value = value === 100 ? 0 : value + 10
    await item.update(display())
  })
}
```

- `id` 遵循命令 ID 的命名规则，在同一插件内保持唯一、稳定。`title` 用于标识图标，最多 80 个字符。新增状态项默认显示，用户可调整显隐和顺序。空间不足时可从左下角个人菜单访问。
- 每个 Worker 最多同时创建 8 项。状态项跟随当前在线的 OpenCode 项目，Worker 停止后自动清除。宿主合并连续更新，每个 Worker 每秒最多刷新 10 次。尽量在数据变化时再更新。
- `await item.ready` 确认创建成功。`await item.update(patch)` 可改 `title`、`icon`、`tooltip`、`onClick`，省略的字段保持原值。嵌套对象需要完整传入。传 `tooltip: null` 或 `onClick: null` 可清除相应交互。
- `await item.dispose()` 移除状态项，可重复调用。移除后再调用 `update` 会失败。同一状态项的操作按调用顺序执行。
- 状态项由客户端统一绘制。插件提供展示内容并处理命令，无法注入 HTML、CSS 或脚本。客户端 Worker 不能直接联网。兼容较早的 API 2 客户端时，先检查 `api.status` 是否存在。

### 图标

`icon` 是一个带 `type` 的对象，通用可选字段有 `badge`（最多 3 个字符）和 `color`（`default`、`muted`、`accent`、`success`、`warning`、`danger`）。可用类型和参数如下表所示。

| `type` | 参数 |
| --- | --- |
| `icon` | `name` 使用上文列出的命令图标名，未知名称显示 `puzzle` |
| `ring`、`bar`、`segments` | `value` 和 `max`，分别绘制进度环、进度条、分段进度 |
| `sparkline`、`bars` | `values` 数组，分别绘制折线图、柱状图 |
| `text` | `text` 最多 4 个字符 |
| `spinner` | 无额外参数，由宿主播放动画 |
| `vector` | `shapes` 为 1 至 16 个图形组成的数组 |

进度值需满足 `0 ≤ value ≤ max` 和 `0 < max ≤ 10¹²`。图表数列可含 1 至 64 个数，绝对值不超过 10¹²。这些限制也适用于浮层中的进度和图表。

自绘图标使用 24 × 24 坐标系。每个图形支持可选的 `color` 和 `filled`（布尔值），坐标范围 0 至 24，尺寸大于 0 且不超过 24。支持四种图形。

| `type` | 参数 |
| --- | --- |
| `line` | `x1`、`y1`、`x2`、`y2` |
| `circle` | `cx`、`cy`、`r` |
| `rect` | `x`、`y`、`width`、`height` |
| `polyline` | `points` 包含 2 至 32 个 `[x, y]` 坐标对 |

### 悬浮提示和点击

- `tooltip` 接受纯文本或 `{ title?, text?, content? }`，对象中至少提供一个字段。悬浮或键盘聚焦只显示预览，不触发命令。省略 `onClick` 时，点击可展开预览内容。
- `onClick` 接受 `{ type: 'command', command }` 直接执行命令，或 `{ type: 'popover', title?, content }` 打开浮层。命令和浮层内按钮只能引用本插件在清单中声明的命令 ID。
- `content` 包含 1 至 20 个内容块。标题、行标签和按钮名称最多 80 个字符，行值最多 120 个字符。`text` 及纯文本提示最多 1000 个字符，可换行。其余文本均为单行。

| 内容块 | 字段 |
| --- | --- |
| `text` | `text` |
| `row` | `label` 和字符串 `value` |
| `progress` | `value` 和 `max` |
| `chart` | `values` |
| `divider` | 无额外字段 |
| `button` | `title` 和 `command`，仅用于点击浮层 |

## 权限与事件

插入草稿、保存文件、回复审批和请求主机授权都需要用户主动执行命令。每次执行只能尝试其中一项一次，须在命令回调返回前调用，最长 30 秒，切换会话后失效。一次命令可额外调用一次 `ui.show`。需要连续操作时，可以用 `ui.show` 显示下一步按钮。后台事件回调可用于更新统计或发送通知，不能主动打开视图。

| 清单权限 | 对应方法 | 范围 |
| --- | --- | --- |
| 无需额外权限 | `commands.register`、`settings.get`、`ui.show`、`status.create` | 自己的命令、设置、视图和状态项 |
| `project.read` | `projects.current()` | 当前项目目录 |
| 任一 `host.*` | `host.current()`、`host.onChange(callback)`、`host.authorize()` | 当前 SSH 连接信息与适用的授权 |
| `host.read` | `host.readText(path)`、`host.stat(path)` | 授权后访问清单列出的远端路径 |
| `host.exec` | `host.exec(program, args?)` | 授权后执行清单列出的远端程序和固定参数 |
| `host.network` | `host.fetch(url, options?)` | 授权后从远端访问清单列出的地址和方法 |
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
