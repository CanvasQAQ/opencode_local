import { useLayoutEffect } from 'react'
import { promptSettings } from './sessions.mjs'
import { createConsultation, nextPrompt, acceptReply, end, resume } from './consultation.mjs'
import { checkSource, readSnapshot, requestTurn, deliveryParts } from './consultation-api.mjs'

const pause = () => new Promise((resolve) => setTimeout(resolve, 1000))

// The draft is already keyed by profile, directory and session. Keep only
// consultation state there; never use draft text, files or the outbound queue.
export function useConsultation({
  host,
  api,
  d,
  draft,
  id,
  directory,
  profileID,
  online,
  reloadVersion,
  submit,
  report,
  update,
}) {
  const run = draft.consultation
  const session = (key) => d.session.find((s) => s.id === key)
  const current = session(id)
  const ready = !!(online && d.live && current && !current.time?.archived)
  const enabled =
    ready && !host.operation && !draft.sending && !draft.stopping && (!run || run.phase === 'done')

  function interrupt(item, error) {
    item.controller?.abort()
    item.controller = null
    delete item.turn
    item.phase = 'error'
    item.error = error
    item.retryable = true
    item.retryLabel = item.state.phase === 'ended' ? '恢复投递' : '恢复询问'
    item.canEnd = item.state.phase !== 'ended' && !!item.rounds.length
  }
  useLayoutEffect(() => {
    const pauseRun = () => {
      const item = draft.consultation
      if (item?.controller && item.phase !== 'delivering')
        interrupt(item, '会话或连接已切换，询问已暂停')
    }
    d.pauseConsultation = pauseRun
    return () => {
      pauseRun()
      delete d.pauseConsultation
    }
  }, [draft, id, ready, reloadVersion])

  function isBusy() {
    return (
      host.operation ||
      draft.sending ||
      draft.stopping ||
      draft.queue.length ||
      d.awaitingStatus.has(id) ||
      ['busy', 'retry'].includes(d.session_status[id]?.type) ||
      d.permission[id]?.length ||
      d.question[id]?.length
    )
  }

  async function deliver(item, signal) {
    item.phase = 'waiting'
    update()
    const deadline = Date.now() + 10 * 60 * 1000
    while (!signal.aborted) {
      if (Date.now() > deadline) throw Error('等待当前任务超时，已保留答复')
      if (isBusy()) {
        await pause()
        continue
      }
      const check = AbortSignal.any([signal, AbortSignal.timeout(20000)])
      const before = d.message[id]?.findLast((m) => m.role === 'user')?.id
      const latest = await readSnapshot(api, session(id), check)
      if (latest.shared) throw Error('当前会话已分享，未发送询问资料')
      const status = await api('/session/status', { signal: check })
      check.throwIfAborted()
      checkSource(session(id), id, directory)
      if (!d.live || !status || typeof status !== 'object' || Array.isArray(status))
        throw Error('无法确认当前会话状态')
      if (
        isBusy() ||
        (status[id] && status[id].type !== 'idle') ||
        before !== d.message[id]?.findLast((m) => m.role === 'user')?.id
      ) {
        await pause()
        continue
      }
      if (!latest.task) throw Error('当前会话已无可继续的文字任务')
      const settings = promptSettings(d.models, draft)
      if (
        item.anchor !== latest.lastUserID ||
        item.task !== latest.task ||
        JSON.stringify(item.settings) !== JSON.stringify(settings) ||
        latest.failed
      ) {
        const changed = JSON.stringify([latest.lastUserID, latest.task, settings, latest.failed])
        if (item.confirmed !== changed) {
          item.changed = changed
          item.retryLabel = '仍然发送'
          throw Error('原任务或模型已变化，请确认是否发送已有答复')
        }
      }
      // No awaits between this check and acquiring submit's normal send lock.
      item.phase = 'delivering'
      update()
      const accepted = await submit({ receipt: deliveryParts(item.state, item.target.title) })
      if (!accepted) throw Error('未能确认答复是否送达，请核对会话记录')
      if (draft.consultation === item) delete draft.consultation
      return
    }
  }

  async function advance(item) {
    if (!ready || item.controller || item !== draft.consultation) return
    const { state, target } = item
    const controller = new AbortController()
    const { signal } = controller
    Object.assign(item, {
      controller,
      phase: state.phase,
      canEnd: false,
      error: '',
      retryLabel: '',
    })
    update()
    try {
      if (state.phase !== 'ended') {
        const check = AbortSignal.any([signal, AbortSignal.timeout(20000)])
        const config = await api('/config', { signal: check })
        if (!config || config.share === 'auto' || config.autoshare)
          throw Error('请先关闭服务端自动分享，再发起询问')
        checkSource(session(id), id, directory)
        const source = await readSnapshot(api, session(id), check)
        check.throwIfAborted()
        if (source.shared) throw Error('请先取消分享当前会话，避免公开询问资料')
        if (!source.task) throw Error('请先在当前会话发送具体的文字任务')
        if (
          (item.anchor && item.anchor !== source.lastUserID) ||
          (item.task && item.task !== source.task)
        ) {
          throw Error('当前任务已变化，请结束本次询问')
        }
        if (!item.task) {
          item.anchor = source.lastUserID
          item.task = source.task
        }
        let targetSnapshot
        while (state.phase === 'planning' || state.phase === 'asking') {
          checkSource(session(id), id, directory)
          checkSource(session(target.id), target.id, directory)
          const localTask = d.message[id]?.findLast((m) => m.role === 'user')
          if (localTask && localTask.id !== item.anchor)
            throw Error('当前任务已变化，请结束本次询问')
          if (!d.live) throw Error('连接已中断')
          const planning = state.phase === 'planning'
          const turn = AbortSignal.any([signal, AbortSignal.timeout(120000)])
          if (!planning) {
            if (!targetSnapshot)
              targetSnapshot = await readSnapshot(api, target, turn, state.question)
            else targetSnapshot.text = targetSnapshot.select(state.question).text
          }
          const snapshot = planning ? source : targetSnapshot
          while (host.operation && !turn.aborted) await pause()
          turn.throwIfAborted()
          if (!snapshot.text) throw Error('对方会话暂无可用的已完成文字记录')
          const { agent, model, variant } = planning ? item.settings : snapshot
          const request = nextPrompt(state)
          item.turn = requestTurn({
            api,
            directory,
            profileID,
            knownIDs: new Set([id, target.id, ...d.session.map((s) => s.id)]),
            temporary: d.temporary,
            snapshot,
            prompt: request.text,
            agent,
            model,
            variant,
            signal: turn,
            report,
          })
          const { row, ...ids } = await item.turn
          turn.throwIfAborted()
          if (!acceptReply(state, { ...request, ...ids }, row)) return
          item.phase = state.phase
          update()
        }
      }
      if (state.phase === 'paused') return
      if (!state.rounds.length) {
        item.phase = 'done'
        item.reason = state.reason
        return
      }
      await deliver(item, signal)
    } catch (e) {
      if (signal.aborted) return
      item.retryable = item.phase !== 'delivering'
      item.canEnd = state.phase !== 'ended' && !!state.rounds.length
      item.phase = 'error'
      item.error =
        e.name === 'TimeoutError'
          ? '询问超时，请重试'
          : e.status
            ? '询问请求失败（' + e.status + '），请检查服务和模型配置'
            : e.message
    } finally {
      if (item.controller === controller) {
        delete item.turn
        item.controller = null
        update()
      }
    }
  }

  function dismiss() {
    run?.controller?.abort()
    delete draft.consultation
    update()
  }

  return {
    run,
    enabled,
    start(targetID) {
      if (
        !enabled ||
        (draft.consultation && draft.consultation.phase !== 'done') ||
        id === targetID
      )
        return
      const target = session(targetID)
      if (!target || target.time?.archived) return
      const state = createConsultation(target.title || '未命名会话')
      draft.consultation = {
        target: { id: targetID, directory, title: state.title },
        anchor: d.message[id]?.findLast((m) => m.role === 'user')?.id,
        settings: promptSettings(d.models, draft),
        state,
        rounds: state.rounds,
      }
      void advance(draft.consultation)
    },
    resume() {
      if (!ready || run?.phase !== 'paused') return
      resume(run.state)
      void advance(run)
    },
    retry() {
      if (!ready || !run?.retryable || run.phase !== 'error') return
      run.confirmed = run.changed
      void advance(run)
    },
    end() {
      if (!run || run.phase === 'delivering') return
      if (!run.rounds.length) return dismiss()
      run.controller?.abort()
      run.controller = null
      end(run.state)
      if (!ready) {
        interrupt(run, '询问已结束，连接恢复后可发送已有答复')
        update()
        return
      }
      void advance(run)
    },
    dismiss,
    stop() {
      if (run?.controller && run.phase !== 'delivering')
        interrupt(run, '当前任务已停止，询问已暂停')
    },
  }
}
