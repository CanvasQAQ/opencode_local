import './approval.css'
import { normalizeRules, commandSuggestions } from './rules.cjs'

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

export function Toggle({ label, detail, checked, change }) {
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

function Scope({ id, directory, project, onChange }) {
  if (!Select)
    return (
      <Toggle label="应用到项目全部会话" detail={directory} checked={project} change={onChange} />
    )
  return (
    <div className="ruleToggle">
      <span>生效范围{directory && <small title={directory}>{directory}</small>}</span>
      <Select
        label="生效范围"
        value={project ? 'project' : 'session'}
        onChange={(scope) => onChange(scope === 'project')}
        options={[
          { value: 'project', label: '项目全部会话' },
          { value: 'session', label: '当前会话及子会话', disabled: !id },
        ]}
      />
    </div>
  )
}

function RuleDialog({ title, toggle, children, close, submit, action, detail }) {
  const dialog = useRef()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useLayoutEffect(() => {
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [])
  async function confirm(event) {
    event.preventDefault()
    if (saving || !submit) return
    setError('')
    setSaving(true)
    try {
      await submit()
      close()
    } catch (e) {
      setError(e.message)
      setSaving(false)
    }
  }
  return (
    <dialog
      className="approvalSettings"
      ref={dialog}
      aria-label={title}
      onCancel={(e) => (saving ? e.preventDefault() : close())}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <form onSubmit={confirm}>
        <header className="row">
          <ShieldCheck size={18} />
          <h3>{title}</h3>
          <div className="spacer" />
          {toggle}
          <button
            type="button"
            className="icon"
            aria-label="关闭窗口"
            onClick={close}
            disabled={saving}
          >
            <X size={16} />
          </button>
        </header>
        {children}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {submit && (
          <footer className="row">
            {detail && <small>{detail}</small>}
            <div className="spacer" />
            <Button variant="ghost" type="button" onClick={close} disabled={saving}>
              取消
            </Button>
            <Button type="submit" disabled={saving}>
              {action}
            </Button>
          </footer>
        )}
      </form>
    </dialog>
  )
}

export function ruleTitle({ adding, compound }) {
  return adding ? '添加快速规则' : compound ? '启用组合命令' : '启用已有规则'
}

export function AddRule({ plan, rules, save, close, project, id }) {
  const [all, setAll] = useState(project)
  const [prefixes, setPrefixes] = useState(plan.defaultPrefixes)
  const { choices, directories, compound, match, adding } = plan
  const action = adding ? (rules.enabled ? '添加并批准' : '添加并启用') : '启用并批准'
  return (
    <RuleDialog
      title={ruleTitle(plan)}
      close={close}
      action={action}
      submit={() => save(plan.select(prefixes), all)}
    >
      <div className="rulesBody quickRule">
        {directories.map((path) => (
          <div className="ruleLine" key={path}>
            <span>外部目录</span>
            <code>{path}</code>
          </div>
        ))}
        {choices.map(({ exact, prefix }, index) => (
          <div className="rulePair" key={exact[0]}>
            {prefix ? (
              [prefix, exact.join('\n')].map((value) => (
                <label className="ruleLine" key={value}>
                  <input
                    type="radio"
                    name={'rule-' + index}
                    checked={prefixes.includes(prefix) === (value === prefix)}
                    onChange={() =>
                      setPrefixes((prev) =>
                        value === prefix ? [...prev, prefix] : prev.filter((p) => p !== prefix),
                      )
                    }
                  />
                  <span>{value === prefix ? '命令前缀' : '完整命令'}</span>
                  <code>{value}</code>
                </label>
              ))
            ) : (
              <div className="ruleLine">
                <span>完整命令</span>
                <code>{exact[0]}</code>
              </div>
            )}
          </div>
        ))}
        {!adding && (
          <div className="ruleLine">
            <span>已有规则</span>
            <code>{match.source || match.label}</code>
          </div>
        )}
        {compound && <p>同时启用组合命令，每一步都匹配才批准。</p>}
        <Scope id={id} project={all} onChange={setAll} />
      </div>
    </RuleDialog>
  )
}

function ExtractRules({ commands, change, sample, setSample }) {
  const suggestion = commandSuggestions(sample)
  const saved = lines(commands)
  const prefixes = suggestion?.prefixes.filter((p) => !saved.includes(p)) || []
  const exact = suggestion?.exact.filter((c) => !saved.includes(c)) || []
  return (
    <details className="ruleBuilder">
      <summary>从命令提取规则</summary>
      <textarea
        aria-label="命令原文"
        rows={3}
        value={sample}
        spellCheck={false}
        placeholder={'env CI=1 npm run test -- src/a\ngit status --short'}
        onChange={(e) => setSample(e.target.value)}
      />
      <div className="ruleChoices">
        {prefixes.map((prefix) => (
          <button type="button" key={prefix} onClick={() => change(merge([...saved, prefix]))}>
            <Plus size={13} />
            <code>{prefix}</code>
          </button>
        ))}
        {!!exact.length && (
          <button type="button" onClick={() => change(merge([...saved, ...exact]))}>
            添加精确规则
          </button>
        )}
      </div>
    </details>
  )
}

function Records({ records }) {
  if (!records.length) return <p className="dim">本项目暂无批准记录</p>
  return [...records].reverse().map((r, i) => (
    <div className="ruleRecord" key={i}>
      <div className="row">
        <time>{new Date(r.time).toLocaleTimeString('zh-CN', { hour12: false })}</time>
        {r.permission}
        <div className="spacer" />
        {r.state}
      </div>
      {r.rule && <code>{r.rule}</code>}
      {r.source && r.source !== r.rule && <small>命中 {r.source}</small>}
    </div>
  ))
}

export function History({ records, close, toggle }) {
  return (
    <RuleDialog title="批准记录" close={close} toggle={toggle}>
      <div className="rulesBody approvalHistory">
        <Records records={records} />
      </div>
    </RuleDialog>
  )
}

export function Settings({ rules, save, close, records, directory, legacy, project, id }) {
  const [sample, setSample] = useState('')
  const [form, setForm] = useState(() => ({
    ...rules,
    project,
    reviewCommands: merge(rules.reviewCommands),
    directories: merge(rules.directories),
    commands: merge(rules.commands),
  }))
  const [tab, setTab] = useState('常规')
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
  function submit() {
    if (form.enabled && !form.project && !id) throw Error('请先打开会话，或选择项目全部会话')
    return save(readForm(form), form.project)
  }
  return (
    <RuleDialog
      title="快速批准"
      toggle={toggle('enabled', '启用快速批准')}
      close={close}
      submit={submit}
      action="保存规则"
      detail={
        form.enabled ? (form.project ? '项目全部会话' : '当前会话及子会话') : '自动批准已关闭'
      }
    >
      <nav aria-label="快速批准设置">
        {['常规', '命令', '记录'].map((name) => (
          <button key={name} type="button" aria-pressed={tab === name} onClick={() => setTab(name)}>
            {name}
          </button>
        ))}
      </nav>
      <div className="rulesBody" key={tab}>
        {tab === '常规' && (
          <>
            <Scope
              id={id}
              directory={directory}
              project={form.project}
              onChange={(v) => field('project', v)}
            />
            {toggle('readFiles', '查看和搜索文件')}
            {toggle('editFiles', '创建和编辑文件')}
            {toggle('readOnlyCommands', '自动批准常用查询命令', 'pwd、ls 和部分 Git 查询。')}
            {toggle(
              'development',
              '信任项目开发命令',
              '包括构建、测试、包管理和文件操作。项目脚本可执行任意代码。',
            )}
            {area('directories', '自动批准的外部目录', '每行一个目录的绝对路径', 2)}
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
                导入旧连接的命令和目录
              </button>
            )}
          </>
        )}
        {tab === '命令' && (
          <>
            {toggle(
              'compound',
              '逐条检查组合命令',
              '支持换行、续行、&& 和常用 env 前缀。每条都匹配才批准。',
            )}
            {area('commands', '自动批准的命令', 'npm run test *\nexample-tool check *', 5)}
            <small>每行一条。末尾加空格和 * 匹配可变参数。</small>
            <ExtractRules
              commands={form.commands}
              change={(v) => field('commands', v)}
              sample={sample}
              setSample={setSample}
            />
            {area('reviewCommands', '始终审核的命令', 'npm install *', 2)}
          </>
        )}
        {tab === '记录' && <Records records={records} />}
      </div>
    </RuleDialog>
  )
}
