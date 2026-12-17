// Project image references are submitted as text/plain file: URLs. OpenCode
// expands them into attachments, unlike preview paths in the chat transcript.
function isImage(file) {
  return (
    /^image\//i.test(file.mime) ||
    (file.url?.startsWith('file:') &&
      /\.(?:png|jpe?g|webp|gif|avif|bmp|tiff?)$/i.test(file.filename))
  )
}

export function exceedsImageLimit(d, job, commandName, defaultModel) {
  if (!d.imageLimits?.size || !job.files.length) return
  const command = commandName && d.commands.find((item) => item.name === commandName)
  const model = command?.agent && d.agent.find((a) => a.name === command.agent)?.model
  const key =
    command?.model ||
    (model && model.providerID + '/' + model.modelID) ||
    job.model ||
    defaultModel()
  const limit = d.imageLimits.get(key)
  if (limit && job.files.filter(isImage).length > limit) return limit
}
