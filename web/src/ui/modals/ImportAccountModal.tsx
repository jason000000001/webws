import React, { useRef, useState } from 'react'
import { FileText, Loader2, Upload, ClipboardPaste } from 'lucide-react'
import { useUi } from '../../state/store'
import { accounts } from '../../protocol/accounts'
import { Modal, cn } from '../common'

/** Import existing accounts: WebWS backup .txt (JSON) or APP six-segment session strings. */
export function ImportAccountModal() {
  const setModal = useUi((s) => s.setModal)
  const toast = useUi((s) => s.toast)
  const refreshAccounts = useUi((s) => s.refreshAccounts)
  const selectAccount = useUi((s) => s.selectAccount)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const processText = async (raw: string, sourceLabel?: string) => {
    const trimmed = raw.replace(/^\uFEFF/, '').trim()
    if (!trimmed) {
      setError('请粘贴账号 session 字符串，或选择 .txt 文件')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const outcome = await accounts.importAccountsText(trimmed)
      const okCount = outcome.results.length
      const last = outcome.results[outcome.results.length - 1]
      if (okCount === 1) {
        const r = outcome.results[0]
        const who = r.phone ? `+${r.phone}` : r.name ? ` ${r.name}` : ''
        toast(
          `${r.kind === 'backup' ? '已导入账号备份' : '已导入 APP 账号'}${who}，正在恢复登录…`,
          'success',
        )
      } else {
        toast(`已导入 ${okCount} 个账号，正在恢复登录…`, 'success')
      }
      for (const r of outcome.results) {
        if (r.warning) toast(`+${r.phone || ''}：${r.warning}`, 'info')
      }
      for (const e of outcome.errors) {
        toast(`${sourceLabel ? sourceLabel + ' ' : ''}第 ${e.line} 行：${e.message}`, 'error')
      }
      refreshAccounts()
      if (last) selectAccount(last.accountId)
      if (outcome.errors.length === 0) setModal(null)
      else setText('')
    } catch (err: any) {
      const msg = String(err?.message || err || '导入失败')
      setError(msg)
      toast(sourceLabel ? `${sourceLabel}: ${msg}` : msg, 'error')
    } finally {
      setBusy(false)
    }
  }

  const onFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    if (!files.length) return
    // Process each file separately so a bad file does not block the other ones.
    for (const f of files) {
      try {
        const content = await f.text()
        await processText(content, f.name)
      } catch (err: any) {
        toast(`${f.name}: ${err?.message || '读取失败'}`, 'error')
      }
    }
  }

  const onPasteFromClipboard = async () => {
    try {
      const t = await navigator.clipboard.readText()
      if (t) setText(t)
    } catch {
      // clipboard permission unavailable — user can paste manually
    }
  }

  return (
    <Modal
      title="导入账号"
      onClose={() => {
        if (!busy) setModal(null)
      }}
      width="max-w-[620px]"
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setModal(null)}
            disabled={busy}
            className="h-9 rounded-lg bg-[var(--bg-input)] px-4 text-[13px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void processText(text)}
            disabled={busy || !text.trim()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-5 text-[13px] font-medium text-white shadow-sm transition hover:brightness-110 disabled:opacity-50"
          >
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
            开始导入
          </button>
        </div>
      }
    >
      <div className="space-y-4 p-5">
        <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)]/35 px-3.5 py-3 text-[12px] leading-relaxed text-[var(--text-secondary)]">
          <div className="mb-1 font-medium text-[var(--text-primary)]">支持以下两种格式：</div>
          <div>1. <b>APP 注册六段 session</b>：每行一条，英文逗号分隔：手机号, Noise公钥, Noise私钥, Identity公钥, Identity私钥[, 保留段][, 设备参数]</div>
          <div>2. 本应用导出的账号备份 <b>.txt</b>（webws-account-backup JSON）</div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".txt,.json,text/plain,application/json"
            multiple
            className="hidden"
            onChange={(e) => void onFiles(e)}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={busy}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3.5 text-[12.5px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            <FileText size={15} /> 选择 .txt / .json 文件
          </button>
          <button
            type="button"
            onClick={() => void onPasteFromClipboard()}
            disabled={busy}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3.5 text-[12.5px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            <ClipboardPaste size={15} /> 从剪贴板粘贴
          </button>
        </div>

        <div>
          <label className="mb-1.5 block text-[12px] text-[var(--text-secondary)]">
            Session 字符串（可一次粘贴多行）或账号备份内容
          </label>
          <textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              if (error) setError(null)
            }}
            disabled={busy}
            spellCheck={false}
            rows={7}
            placeholder={
              '34695069988,l8JWFJzGBdMg1GOFk6jW8MjRgEUXVi7/FihGRF8pDjM=,ODnI/U6ZVXjzeOzUqLEd1IccLo9TYb9wtBTw7oeMJH8=,UOw3vCVX7VqMDuI3jvyLcZWXik2uyDxZ37H5qR8DKyc=,WOihWSG+e2y/VQ6hP6Un+008yGi6'
            }
            className={cn(
              'scroll-thin w-full resize-y rounded-xl border bg-[var(--bg-input)] px-3.5 py-3 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none',
              error ? 'border-[var(--danger)]' : 'border-[var(--border-color)] focus:border-[var(--accent)]',
            )}
          />
          {error && <div className="mt-1.5 text-[12px] text-[var(--danger)]">{error}</div>}
          <div className="mt-1.5 text-[11.5px] text-[var(--text-muted)]">
            导入后会使用凭据自动恢复登录，无需扫码。示例中只有 5 段时，第 6/7 段可省略；缺少 SignedPreKey / 预密钥时会自动生成并上传。
          </div>
        </div>
      </div>
    </Modal>
  )
}
