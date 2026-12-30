// Optional editor hints for index.js. No imports are needed at runtime.
type JSONValue = boolean | number | string | null | JSONValue[] | { [key: string]: JSONValue }
type Remove = () => void
type Handler<T> = (context: T) => void | Promise<void>
export interface Session {
  id: string
  title: string
  parentID?: string
}
export interface Message {
  id: string
  sessionID: string
  role: 'user' | 'assistant'
  text: string
}
export interface Permission {
  id: string
  sessionID: string
  permission: string
  patterns: string[]
  command?: string
}
export interface Context {
  session?: Session
  message?: Message
  permission?: Permission
  selection?: string
}
export interface Events {
  'project.changed': { directory: string }
  'session.created': Session
  'session.changed': Session | null
  'session.idle': Session
  'message.received': Message
  'permission.requested': Permission
  'settings.changed': Record<string, never>
}
export type StatusColor = 'default' | 'muted' | 'accent' | 'success' | 'warning' | 'danger'
export type StatusShape = { color?: StatusColor; filled?: boolean } & (
  | { type: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { type: 'circle'; cx: number; cy: number; r: number }
  | { type: 'rect'; x: number; y: number; width: number; height: number }
  | { type: 'polyline'; points: [number, number][] }
)
export type StatusIcon = { color?: StatusColor; badge?: string } & (
  | { type: 'icon'; name: string }
  | { type: 'ring' | 'bar' | 'segments'; value: number; max: number }
  | { type: 'sparkline' | 'bars'; values: number[] }
  | { type: 'text'; text: string }
  | { type: 'spinner' }
  | { type: 'vector'; shapes: StatusShape[] }
)
export type StatusDisplayBlock =
  | { type: 'text'; text: string }
  | { type: 'row'; label: string; value: string }
  | { type: 'progress'; value: number; max: number }
  | { type: 'chart'; values: number[] }
  | { type: 'divider' }
export type StatusBlock = StatusDisplayBlock | { type: 'button'; title: string; command: string }
export type StatusTooltip =
  | string
  | { title?: string; text?: string; content?: StatusDisplayBlock[] }
export type StatusClick =
  | { type: 'command'; command: string }
  | { type: 'popover'; title?: string; content: StatusBlock[] }
export interface StatusOptions {
  id: string
  location: 'sidebar.footer'
  title: string
  icon: StatusIcon
  tooltip?: StatusTooltip
  onClick?: StatusClick
}
export interface StatusPatch {
  title?: string
  icon?: StatusIcon
  tooltip?: StatusTooltip | null
  onClick?: StatusClick | null
}
export interface StatusItem {
  ready: Promise<void>
  update(patch: StatusPatch): Promise<void>
  dispose(): Promise<void>
}
export interface HostInfo {
  id: string
  name: string
  host: string
  user: string
  sshPort: number | null
  /** True when this plugin can use its declared resources on the active host. */
  authorized: boolean
  /** Saved access for this SSH login applies across projects. */
  authorization: 'none' | 'host' | 'bundled'
}
export type HostFetchOptions = { headers?: Record<string, string> } & (
  | { method?: 'GET'; body?: never }
  | { method: 'POST'; body?: string }
)
export interface PluginAPI {
  commands: { register(id: string, handler: Handler<Context>): Remove }
  events: { on<K extends keyof Events>(name: K, handler: Handler<Events[K]>): Remove }
  status: { create(options: StatusOptions): StatusItem }
  host: {
    current(): Promise<HostInfo>
    /** Receives an initial snapshot and updates when access is granted or revoked. */
    onChange(handler: Handler<HostInfo>): Remove
    /** Call from a user command. Returns true without prompting if access already applies. */
    authorize(): Promise<boolean>
    readText(path: string): Promise<string>
    stat(
      path: string,
    ): Promise<{ type: 'file' | 'directory' | 'other'; size: number; mtimeMs: number }>
    exec(
      program: string,
      args?: string[],
    ): Promise<{ code: number; stdout: string; stderr: string }>
    fetch(
      url: string,
      options?: HostFetchOptions,
    ): Promise<{ status: number; ok: boolean; body: string }>
  }
  ui: {
    show(content: {
      title: string
      text: string
      view?: 'panel' | 'page' | 'sidebar' | 'dialog'
      actions?: { title: string; command: string }[]
    }): Promise<unknown>
  }
  settings: { get(key: string): Promise<boolean | string> }
  projects: { current(): Promise<{ directory: string }> }
  sessions: { current(): Promise<Session | null>; list(): Promise<Session[]> }
  messages: { list(sessionID?: string): Promise<Message[]> }
  composer: { get(): Promise<string>; insert(text: string): Promise<unknown> }
  storage: {
    get(key: string): Promise<JSONValue | undefined>
    set(key: string, value: JSONValue): Promise<unknown>
  }
  theme: { current(): Promise<'light' | 'dark'> }
  notifications: { send(info: { title: string; body?: string }): Promise<unknown> }
  files: {
    read(relativePath: string): Promise<string>
    save(name: string, text: string): Promise<unknown>
  }
  permissions: {
    list(): Promise<Permission[]>
    reply(id: string, reply: 'once' | 'reject'): Promise<unknown>
  }
}
