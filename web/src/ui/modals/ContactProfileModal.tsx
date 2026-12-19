import React, { useMemo, useState } from 'react'
import { Loader2, Plus, Save, Trash2, X } from 'lucide-react'
import { getCachedAuthUser, saveContactProfile, type ContactProfile } from '../../state/backend'
import { Modal, cn } from '../common'

const INPUT =
  'h-10 w-full rounded-lg border border-[var(--border-color)] bg-[var(--bg-input)] px-3 text-[13.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]/60 disabled:opacity-60'
const LABEL = 'mb-1.5 block text-[12px] text-[var(--text-secondary)]'

const FIXED_EXTRA_KEYS = ['所属客服', '资金标签', '类别标签', '数据来源', '关系', '添加时间', '权限标签'] as const
const PRESET_TAGS = ['股民', '跟票', '进群', '三方', '热聊']

/** Edit backend-stored contact/customer information (not synced to WhatsApp). */
export function ContactProfileModal({
  uid,
  contactId,
  initial,
  defaultNickName,
  defaultRemarkName,
  defaultPhone,
  onClose,
  onSaved,
}: {
  uid: string
  contactId: string
  initial: ContactProfile | null
  defaultNickName?: string
  defaultRemarkName?: string
  defaultPhone?: string
  onClose: () => void
  onSaved: (profile: ContactProfile) => void
}) {
  const fixedExtras = initial?.Remark?.Extra || {}
  const cachedUser = getCachedAuthUser()
  const systemAccount = String(cachedUser?.userName || cachedUser?.account || '').trim()
  const initialOtherExtras = useMemo(
    () =>
      Object.entries(initial?.Remark?.Extra || {})
        .filter(([key]) => !(FIXED_EXTRA_KEYS as readonly string[]).includes(key))
        .map(([key, value]) => ({ key, value })),
    [initial],
  )

  const [nickName] = useState(initial?.NickName || defaultNickName || '')
  const [remarkNick, setRemarkNick] = useState(initial?.Remark?.NickName || defaultRemarkName || '')
  const [age, setAge] = useState(initial?.Remark?.Age !== null && initial?.Remark?.Age !== undefined ? String(initial.Remark.Age) : '')
  const [gender, setGender] = useState(initial?.Remark?.Gender || '')
  const [region, setRegion] = useState(initial?.Remark?.Region || '')
  const [note, setNote] = useState(initial?.Remark?.Note || '')
  const [owner] = useState(systemAccount || fixedExtras['所属客服'] || '')
  const [fundTags, setFundTags] = useState(fixedExtras['资金标签'] || '')
  const [categoryTags, setCategoryTags] = useState(fixedExtras['类别标签'] || '')
  const [source, setSource] = useState(fixedExtras['数据来源'] || '')
  const [relation, setRelation] = useState(fixedExtras['关系'] || '')
  const [addedAt, setAddedAt] = useState(fixedExtras['添加时间'] || '')
  const [permissionTags, setPermissionTags] = useState(fixedExtras['权限标签'] || '')
  const [tags, setTags] = useState<string[]>(() => Array.from(new Set(initial?.Groups || [])))
  const [tagInput, setTagInput] = useState('')
  const [extraRows, setExtraRows] = useState<Array<{ key: string; value: string }>>(initialOtherExtras)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const allTagOptions = useMemo(() => {
    const out: string[] = []
    for (const t of [...PRESET_TAGS, ...tags]) {
      if (t && !out.includes(t)) out.push(t)
    }
    return out
  }, [tags])

  const toggleTag = (tag: string) => {
    setTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]))
  }

  const addTag = () => {
    const parts = tagInput
      .split(/[,，;；\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!parts.length) return
    setTags((prev) => Array.from(new Set([...prev, ...parts])))
    setTagInput('')
  }

  const addExtraRow = () => setExtraRows((rows) => [...rows, { key: '', value: '' }])
  const removeExtraRow = (idx: number) => setExtraRows((rows) => rows.filter((_, i) => i !== idx))
  const updateExtraRow = (idx: number, patch: Partial<{ key: string; value: string }>) =>
    setExtraRows((rows) => rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)))

  const save = async () => {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const ageNum = age.trim() === '' ? null : parseInt(age, 10)
      if (ageNum !== null && (!Number.isFinite(ageNum) || ageNum < 0 || ageNum > 150)) {
        throw new Error('年龄请输入 0-150 的数字')
      }
      const extra: Record<string, string> = {}
      const fixed: Array<[string, string]> = [
        ['所属客服', owner],
        ['资金标签', fundTags],
        ['类别标签', categoryTags],
        ['数据来源', source],
        ['关系', relation],
        ['添加时间', addedAt],
        ['权限标签', permissionTags],
      ]
      for (const [k, v] of fixed) {
        const val = v.trim()
        if (val) extra[k] = val
      }
      for (const r of extraRows) {
        const k = r.key.trim()
        if (k) extra[k] = r.value.trim()
      }
      const profile: ContactProfile = {
        Uid: uid,
        ContactId: contactId,
        NickName: nickName.trim(),
        Remark: {
          NickName: remarkNick.trim(),
          Age: ageNum,
          Gender: gender.trim(),
          Region: region.trim(),
          Note: note.trim(),
          Extra: extra,
        },
        Groups: tags,
      }
      const saved = await saveContactProfile(uid, contactId, profile)
      onSaved(saved)
    } catch (err: any) {
      setError(String(err?.message || err || '保存失败'))
    } finally {
      setSaving(false)
    }
  }

  const SectionTitle = ({ children }: { children: React.ReactNode }) => (
    <div className="mb-2.5 flex items-center gap-2 border-b border-[var(--border-color)] pb-1.5 text-[12px] font-medium uppercase tracking-wide text-[var(--text-secondary)]">
      {children}
    </div>
  )

  return (
    <Modal
      title="编辑信息"
      onClose={() => {
        if (!saving) onClose()
      }}
      width="max-w-[560px]"
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] leading-relaxed text-[var(--text-muted)]">仅保存到后端联系人资料库，不会修改 WhatsApp 官方资料</span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="h-9 rounded-lg bg-[var(--bg-input)] px-4 text-[13px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-5 text-[13px] font-medium text-white shadow-sm transition hover:brightness-110 disabled:opacity-50"
            >
              {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
              保存
            </button>
          </div>
        </div>
      }
    >
      <div className="scroll-thin max-h-[72vh] space-y-5 overflow-y-auto p-5">
        {error && (
          <div className="rounded-lg border border-red-400/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-[var(--danger)]">
            {error}
          </div>
        )}

        <section>
          <SectionTitle>基础</SectionTitle>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className={LABEL}>号码</span>
              <input value={defaultPhone || contactId} disabled className={INPUT} />
            </label>
            <label className="block">
              <span className={LABEL}>称呼</span>
              <input value={remarkNick} onChange={(e) => setRemarkNick(e.target.value)} placeholder="请输入称呼" className={INPUT} />
            </label>
            <div className="block">
              <span className={LABEL}>所属客服</span>
              <div
                title="由当前系统登录账号自动确定，不可编辑"
                className="flex h-10 w-full cursor-default select-text items-center rounded-lg border border-transparent bg-[var(--bg-panel)] px-3 text-[13.5px] font-medium text-[var(--text-primary)]"
              >
                {owner || '—'}
              </div>
            </div>
            <label className="block">
              <span className={LABEL}>性别</span>
              <select value={gender} onChange={(e) => setGender(e.target.value)} className={cn(INPUT, 'pr-2')}>
                <option value="">未设置</option>
                <option value="男">男</option>
                <option value="女">女</option>
                <option value="其他">其他</option>
              </select>
            </label>
            <label className="block">
              <span className={LABEL}>年龄</span>
              <input
                value={age}
                onChange={(e) => setAge(e.target.value.replace(/[^\d]/g, '').slice(0, 3))}
                inputMode="numeric"
                placeholder="例如 28"
                className={INPUT}
              />
            </label>
            <label className="block">
              <span className={LABEL}>区域（本地）</span>
              <input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="例如 广东 / 马来西亚" className={INPUT} />
            </label>
          </div>
        </section>

        <section>
          <SectionTitle>业务</SectionTitle>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className={LABEL}>资金标签</span>
              <input value={fundTags} onChange={(e) => setFundTags(e.target.value)} placeholder="例如 10万以下 / 10-50万" className={INPUT} />
            </label>
            <label className="block">
              <span className={LABEL}>类别标签</span>
              <input value={categoryTags} onChange={(e) => setCategoryTags(e.target.value)} placeholder="例如 A股 / 港股 / 美股" className={INPUT} />
            </label>
            <label className="block">
              <span className={LABEL}>数据来源</span>
              <input value={source} onChange={(e) => setSource(e.target.value)} placeholder="例如 广告投放 / 转介绍" className={INPUT} />
            </label>
            <label className="block">
              <span className={LABEL}>关系</span>
              <input value={relation} onChange={(e) => setRelation(e.target.value)} placeholder="例如 新客户 / 老客户" className={INPUT} />
            </label>
            <label className="block">
              <span className={LABEL}>添加时间</span>
              <input value={addedAt} onChange={(e) => setAddedAt(e.target.value)} placeholder="例如 2026-12-19" className={INPUT} />
            </label>
            <label className="block">
              <span className={LABEL}>权限标签</span>
              <input value={permissionTags} onChange={(e) => setPermissionTags(e.target.value)} placeholder="例如 可查看策略" className={INPUT} />
            </label>
          </div>
        </section>

        <section>
          <SectionTitle>标记</SectionTitle>
          <div className="flex flex-wrap gap-2">
            {allTagOptions.map((tag) => {
              const active = tags.includes(tag)
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => toggleTag(tag)}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[12px] transition',
                    active
                      ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)] font-medium text-[var(--accent-2)]'
                      : 'border-[var(--border-color)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {tag}
                  {active && <X size={11} />}
                </button>
              )
            })}
          </div>
          <div className="mt-2.5 flex items-center gap-2">
            <input
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addTag()
                }
              }}
              placeholder="输入自定义标记后回车添加"
              className={cn(INPUT, 'flex-1')}
            />
            <button
              type="button"
              onClick={addTag}
              disabled={!tagInput.trim()}
              className="inline-flex h-10 shrink-0 items-center gap-1 rounded-lg border border-[var(--border-strong)] px-3 text-[12.5px] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-40"
            >
              <Plus size={14} /> 添加
            </button>
          </div>
        </section>

        <section>
          <SectionTitle>备注 / 描述</SectionTitle>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            placeholder="记录客户需求、跟进情况等…"
            className="scroll-thin w-full resize-y rounded-lg border border-[var(--border-color)] bg-[var(--bg-input)] px-3 py-2.5 text-[13.5px] leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]/60"
          />
        </section>

        <section>
          <div className="mb-2.5 flex items-center justify-between border-b border-[var(--border-color)] pb-1.5">
            <span className="text-[12px] font-medium uppercase tracking-wide text-[var(--text-secondary)]">其他扩展信息</span>
            <button type="button" onClick={addExtraRow} className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--accent-2)] hover:underline">
              <Plus size={13} /> 添加字段
            </button>
          </div>
          {extraRows.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--border-strong)] px-3 py-2.5 text-[12px] text-[var(--text-muted)]">
              可添加其他自定义字段
            </div>
          ) : (
            <div className="space-y-2">
              {extraRows.map((row, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <input
                    value={row.key}
                    onChange={(e) => updateExtraRow(idx, { key: e.target.value })}
                    placeholder="字段名"
                    className={cn(INPUT, 'min-w-0 flex-[0.8]')}
                  />
                  <input
                    value={row.value}
                    onChange={(e) => updateExtraRow(idx, { value: e.target.value })}
                    placeholder="字段内容"
                    className={cn(INPUT, 'min-w-0 flex-[1.2]')}
                  />
                  <button
                    type="button"
                    onClick={() => removeExtraRow(idx)}
                    title="删除字段"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--danger)]"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </Modal>
  )
}
