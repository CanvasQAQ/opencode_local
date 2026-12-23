export function LocalRows({ rows }) {
  return rows.map((row) => (
    <article key={row.id} className="localRow" data-message={row.id}>
      <small>
        {row.role === 'user' ? '你' : '助手'}
        {row.created > 0 && ' · ' + new Date(row.created).toLocaleString()}
      </small>
      <div>{row.text}</div>
    </article>
  ))
}
