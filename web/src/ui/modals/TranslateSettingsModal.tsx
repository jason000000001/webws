import React, { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useUi } from '../../state/store'
import {
  TRANSLATE_LANGS,
  TRANSLATE_PROVIDERS,
  normalizeTranslateProviders,
  translateText,
  type TranslateSettings,
} from '../../state/translate'
import { Modal, cn } from '../common'

const SELECT_CLS =
  'h-10 w-full rounded-lg border border-[var(--border-color)] bg-[var(--bg-input)] px-3 text-[13.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]/60'

export function TranslateSettingsModal({ onClose }: { onClose: () => void }) {
  const settings = useUi((s) => s.translateSettings)
  const update = useUi((s) => s.updateTranslateSettings)

  const [testInput, setTestInput] = useState('你好')
  const [testResult, setTestResult] = useState('')
  const [testError, setTestError] = useState('')
  const [testing, setTesting] = useState(false)

  const patch = (p: Partial<TranslateSettings>) => update(p)

  const showTranslation = settings.showTranslation !== false
  const autoTranslateOutgoing = settings.autoTranslateOutgoing === true
  const enabled = showTranslation || autoTranslateOutgoing

  const toggleProvider = (id: 'google' | 'caiyun') => {
    const list = normalizeTranslateProviders(settings.enabledProviders)
    if (list.includes(id)) {
      if (list.length <= 1) return
      patch({ enabledProviders: list.filter((p) => p !== id) })
    } else {
      patch({ enabledProviders: [...list, id] })
    }
  }

  const doTest = async () => {
    setTestResult('')
    setTestError('')
    if (!testInput.trim()) {
      setTestError('请输入测试文本')
      return
    }
    setTesting(true)
    try {
      const r = await translateText({
        from: settings.from,
        to: settings.to,
        content: testInput,
        enabledProviders: normalizeTranslateProviders(settings.enabledProviders),
      })
      setTestResult(r || '(空结果)')
    } catch (err: any) {
      setTestError(err?.message || String(err))
    } finally {
      setTesting(false)
    }
  }

  const providers = normalizeTranslateProviders(settings.enabledProviders)

  return (
    <Modal
      title="翻译设置"
      onClose={onClose}
      width="max-w-md"
      footer={
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-[var(--accent)] px-5 py-2 text-[13.5px] font-medium text-white hover:brightness-110"
          >
            保存并关闭
          </button>
        </div>
      }
    >
      <div className="space-y-3.5 p-4">
        <div
          className={cn(
            'rounded-lg border px-3 py-2.5 text-[12.5px] leading-relaxed',
            enabled
              ? 'border-[var(--accent)]/30 bg-[var(--accent-soft)] text-[var(--text-primary)]'
              : 'border-[var(--border-color)] bg-[var(--bg-input)]/50 text-[var(--text-secondary)]',
          )}
        >
          <div className="flex items-center gap-2 font-medium">
            <span className={cn('inline-block h-2 w-2 rounded-full', enabled ? 'bg-[#10b981]' : 'bg-[var(--text-muted)]')} />
            {showTranslation && autoTranslateOutgoing
              ? '显示译文 + 发送前自动翻译 已开启'
              : showTranslation
                ? '显示消息译文已开启'
                : autoTranslateOutgoing
                  ? '发送前自动翻译已开启'
                  : '翻译已全部关闭'}
          </div>
          <div className="mt-1 text-[11.5px] text-[var(--text-secondary)]">
            {showTranslation && autoTranslateOutgoing
              ? '聊天中的文本消息（收到的和自己发送的）会在原文下方显示译文；输入时生成翻译预览，发送时替换为译文。'
              : showTranslation
                ? '聊天中的文本消息（收到的和自己发送的）会在原文下方显示译文。'
                : autoTranslateOutgoing
                  ? '输入时生成翻译预览，发送时替换为译文；聊天中不显示译文。'
                  : '语言和翻译通道配置会保留，重新开启后生效。'}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[13px]">显示消息译文</div>
            <div className="text-[11.5px] text-[var(--text-secondary)]">收到的消息和自己发送的消息，都在原文下方显示译文</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={showTranslation}
            onClick={() => patch({ showTranslation: !showTranslation })}
            className={cn(
              'min-w-[64px] shrink-0 rounded-full border px-3.5 py-1.5 text-[12.5px] transition',
              showTranslation
                ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                : 'border-[var(--border-strong)] bg-[var(--bg-input)] text-[var(--text-secondary)]',
            )}
          >
            {showTranslation ? '开启' : '关闭'}
          </button>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[13px]">发送前自动翻译</div>
            <div className="text-[11.5px] text-[var(--text-secondary)]">输入时生成预览（源语言 → 目标语言），发送时替换为译文</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoTranslateOutgoing}
            onClick={() => patch({ autoTranslateOutgoing: !autoTranslateOutgoing })}
            className={cn(
              'min-w-[64px] shrink-0 rounded-full border px-3.5 py-1.5 text-[12.5px] transition',
              autoTranslateOutgoing
                ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                : 'border-[var(--border-strong)] bg-[var(--bg-input)] text-[var(--text-secondary)]',
            )}
          >
            {autoTranslateOutgoing ? '开启' : '关闭'}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <label className="block">
            <div className="mb-1.5 text-[12.5px] text-[var(--text-secondary)]">源语言</div>
            <select
              value={settings.from}
              onChange={(e) => patch({ from: e.target.value })}
              className={SELECT_CLS}
            >
              {TRANSLATE_LANGS.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <div className="mb-1.5 text-[12.5px] text-[var(--text-secondary)]">目标语言</div>
            <select
              value={settings.to}
              onChange={(e) => patch({ to: e.target.value })}
              className={SELECT_CLS}
            >
              {TRANSLATE_LANGS.filter((l) => l.code !== 'auto').map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div>
          <div className="mb-1.5 text-[12.5px] text-[var(--text-secondary)]">翻译通道（至少选择一个）</div>
          <div className="flex gap-2">
            {TRANSLATE_PROVIDERS.map((p) => {
              const active = providers.includes(p.id)
              const onlyOne = active && providers.length === 1
              return (
                <label
                  key={p.id}
                  className={cn(
                    'flex flex-1 cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-[13px] transition',
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border-color)] bg-[var(--bg-input)]/40',
                    onlyOne && 'cursor-not-allowed',
                  )}
                >
                  <input
                    type="checkbox"
                    checked={active}
                    disabled={onlyOne}
                    onChange={() => toggleProvider(p.id)}
                    className="accent-[var(--accent)]"
                  />
                  <span>{p.label}</span>
                  <span className="ml-auto text-[10.5px] text-[var(--text-muted)]">{p.detail}</span>
                </label>
              )
            })}
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">
            Google 失败时自动尝试 Caiyun；关闭其中一项可单独使用另一通道。
          </div>
        </div>

        <div className="border-t border-dashed border-[var(--border-color)] pt-3">
          <div className="mb-1.5 text-[12.5px] text-[var(--text-secondary)]">测试翻译</div>
          <div className="flex gap-1.5">
            <input
              value={testInput}
              onChange={(e) => setTestInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void doTest()
              }}
              placeholder="输入测试文本"
              className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-color)] bg-[var(--bg-input)] px-3 text-[13px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]/60"
            />
            <button
              type="button"
              onClick={() => void doTest()}
              disabled={testing || !enabled}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-white hover:brightness-110 disabled:opacity-50"
            >
              {testing && <Loader2 size={14} className="animate-spin" />}
              {testing ? '翻译中…' : '测试'}
            </button>
          </div>
          {testResult && (
            <div className="mt-1.5 break-words rounded-md bg-[var(--accent-soft)] px-2.5 py-2 text-[12.5px] text-[var(--accent-2)]">
              → {testResult}
            </div>
          )}
          {testError && (
            <div className="mt-1.5 break-words rounded-md bg-red-500/10 px-2.5 py-2 text-[12.5px] text-[var(--danger)]">
              ✗ {testError}
            </div>
          )}
        </div>

        <div className="space-y-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
          <div>• 翻译设置按当前 WhatsApp 账号保存在本浏览器中，切换账号互不影响</div>
          <div>• WASM 负责本地文本长度/行数统计；Google/Caiyun 是实际翻译通道，失败时自动回退</div>
          <div>• 翻译失败不会阻断聊天：发送前可确认使用原文发送，已收到的消息始终保留原文</div>
        </div>
      </div>
    </Modal>
  )
}
