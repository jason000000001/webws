import React, { useMemo, useState } from 'react'
import { Check, CircleHelp, Loader2, Upload } from 'lucide-react'
import { useUi } from '../../state/store'
import { accounts } from '../../protocol/accounts'
import { formatPhone } from '../../protocol/normalize'
import { Avatar, Modal, cn } from '../common'
import { accountTitle } from '../AccountManager'

function parsePhoneInput(text: string): { phones: string[]; invalid: number } {
  const tokens = text
    .split(/[\s,，;；、|]+/)
    .map((t) => t.trim())
    .filter(Boolean)
  const seen = new Set<string>()
  const phones: string[] = []
  let invalid = 0
  for (const t of tokens) {
    const d = t.replace(/\D/g, '')
    if (!d) continue
    if (d.length < 6 || d.length > 15) {
      invalid++
      continue
    }
    if (seen.has(d)) continue
    seen.add(d)
    phones.push(d)
  }
  return { phones, invalid }
}

export function BatchContactsModal() {
  const accountsList = useUi((s) => s.accounts)
  const toast = useUi((s) => s.toast)
  const close = () => useUi.getState().setModal(null)

  const connected = useMemo(() => accountsList.filter((a) => a.status === 'connected'), [accountsList])
  const [picked, setPicked] = useState<Set<string> | null>(null)
  const selected = useMemo(() => {
    if (picked) return new Set([...picked].filter((id) => accountsList.some((a) => a.id === id && a.status === 'connected')))
    return new Set(connected.map((a) => a.id))
  }, [picked, connected, accountsList])

  const [text, setText] = useState('')
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number; label: string } | null>(null)

  const { phones, invalid } = useMemo(() => parsePhoneInput(text), [text])

  const toggle = (id: string) => {
    if (uploading) return
    setPicked((prev) => {
      const next = new Set(prev || selected)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selectAll = () => {
    if (uploading) return
    setPicked(new Set(connected.map((a) => a.id)))
  }
  const clearAll = () => {
    if (uploading) return
    setPicked(new Set())
  }

  const submit = async () => {
    if (uploading) return
    const targets = accountsList.filter((a) => selected.has(a.id) && a.status === 'connected')
    if (!targets.length) {
      toast('请选择至少一个在线的 WhatsApp 坐席', 'error')
      return
    }
    if (!phones.length) {
      toast('请输入至少一个有效的手机号', 'error')
      return
    }
    setUploading(true)
    const total = targets.length * phones.length
    let done = 0
    setProgress({ done: 0, total, label: `准备为 ${targets.length} 个坐席添加联系人…` })
    const totals = { added: 0, existed: 0, missing: 0, invalid: 0, failed: 0 }
    const failureSamples: string[] = []
    try {
      for (const acc of targets) {
        const client = accounts.getClient(acc.id)
        const title = accountTitle(acc)
        if (!client) {
          done += phones.length
          totals.failed += phones.length
          setProgress({ done, total, label: `${title} 未连接` })
          continue
        }
        setProgress({ done, total, label: `正在为「${title}」添加联系人…` })
        const summary = await client.addContactsBatch(phones, (d, _t, info) => {
          done++
          setProgress({ done, total, label: `正在为「${title}」添加联系人…` })
          if (info.status === 'failed' && info.error && failureSamples.length < 3) {
            failureSamples.push(`${title} ${info.phone}: ${info.error}`)
          }
        })
        totals.added += summary.added
        totals.existed += summary.existed
        totals.missing += summary.missing
        totals.invalid += summary.invalid
        totals.failed += summary.failed
      }
      const parts = [
        `新增 ${totals.added}`,
        `已存在 ${totals.existed}`,
        `未注册 WhatsApp ${totals.missing}`,
      ]
      if (totals.invalid) parts.push(`无效 ${totals.invalid}`)
      if (totals.failed) parts.push(`失败 ${totals.failed}`)
      if (totals.added > 0 || totals.existed > 0) {
        toast(`批量添加完成：${parts.join('，')}`, 'success')
      } else {
        toast(`批量添加完成：${parts.join('，')}`, 'error')
      }
      if (failureSamples.length) toast(`部分失败：${failureSamples[0]}`, 'error')
      close()
    } catch (err: any) {
      toast(err?.message || '批量添加联系人失败', 'error')
    } finally {
      setUploading(false)
      setProgress(null)
    }
  }

  const pct = progress && progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0

  return (
    <Modal title="批量添加联系人" onClose={() => { if (!uploading) close() }} width="max-w-3xl">
      <div className="p-5">
        {/* seat selection */}
        <section className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/35 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[14px] font-medium">
              WhatsApp 坐席（已选 {selected.size}）
            </div>
            <span className="text-[11.5px] text-[var(--text-muted)]">
              {connected.length ? `${connected.length} 个坐席在线` : '暂无在线坐席'}
            </span>
          </div>
          <div className="mb-3 flex items-center gap-2">
            <button
              type="button"
              onClick={selectAll}
              disabled={uploading || connected.length === 0}
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              全选
            </button>
            <button
              type="button"
              onClick={clearAll}
              disabled={uploading || selected.size === 0}
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              清空
            </button>
          </div>
          {accountsList.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--border-strong)] px-4 py-6 text-center text-[12.5px] text-[var(--text-secondary)]">
              还没有 WhatsApp 账号，请先添加账号并登录
            </div>
          ) : (
            <div className="scroll-thin grid max-h-[184px] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
              {accountsList.map((a) => {
                const online = a.status === 'connected'
                const active = selected.has(a.id)
                const title = accountTitle(a)
                const sub = a.phone ? formatPhone(a.phone) : a.jid || a.id
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => online && toggle(a.id)}
                    disabled={!online || uploading}
                    title={online ? title : `${title}（未连接）`}
                    className={cn(
                      'flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition',
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-color)] bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)]',
                      !online && 'cursor-not-allowed opacity-45',
                    )}
                  >
                    <span
                      className={cn(
                        'flex h-5 w-5 shrink-0 items-center justify-center rounded border',
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                          : 'border-[var(--border-strong)] bg-transparent',
                      )}
                    >
                      {active && <Check size={13} strokeWidth={3} />}
                    </span>
                    <Avatar jid={a.jid || a.id} name={title} url={a.avatar} size={30} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium leading-tight">{title}</span>
                      <span className="block truncate text-[11.5px] leading-tight text-[var(--text-secondary)]">{sub}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </section>

        {/* phone input + preview */}
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <div className="flex flex-col">
            <div className="mb-1.5 text-[12.5px] text-[var(--text-secondary)]">
              每行一个手机号，也支持空格、逗号分隔
            </div>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              disabled={uploading}
              spellCheck={false}
              placeholder={'例如：60123456789\n60198765432'}
              className="scroll-thin h-[196px] w-full resize-y rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)] p-3 text-[13.5px] leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]/60 disabled:opacity-70"
            />
            <div className="mt-1.5 flex items-center justify-between text-[11.5px] text-[var(--text-muted)]">
              <span>需包含国家区号，纯数字</span>
              {invalid > 0 && <span>已忽略 {invalid} 个无效号码</span>}
            </div>
          </div>
          <div className="flex min-h-[230px] flex-col rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/35">
            <div className="flex items-center justify-between px-3.5 pb-2 pt-3">
              <span className="text-[12.5px] text-[var(--text-secondary)]">号码预览</span>
              <span className="text-[13px] font-medium text-[var(--accent-2)]">{phones.length}</span>
            </div>
            <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 pb-3">
              {phones.length === 0 ? (
                <div className="flex h-full min-h-[160px] items-center justify-center text-[12.5px] text-[var(--text-secondary)]">
                  输入号码后显示预览
                </div>
              ) : (
                <ul className="space-y-1">
                  {phones.map((p, idx) => (
                    <li
                      key={p}
                      className="flex items-center justify-between rounded-lg bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--text-primary)]"
                    >
                      <span>+{p}</span>
                      <span className="text-[11px] text-[var(--text-muted)]">{idx + 1}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>

        {/* progress */}
        {progress && (
          <div className="mt-4">
            <div className="mb-1.5 flex items-center justify-between gap-3 text-[12px] text-[var(--text-secondary)]">
              <span className="truncate">{progress.label}</span>
              <span className="shrink-0 tabular-nums">{progress.done} / {progress.total}</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-input)]">
              <div className="h-full rounded-full bg-[var(--accent)] transition-all" style={{ width: `${pct}%` }} />
            </div>
          </div>
        )}

        {/* actions */}
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={close}
            disabled={uploading}
            className="rounded-lg bg-[var(--bg-input)] px-5 py-2.5 text-[13.5px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            取消
          </button>
          <span
            title="关闭面板，不执行添加"
            className="mr-1 flex h-5 w-5 items-center justify-center rounded-full border border-[var(--border-strong)] text-[var(--text-secondary)]"
          >
            <CircleHelp size={13} />
          </span>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={uploading || phones.length === 0 || selected.size === 0}
            className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-6 py-2.5 text-[13.5px] font-medium text-white shadow-sm transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {uploading ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
            {uploading ? '上传中…' : '上传'}
          </button>
          <span
            title="将预览中的号码批量添加为所选坐席已保存的联系人"
            className="flex h-5 w-5 items-center justify-center rounded-full border border-[var(--border-strong)] text-[var(--text-secondary)]"
          >
            <CircleHelp size={13} />
          </span>
        </div>
      </div>
    </Modal>
  )
}
