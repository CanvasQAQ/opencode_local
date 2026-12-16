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
export interface PluginAPI {
  commands: { register(id: string, handler: Handler<Context>): Remove }
  events: { on<K extends keyof Events>(name: K, handler: Handler<Events[K]>): Remove }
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
