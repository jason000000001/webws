import React, { useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { Smartphone, QrCode, Lock, RefreshCw, WifiOff, ShieldCheck, Database } from 'lucide-react'
import { useUi } from '../state/store'
import { wa } from '../protocol/client'
import { Spinner, cleanPhone } from './common'

export function Login() {
  const conn = useUi((s) => s.conn)
  const toast = useUi((s) => s.toast)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [mode, setMode] = useState<'qr' | 'phone'>('qr')
  const [phone, setPhone] = useState('')
  const [requesting, setRequesting] = useState(false)
  const [qrError, setQrError] = useState<string | null>(null)
  const autoConnected = useRef(false)

  // Auto-start connection when the page has no active session yet
  useEffect(() => {
    if (autoConnected.current) return
    if (conn.status === 'idle' || conn.status === 'logged_out') {
      autoConnected.current = true
      const t = setTimeout(() => {
        void wa.connect()
      }, 200)
      return () => clearTimeout(t)
    }
  }, [conn.status])

  useEffect(() => {
    if (!conn.qr || !canvasRef.current) return
    setQrError(null)
    QRCode.toCanvas(canvasRef.current, conn.qr, {
      width: 264,
      margin: 1,
      color: { dark: '#111b21', light: '#ffffff' },
    }).catch((err) => {
      console.warn('qr render failed', err)
      setQrError(String(err?.message || err))
    })
  }, [conn.qr, conn.status])

  const submitPhone = async () => {
    const digits = cleanPhone(phone)
    if (digits.length < 6) {
      toast('请输入包含国家区号的手机号，例如 8613800138000', 'error')
      return
    }
    setRequesting(true)
    try {
      await wa.requestPairingCode(digits)
      setMode('phone')
    } catch (err: any) {
      toast(err?.message || '获取配对码失败', 'error')
    } finally {
      setRequesting(false)
    }
  }

  const formattedCode = (() => {
    const c = (conn.pairingCode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
    if (c.length <= 4) return c
    return `${c.slice(0, 4)}-${c.slice(4, 8)}`
  })()

  const showSpinner = conn.status === 'loading' || conn.status === 'connecting' || (conn.status === 'qr' && !conn.qr)

  return (
    <div className="flex h-full flex-col overflow-auto bg-[var(--login-bg)]">
      <div className="h-[110px] w-full shrink-0 bg-[var(--login-band)] md:h-[130px]" />
      <div className="flex flex-1 items-start justify-center px-4 pb-10">
        <div className="-mt-[70px] flex w-full max-w-[1050px] flex-col overflow-hidden rounded-lg bg-[var(--login-card)] shadow-2xl md:-mt-[85px] md:flex-row">
          {/* Left column */}
          <div className="hidden flex-1 flex-col justify-center px-12 py-14 md:flex">
            <h1 className="mb-6 text-[28px] font-light leading-tight text-[var(--text-primary)]">登录并使用 WebWS 网页版</h1>
            <p className="mb-8 text-[15px] leading-relaxed text-[var(--text-secondary)]">
              纯浏览器 WhatsApp 网页客户端。直接在页面内通过 WhatsApp 官方多设备协议与服务器建立端到端加密连接，无需任何后端服务。
            </p>
            <ol className="space-y-5 text-[15px] text-[var(--text-secondary)]">
              <li className="flex items-start gap-4">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] text-xs text-[var(--text-secondary)]">1</span>
                <span>打开手机上的 WhatsApp，进入 <b className="font-medium text-[var(--text-primary)]">设置 → 已关联的设备</b>。</span>
              </li>
              <li className="flex items-start gap-4">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] text-xs text-[var(--text-secondary)]">2</span>
                <span>点击 <b className="font-medium text-[var(--text-primary)]">关联设备</b>，然后用手机扫描右侧二维码，或输入配对码。</span>
              </li>
              <li className="flex items-start gap-4">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] text-xs text-[var(--text-secondary)]">3</span>
                <span>连接成功后，聊天记录会自动同步到本浏览器，之后无需再扫码。</span>
              </li>
            </ol>
            <div className="mt-10 flex flex-wrap gap-x-6 gap-y-2 text-xs text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5"><ShieldCheck size={14} /> 端到端加密</span>
              <span className="inline-flex items-center gap-1.5"><Database size={14} /> 数据仅存于本机 IndexedDB</span>
              <span className="inline-flex items-center gap-1.5"><Lock size={14} /> 无服务器 · 无遥测</span>
            </div>
          </div>

          {/* Right column */}
          <div className="flex w-full flex-col items-center justify-center border-l border-[var(--border-color)] bg-[var(--bg-panel)] px-8 py-10 md:w-[440px]">
            {conn.status === 'error' ? (
              <div className="flex flex-col items-center text-center">
                <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-red-500/15 text-red-400">
                  <WifiOff size={30} />
                </div>
                <h2 className="mb-2 text-lg font-medium">连接失败</h2>
                <p className="mb-6 max-w-xs text-sm leading-relaxed text-[var(--text-secondary)] break-words">{conn.error || '无法连接到 WhatsApp 服务器'}</p>
                <button
                  type="button"
                  onClick={() => void wa.restart()}
                  className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-6 py-2.5 text-sm font-medium text-white hover:brightness-110"
                >
                  <RefreshCw size={16} /> 重试
                </button>
              </div>
            ) : conn.status === 'pairing' ? (
              <div className="flex w-full flex-col items-center text-center">
                <h2 className="mb-2 text-lg font-medium">使用配对码登录</h2>
                <p className="mb-6 text-sm leading-relaxed text-[var(--text-secondary)]">
                  在手机上打开 WhatsApp → 已关联的设备 → <b>用手机号码关联</b>，然后输入下面的 8 位配对码。
                </p>
                <div className="mb-6 flex w-full max-w-[320px] items-center justify-center gap-1 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-input)] px-4 py-5 font-mono text-[38px] font-semibold tracking-[0.12em] text-[var(--text-primary)]">
                  {formattedCode || <Spinner size={26} />}
                </div>
                <p className="mb-6 text-xs text-[var(--text-muted)]">
                  配对号码：{conn.pairingPhone ? `+${conn.pairingPhone}` : ''}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setMode('qr')
                    void wa.restart()
                  }}
                  className="inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] px-5 py-2 text-sm text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <QrCode size={16} /> 改用二维码登录
                </button>
              </div>
            ) : mode === 'phone' && conn.status !== 'qr' ? (
              <div className="flex w-full flex-col items-center text-center">
                <h2 className="mb-2 text-lg font-medium">使用手机号码登录</h2>
                <p className="mb-5 text-sm leading-relaxed text-[var(--text-secondary)]">输入手机号码（包含国家区号），获取 8 位配对码。</p>
                <input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void submitPhone()
                  }}
                  inputMode="tel"
                  placeholder="例如：8613800138000"
                  className="mb-4 w-full max-w-[320px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-input)] px-4 py-3 text-center text-lg tracking-wide text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                />
                <button
                  type="button"
                  disabled={requesting}
                  onClick={() => void submitPhone()}
                  className="mb-4 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-7 py-2.5 text-sm font-medium text-white hover:brightness-110 disabled:opacity-60"
                >
                  {requesting ? <Spinner size={16} /> : <Smartphone size={16} />} 获取配对码
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('qr')
                    void wa.restart()
                  }}
                  className="text-sm text-[var(--accent-2)] hover:underline"
                >
                  改用二维码登录
                </button>
              </div>
            ) : (
              <>
                {conn.status === 'logged_out' && (
                  <div className="mb-4 rounded-lg bg-[var(--accent-soft)] px-4 py-2 text-sm text-[var(--text-primary)]">已退出登录，请重新扫码关联设备</div>
                )}
                <div className="qr-frame relative flex h-[288px] w-[288px] items-center justify-center rounded-xl bg-white p-3">
                  <canvas ref={canvasRef} className={conn.status === 'qr' && conn.qr ? '' : 'hidden'} />
                  {showSpinner && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-[#54656f]">
                      <Spinner size={34} />
                      <span className="text-xs">{conn.status === 'loading' ? '正在加载协议核心…' : '正在连接 WhatsApp 服务器…'}</span>
                    </div>
                  )}
                  {qrError && <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-red-500">{qrError}</div>}
                </div>

                <div className="mt-7 w-full space-y-3 text-center">
                  {conn.status === 'qr' && conn.qr && (
                    <>
                      <p className="text-sm text-[var(--text-secondary)]">扫描二维码关联您的设备</p>
                      <button
                        type="button"
                        onClick={() => {
                          setPhone('')
                          setMode('phone')
                        }}
                        className="inline-flex items-center gap-2 text-sm text-[var(--accent-2)] hover:underline"
                      >
                        <Smartphone size={15} /> 使用手机号码配对
                      </button>
                    </>
                  )}
                  {conn.status === 'qr' && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => void wa.restart()}
                        className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                        title="刷新二维码"
                      >
                        <RefreshCw size={13} /> 刷新二维码
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}

            <div className="mt-10 flex items-center gap-2 text-xs text-[var(--text-muted)]">
              <Lock size={13} /> 您的消息经过端到端加密，仅保存在此浏览器中
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
