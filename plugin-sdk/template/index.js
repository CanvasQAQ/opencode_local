/** @param {import('../api').PluginAPI} api */
function activate(api) {
  api.commands.register('insert', async () => {
    const prompt = await api.settings.get('prompt')
    if (typeof prompt === 'string' && prompt.trim()) await api.composer.insert(prompt)
  })
}
