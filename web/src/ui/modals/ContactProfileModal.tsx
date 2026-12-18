import React, { useMemo, useState } from 'react'
import { Loader2, Plus, Save, Trash2 } from 'lucide-react'
import { saveContactProfile, type ContactProfile } from '../../state/backend'
import { Modal, cn } from '../common'

const INPUT =
  'h-10 w-full rounded-lg border border-[var(--border-color)] bg-[var(--bg-input)] px-3 text-[13.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]/60 disabled:opacity-60'
const LABEL = 'mb-1.5 block text-[12px] text-[var(--text-secondary)]'

/** Edit custom contact information (remark, age, gender, region, note, extra fields, groups) and save to backend. */
export function ContactProfileModal({
  uid,
  contactId,
  initial,
  defaultNickName,
  defaultRemarkName,
  onClose,
  onSaved,
}: {
  uid: string
  contactId: string
  initial: ContactProfile | null
  defaultNickName?: string
  defaultRemarkName?: string
  onClose: () => void
  onSaved: (profile: ContactProfile) => void
}) {
  const initExtra = useMemo(() => {
    const entries = Object.entries(initial?.Remark?.Extra || {})
    return entries.length ? entries.map(([key, value]) => ({ key, value })) : []
  }, [initial])
  const [nickName, setNickName] = useState(initial?.NickName || defaultNickName || '')
  const [remarkNick, setRemarkNick] = useState(initial?.Remark?.NickName || defaultRemarkName || '')
  const [age, setAge] = useState(initial?.Remark?.Age !== null && initial?.Remark?.Age !== undefined ? String(initial.Remark.Age) : '')
  const [gender, setGender] = useState(initial?.Remark?.Gender || '')
  const [region, setRegion] = useState(initial?.Remark?.Region || '')
  const [note, setNote] = useState(initial?.Remark?.Note || '')
  const [groups, setGroups] = useState((initial?.Groups || []).join(', '))
  const [extraRows, setExtraRows] = useState<Array<{ key: string; value: string }>>(initExtra)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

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
        Groups: groups
          .split(/[,，;；\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
      }
      const saved = await saveContactProfile(uid, contactId, profile)
      onSaved(saved)
    } catch (err: any) {
      setError(String(err?.message || err || '保存失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title="联系人自定义信息"
      onClose={() => {
        if (!saving) onClose()
      }}
      width="max-w-[540px]"
      footer={
        <div className="flex items-center justify-end gap-2">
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
            保存到后端
          </button>
        </div>
      }
    >
      <div className="space-y-4 p-5">
        {error && (
          <div className="rounded-lg border border-red-400/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-[var(--danger)]">
            {error}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className={LABEL}>协议昵称</span>
            <input value={nickName} onChange={(e) => setNickName(e.target.value)} placeholder="对方 WhatsApp 昵称" className={INPUT} />
          </label>
          <label className="block">
            <span className={LABEL}>备注昵称</span>
            <input value={remarkNick} onChange={(e) => setRemarkNick(e.target.value)} placeholder="自定义备注名" className={INPUT} />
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
            <span className={LABEL}>性别</span>
            <select value={gender} onChange={(e) => setGender(e.target.value)} className={cn(INPUT, 'pr-2')}>
              <option value="">未设置</option>
              <option value="男">男</option>
              <option value="女">女</option>
              <option value="其他">其他</option>
            </select>
          </label>
          <label className="block">
            <span className={LABEL}>区域</span>
            <input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="例如 广东 / 马来西亚" className={INPUT} />
          </label>
          <label className="block">
            <span className={LABEL}>分组</span>
            <input value={groups} onChange={(e) => setGroups(e.target.value)} placeholder="多个分组用逗号分隔" className={INPUT} />
          </label>
        </div>

        <label className="block">
          <span className={LABEL}>备注内容</span>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            placeholder="记录客户需求、跟进情况等…"
            className="scroll-thin w-full resize-y rounded-lg border border-[var(--border-color)] bg-[var(--bg-input)] px-3 py-2.5 text-[13.5px] leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]/60"
          />
        </label>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[12px] text-[var(--text-secondary)]">扩展信息</span>
            <button
              type="button"
              onClick={addExtraRow}
              className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--accent-2)] hover:underline"
            >
              <Plus size={13} /> 添加字段
            </button>
          </div>
          {extraRows.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--border-strong)] px-3 py-2.5 text-[12px] text-[var(--text-muted)]">
              可添加自定义字段，例如：意向产品、来源渠道、客户等级等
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
        </div>
        <div className="text-[11px] leading-relaxed text-[var(--text-muted)]">
          保存后会同步到后端联系人资料库（PUT /api/fans/{'{uid}'}/{'{contactId}'}）。
        </div>
      </div>
    </Modal>
  )
}
