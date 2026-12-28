import React, { useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { Smartphone, QrCode, RefreshCw, Loader2, CheckCircle2, WifiOff } from 'lucide-react'
import { useUi } from '../../state/store'
import { accounts } from '../../protocol/accounts'
import type { ConnectionSnapshot } from '../../protocol/types'
import { Modal, Spinner, cleanPhone, cn } from '../common'

export function AddAccountModal({ accountId }: { accountId?: string }) {
  const setModal = useUi((s) => s.setModal)
  const toast = useUi((s) => s.toast)
  const accountPaired = useUi((s) => s.accountPaired)
  const isReauth = !!accountId
  const [id, setId] = useState<string | null>(null)
  const [snap, setSnap] = useState<ConnectionSnapshot>({ status: 'loading' })
  const [mode, setMode] = useState<'qr' | 'phone'>('qr')
  const [phone, setPhone] = useState('')
  const [requesting, setRequesting] = useState(false)
  const [qrError, setQrError] = useState<string | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const completedRef = useRef(false)
  const idRef = useRef<string | null>(null)
  const isNewRef = useRef(!accountId)
  const startedRef = useRef(false)

  useEffect(() => {
    if (startedRef.current) return
    startedRef.current = true
    let unsub: (() => void) | null = null
    ;(async () => {
      try {
        const { accountId: newId, client } = await accounts.startPairing(accountId ? { accountId } : {})
        idRef.current = newId
        isNewRef.current = !accountId
        setId(newId)
        setSnap(client.getSnapshot())
        unsub = accounts.onChange(() => {
          const s = client.getSnapshot()
          setSnap(s)
          if (s.status === 'connected' && s.me && !completedRef.current) {
            completedRef.current = true
            const name = s.me.name || (s.me.phone ? `+${s.me.phone}` : '')
            setTimeout(() => {
              toast(`账号${name ? ' ' + name : ''} 已添加`, 'success')
              void accountPaired(newId)
            }, 900)
          }
        })
      } catch (err: any) {
        console.error('[addAccount] startPairing failed', err)
        setSnap({ status: 'error', error: err?.message || String(err) })
      }
    })()
    return () => {
      unsub?.()
      const cur = idRef.current
      if (cur && !completedRef.current) {
        void accounts.cancelPairing(cur, isNewRef.current)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!snap.qr || !canvasRef.current) return
    setQrError(null)
    QRCode.toCanvas(canvasRef.current, snap.qr, {
      width: 264,
      margin: 1,
      color: { dark: '#111b21', light: '#ffffff' },
    }).catch((err) => setQrError(String(err?.message || err)))
  }, [snap.qr, snap.status])

  const close = () => setModal(null)

  const submitPhone = async () => {
    const digits = cleanPhone(phone)
    if (digits.length < 6) {
      toast('请输入包含国家区号的手机号，例如 8613800138000', 'error')
      return
    }
    setRequesting(true)
    try {
      const client = idRef.current ? accounts.getClient(idRef.current) : null
      if (!client) throw new Error('连接尚未就绪')
      await client.requestPairingCode(digits)
      setMode('phone')
    } catch (err: any) {
      toast(err?.message || '获取配对码失败', 'error')
    } finally {
      setRequesting(false)
    }
  }

  const refreshQr = async () => {
    const client = idRef.current ? accounts.getClient(idRef.current) : null
    if (!client) return
    setSnap((s) => ({ ...s, status: 'connecting', qr: null, pairingCode: null }))
    setMode('qr')
    try {
      await client.restart()
    } catch (err: any) {
      toast(err?.message || '刷新二维码失败', 'error')
    }
  }

  const formattedCode = (() => {
    const c = (snap.pairingCode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
    if (c.length <= 4) return c
    return `${c.slice(0, 4)}-${c.slice(4, 8)}`
  })()

  const showSpinner = snap.status === 'loading' || snap.status === 'idle' || snap.status === 'connecting' || (snap.status === 'qr' && !snap.qr)

  return (
    <Modal title={isReauth ? '重新登录账号' : '添加 WhatsApp 账号'} onClose={close} width="max-w-[440px]">
      <div className="flex flex-col items-center px-6 py-6">
        {snap.status === 'connected' && snap.me ? (
          <div className="flex flex-col items-center py-8 text-center">
            <div className="mb-4 flex h-20 w-20 items-center justify-center rounded-full bg-[#25d366]/15 text-[#25d366]">
              <CheckCircle2 size={44} />
            </div>
            <div className="text-[18px] font-medium">连接成功</div>
            <div className="mt-1 text-[14px] text-[var(--text-secondary)]">
              {snap.me.name || (snap.me.phone ? `+${snap.me.phone}` : snap.me.jid)}
            </div>
            <div className="mt-3 text-[12.5px] text-[var(--text-muted)]">账号已添加到账号列表，正在打开…</div>
          </div>
        ) : snap.status === 'error' ? (
          <div className="flex flex-col items-center py-6 text-center">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-red-500/15 text-red-400">
              <WifiOff size={30} />
            </div>
            <div className="mb-1 text-[16px] font-medium">连接失败</div>
            <p className="mb-5 max-w-xs break-words text-[13px] text-[var(--text-secondary)]">{snap.error || '无法连接到 WhatsApp 服务器'}</p>
            <button type="button" onClick={() => void refreshQr()} className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-6 py-2.5 text-sm font-medium text-white hover:brightness-110">
              <RefreshCw size={15} /> 重试
            </button>
          </div>
        ) : snap.status === 'pairing' ? (
          <div className="flex w-full flex-col items-center text-center">
            <h3 className="mb-2 text-[16px] font-medium">使用配对码登录</h3>
            <p className="mb-5 text-[13px] leading-relaxed text-[var(--text-secondary)]">
              在手机上打开 WhatsApp → 已关联的设备 → <b>用手机号码关联</b>，然后输入下面的 8 位配对码。
            </p>
            <div className="mb-5 flex w-full max-w-[320px] items-center justify-center gap-1 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-input)] px-4 py-4 font-mono text-[36px] font-semibold tracking-[0.12em]">
              {formattedCode || <Spinner size={26} />}
            </div>
            <p className="mb-5 text-xs text-[var(--text-muted)]">配对号码：{snap.pairingPhone ? `+${snap.pairingPhone}` : `+${cleanPhone(phone)}`}</p>
            <button type="button" onClick={() => void refreshQr()} className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] px-5 py-2 text-[13.5px] hover:bg-[var(--bg-hover)]">
              <QrCode size={15} /> 改用二维码登录
            </button>
          </div>
        ) : mode === 'phone' ? (
          <div className="flex w-full flex-col items-center text-center">
            <h3 className="mb-2 text-[16px] font-medium">使用手机号码登录</h3>
            <p className="mb-5 text-[13px] leading-relaxed text-[var(--text-secondary)]">输入手机号码（包含国家区号），获取 8 位配对码。</p>
            {showSpinner && (
              <p className="mb-3 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                <Spinner size={14} /> 正在连接 WhatsApp 服务器…
              </p>
            )}
            <input
              autoFocus
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitPhone()
              }}
              inputMode="tel"
              placeholder="例如：8613800138000"
              className="mb-4 w-full max-w-[320px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-input)] px-4 py-3 text-center text-[17px] tracking-wide placeholder:text-[var(--text-muted)]"
            />
            <button
              type="button"
              disabled={requesting}
              onClick={() => void submitPhone()}
              className="mb-4 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-7 py-2.5 text-sm font-medium text-white hover:brightness-110 disabled:opacity-60"
            >
              {requesting ? <Loader2 size={15} className="animate-spin" /> : <Smartphone size={15} />} 获取配对码
            </button>
            <button type="button" onClick={() => void refreshQr()} className="text-[13px] text-[var(--accent-2)] hover:underline">
              改用二维码登录
            </button>
          </div>
        ) : (
          <>
            <div className="qr-frame relative flex h-[288px] w-[288px] items-center justify-center rounded-xl bg-white p-3">
              <canvas ref={canvasRef} className={snap.status === 'qr' && snap.qr ? '' : 'hidden'} />
              {showSpinner && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-[#54656f]">
                  <Spinner size={32} />
                  <span className="text-xs">正在连接 WhatsApp 服务器…</span>
                </div>
              )}
              {qrError && <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-red-500">{qrError}</div>}
            </div>
            <p className="mt-4 text-[13.5px] text-[var(--text-secondary)]">使用手机 WhatsApp 扫描二维码关联此账号</p>
            <div className="mt-3 flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setMode('phone')
                  setPhone('')
                }}
                className={cn('inline-flex items-center gap-1.5 text-[13px] text-[var(--accent-2)] hover:underline')}
              >
                <Smartphone size={14} /> 使用手机号码配对
              </button>
              <span className="text-[var(--border-strong)]">|</span>
              <button type="button" onClick={() => void refreshQr()} className="inline-flex items-center gap-1.5 text-[13px] text-[var(--text-muted)] hover:text-[var(--text-secondary)]">
                <RefreshCw size={13} /> 刷新二维码
              </button>
            </div>
          </>
        )}

        {snap.status !== 'connected' && (
          <div className="mt-6 text-center text-[12px] leading-relaxed text-[var(--text-muted)]">
            二维码会定时自动刷新。扫码成功后账号将自动添加到左侧账号列表。
            <div className="mt-2">
              <button
                type="button"
                onClick={() => setModal({ type: 'importAccount' })}
                className="text-[12.5px] text-[var(--accent-2)] hover:underline"
              >
                已有 APP 注册的六段 session 或账号备份？直接导入
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
