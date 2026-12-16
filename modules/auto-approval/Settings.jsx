import './approval.css'
import ruleFunctions from './rules.cjs'
const { normalizeRules, directoryRoot, commandSuggestions, matchApproval } = ruleFunctions

const lines = (value) =>
  value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
const merge = (items) => [...new Set(items)].join('\n')
function readForm(form) {
  return normalizeRules({
    ...form,
    directories: lines(form.directories),
    commands: lines(form.commands),
    reviewCommands: lines(form.reviewCommands),
  })
}

function Toggle({ label, detail, checked, change }) {
  return (
    <label className="ruleToggle">
      <span>
        {label}
        {detail && <small>{detail}</small>}
      </span>
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        onChange={(e) => change(e.target.checked)}
      />
    </label>
  )
}

export default function Settings({
  rules,
  seed,
  save,
  close,
  records,
  directory,
  legacy,
  project,
  id,
}) {
  const shell = ['bash', 'shell'].includes(seed?.permission)
  const original = shell ? seed.metadata?.command || '' : ''
  const [sample, setSample] = useState(original)
  const [form, setForm] = useState(() => {
    const suggestion = commandSuggestions(original)
    return {
      ...normalizeRules(rules),
      enabled: rules.enabled,
      project,
      reviewCommands: merge(rules.reviewCommands || []),
      directories: merge([
        ...(rules.directories || []),
        ...(seed?.permission === 'external_directory'
          ? (seed.patterns || []).map(directoryRoot).filter(Boolean)
          : []),
      ]),
      commands: merge([
        ...(rules.commands || []),
        ...(suggestion && !suggestion.compound ? suggestion.exact : []),
      ]),
    }
  })
  const dialog = useRef()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [tab, setTab] = useState(shell ? '命令' : '常规')
  const field = (key, value) => setForm((p) => ({ ...p, [key]: value }))
  const toggle = (key, label, detail) => (
    <Toggle {...{ label, detail }} checked={form[key]} change={(v) => field(key, v)} />
  )
  const area = (key, label, hint, rows = 3) => (
    <label className="ruleField">
      {label}
      <textarea
        aria-label={label}
        rows={rows}
        spellCheck={false}
        placeholder={hint}
        value={form[key]}
        onChange={(e) => field(key, e.target.value)}
      />
    </label>
  )
  useLayoutEffect(() => {
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [])
  async function submit(event) {
    event.preventDefault()
    setError('')
    try {
      if (form.enabled && !form.project && !id) throw Error('请先打开会话，或选择项目全部会话')
      const value = readForm(form)
      setSaving(true)
      await save(value, form.project)
      close()
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }
  const suggestion = commandSuggestions(sample)
  const prefixes = suggestion?.prefixes.filter((p) => !lines(form.commands).includes(p)) || []
  function preview() {
    if (!suggestion) return '含敏感操作或暂不支持的语法，需手动确认'
    if (!form.enabled) return '快速批准已关闭'
    if (suggestion.compound && !form.compound) return '需开启「逐条检查组合命令」'
    try {
      const request =
        original && sample === original
          ? seed
          : { permission: 'bash', patterns: [sample], metadata: { command: sample } }
      const current = readForm(form)
      if (matchApproval(request, current, directory)) return '匹配，保存后可自动批准'
      const missing = suggestion.exact.find(
        (command) =>
          !matchApproval(
            { permission: 'bash', patterns: [command], metadata: { command } },
            current,
            directory,
          ),
      )
      return missing ? '需手动确认 · ' + missing : '未全部匹配，需手动确认'
    } catch (e) {
      return e.message
    }
  }
  function add(prefix) {
    const old = lines(form.commands)
    const exact = suggestion.exact.filter(
      (c) => c === prefix.slice(0, -2) || c.startsWith(prefix.slice(0, -1)),
    )
    const remove =
      original === sample && !suggestion.compound && !(rules.commands || []).includes(original)
    field('commands', merge([...old.filter((c) => !remove || !exact.includes(c)), prefix]))
  }
  return (
    <dialog
      className="approvalSettings"
      ref={dialog}
      aria-label="快速批准"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <form onSubmit={submit}>
        <header className="row">
          <ShieldCheck size={18} />
          <h3>快速批准</h3>
          <div className="spacer" />
          {toggle('enabled', '启用快速批准')}
          <button type="button" className="icon" aria-label="关闭快速批准" onClick={close}>
            <X size={16} />
          </button>
        </header>
        <nav aria-label="快速批准设置">
          {['常规', '命令', '记录'].map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={tab === name}
              onClick={() => setTab(name)}
            >
              {name}
            </button>
          ))}
        </nav>
        <div className="rulesBody" key={tab}>
          {tab === '常规' && (
            <>
              {Select ? (
                <div className="ruleToggle">
                  <span>
                    生效范围<small title={directory}>{directory}</small>
                  </span>
                  <Select
                    label="生效范围"
                    value={form.project ? 'project' : 'session'}
                    onChange={(scope) => field('project', scope === 'project')}
                    options={[
                      { value: 'session', label: id ? '当前会话及子会话' : '请先选择会话' },
                      { value: 'project', label: '项目全部会话' },
                    ]}
                  />
                </div>
              ) : (
                toggle('project', '应用到项目全部会话', directory)
              )}
              {toggle('readFiles', '查看和搜索文件')}
              {toggle('editFiles', '创建和编辑文件')}
              {toggle('readOnlyCommands', '自动批准常用查询命令', 'pwd、ls 和部分 Git 查询。')}
              {toggle(
                'development',
                '信任项目开发命令',
                '包括构建、测试、包管理和文件操作。项目脚本可执行任意代码。',
              )}
              {area('directories', '自动批准的外部目录', '默认询问，每行一个可信目录的绝对路径', 2)}
              {legacy && (legacy.commands.length > 0 || legacy.directories.length > 0) && (
                <button
                  type="button"
                  className="ruleLink"
                  onClick={() => {
                    field('directories', merge([...lines(form.directories), ...legacy.directories]))
                    field('commands', merge([...lines(form.commands), ...legacy.commands]))
                    setTab('命令')
                  }}
                >
                  导入旧连接的命令和目录以供检查
                </button>
              )}
              <button type="button" className="ruleLink" onClick={() => setTab('命令')}>
                命令前缀与多行匹配
                <ChevronRight size={15} />
              </button>
            </>
          )}
          {tab === '命令' && (
            <>
              {toggle(
                'compound',
                '逐条检查组合命令',
                '支持换行、续行、&& 和常用 env 前缀。每条都匹配才批准。',
              )}
              <details className="ruleBuilder" open={!!original}>
                <summary>从命令提取规则</summary>
                <textarea
                  aria-label="待检查的命令"
                  rows={3}
                  value={sample}
                  spellCheck={false}
                  placeholder={'env CI=1 npm run test -- src/a\ngit status --short'}
                  onChange={(e) => setSample(e.target.value)}
                />
                {!!sample.trim() && <small role="status">{preview()}</small>}
                <div className="ruleChoices">
                  {prefixes.map((prefix) => (
                    <button
                      type="button"
                      key={prefix}
                      title={'添加前缀 ' + prefix}
                      onClick={() => add(prefix)}
                    >
                      <Plus size={13} />
                      <code>{prefix}</code>
                    </button>
                  ))}
                  {suggestion &&
                    suggestion.exact.some((s) => !lines(form.commands).includes(s)) && (
                      <button
                        type="button"
                        onClick={() =>
                          field('commands', merge([...lines(form.commands), ...suggestion.exact]))
                        }
                      >
                        添加精确规则
                      </button>
                    )}
                </div>
              </details>
              {area('commands', '自动批准的命令', 'npm run test *\nexample-tool check *')}
              <small>每行一条。末尾加空格和 * 匹配可变参数，否则完整匹配。</small>
              {area('reviewCommands', '始终审核的命令', 'npm install *', 2)}
              <small>始终审核优先。删除、重定向、管道和命令替换保留手动确认。</small>
            </>
          )}
          {tab === '记录' &&
            (!records.length ? (
              <p className="dim">本项目暂无批准记录</p>
            ) : (
              [...records].reverse().map((r, i) => (
                <div className="ruleRecord" key={i}>
                  <div className="row">
                    {r.permission}
                    <div className="spacer" />
                    {r.state}
                  </div>
                  {r.rule && <code>{r.rule}</code>}
                </div>
              ))
            ))}
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <footer className="row">
          <small>{form.project ? '项目全部会话' : '当前会话及子会话'} · 仅允许一次</small>
          <div className="spacer" />
          <Button variant="ghost" type="button" onClick={close}>
            取消
          </Button>
          <Button type="submit" disabled={saving}>
            保存规则
          </Button>
        </footer>
      </form>
    </dialog>
  )
}
