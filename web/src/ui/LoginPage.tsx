import React, { useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Lock,
  MessageCircle,
  Server,
  ShieldCheck,
  Sparkles,
  User,
  Users,
  Zap,
} from 'lucide-react'
import {
  getApiBase,
  getLastLoginAccount,
  loginWithAccount,
  setApiBase,
  setLastLoginAccount,
  type BackendUser,
} from '../state/backend'

const FEATURES = [
  { icon: <ShieldCheck size={17} />, title: '专注客户沟通', desc: '消息集中处理，快速响应咨询' },
  { icon: <Users size={17} />, title: '多号协同办公', desc: '业务账号统一管理，互不干扰' },
  { icon: <Zap size={17} />, title: '客户及时跟进', desc: '来访、圈粉与联系人资料自动记录' },
  { icon: <Globe size={17} />, title: '工作数据同步', desc: '客户信息与跟进记录云端留存' },
]

/** Full-screen system login page with a WhatsApp-inspired dark glass aesthetic. */
export function LoginPage({
  initialError,
  onSuccess,
}: {
  initialError?: string | null
  onSuccess: (user: BackendUser | null) => void
}) {
  const savedAccount = getLastLoginAccount()
  const [account, setAccount] = useState(savedAccount)
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(!!savedAccount)
  const [showPwd, setShowPwd] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(initialError || '')
  const [shake, setShake] = useState(0)
  const [serverOpen, setServerOpen] = useState(false)
  const [apiInput, setApiInput] = useState(getApiBase())
  const pwdRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (initialError) setError(initialError)
  }, [initialError])

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (loading) return
    const acc = account.trim()
    if (!acc) {
      setError('请输入账号')
      setShake((n) => n + 1)
      return
    }
    if (!password) {
      setError('请输入密码')
      setShake((n) => n + 1)
      pwdRef.current?.focus()
      return
    }
    setError('')
    setLoading(true)
    try {
      setApiBase(apiInput)
      setLastLoginAccount(remember ? acc : '')
      const { user } = await loginWithAccount(acc, password)
      onSuccess(user)
    } catch (err: any) {
      setError(String(err?.message || err || '登录失败'))
      setShake((n) => n + 1)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="login-shell relative flex h-full w-full overflow-hidden text-white">
      {/* ambient background layers */}
      <div className="login-grid pointer-events-none absolute inset-0" />
      <div className="login-orb login-orb-a pointer-events-none" />
      <div className="login-orb login-orb-b pointer-events-none" />
      <div className="login-orb login-orb-c pointer-events-none" />
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.16]"
        style={{ backgroundImage: 'var(--chat-pattern)', backgroundSize: '260px 260px' }}
      />
      <div className="login-vignette pointer-events-none absolute inset-0" />

      <div className="relative z-10 mx-auto grid h-full w-full max-w-[1200px] items-center gap-10 overflow-y-auto px-5 py-8 lg:grid-cols-[1.05fr_0.95fr] lg:overflow-hidden lg:px-10">
        {/* ---------------- left brand / hero ---------------- */}
        <div className="hidden min-w-0 flex-col justify-center lg:flex">
          <div className="inline-flex w-fit items-center gap-2 rounded-full border border-[#25d366]/25 bg-[#25d366]/10 px-3.5 py-1.5 text-[11.5px] font-medium tracking-[0.18em] text-[#7ef0b4]">
            <Sparkles size={13} /> WHATSAPP MULTI-ACCOUNT WORKSPACE
          </div>
          <div className="mt-6 flex items-center gap-4">
            <div className="login-logo relative flex h-[72px] w-[72px] items-center justify-center rounded-[22px]">
              <MessageCircle size={36} strokeWidth={2.2} className="relative z-10 text-white drop-shadow" />
            </div>
            <div>
              <div className="text-[44px] font-semibold leading-none tracking-tight">
                Web<span className="text-[#25d366]">WS</span>
              </div>
              <div className="mt-2 text-[13.5px] tracking-[0.08em] text-white/55">多账号 WhatsApp 智能工作台</div>
            </div>
          </div>
          <h1 className="mt-7 max-w-[540px] text-[30px] font-semibold leading-[1.35] tracking-tight text-white/95">
            专注每一位客户，
            <br />
            让沟通与跟进<span className="login-gradient-text">更高效</span>。
          </h1>
          <p className="mt-4 max-w-[500px] text-[14px] leading-relaxed text-white/55">
            为日常客户沟通与销售跟进而设计：统一处理消息、及时响应咨询、自动记录来访与圈粉数据，把重复操作交给系统，把时间用在真正重要的客户身上。
          </p>

          <div className="mt-8 grid max-w-[540px] grid-cols-2 gap-3">
            {FEATURES.map((f) => (
              <div
                key={f.title}
                className="login-feature flex items-start gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.04] px-3.5 py-3 backdrop-blur-xl"
              >
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#25d366]/12 text-[#5ee89b]">
                  {f.icon}
                </span>
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-white/90">{f.title}</div>
                  <div className="mt-0.5 text-[11.5px] leading-snug text-white/45">{f.desc}</div>
                </div>
              </div>
            ))}
          </div>

          {/* floating chat accents */}
          <div className="login-bubble login-bubble-a pointer-events-none absolute right-[4%] top-[5%] hidden max-w-[230px] rounded-2xl rounded-bl-md border border-white/10 bg-white/[0.06] px-3.5 py-2.5 text-[12px] text-white/70 backdrop-blur-xl xl:block">
            <div className="mb-1 flex items-center gap-1.5 text-[10.5px] text-[#5ee89b]">
              <ShieldCheck size={11} /> 已加密连接
            </div>
            新访客已自动记录并同步到后台
          </div>
          <div className="login-bubble login-bubble-b pointer-events-none absolute bottom-[5%] left-[7%] hidden items-center gap-2 rounded-2xl border border-[#25d366]/20 bg-[#075e54]/40 px-3.5 py-2.5 text-[12px] text-white/80 backdrop-blur-xl xl:flex">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#25d366]/20 text-[#7ef0b4]">
              <Check size={13} />
            </span>
            高效响应 · 客户跟进不间断
          </div>
        </div>

        {/* ---------------- right login card ---------------- */}
        <div className="mx-auto w-full max-w-[432px]">
          <form
            key={shake}
            onSubmit={submit}
            className={`login-card login-shake relative overflow-hidden rounded-[28px] p-6 sm:p-8 ${shake ? 'login-shake-run' : ''}`}
          >
            <div className="login-card-shine pointer-events-none absolute inset-x-0 top-0 h-px" />
            <div className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full bg-[#25d366]/15 blur-3xl" />

            <div className="relative">
              <div className="flex items-center gap-3 lg:hidden">
                <div className="login-logo flex h-11 w-11 items-center justify-center rounded-[14px]">
                  <MessageCircle size={22} className="text-white" />
                </div>
                <div>
                  <div className="text-[20px] font-semibold leading-none tracking-tight">
                    Web<span className="text-[#25d366]">WS</span>
                  </div>
                  <div className="mt-1 text-[11px] text-white/45">多账号 WhatsApp 工作台</div>
                </div>
              </div>

              <div className="mt-5 lg:mt-0">
                <div className="text-[24px] font-semibold tracking-tight text-white">欢迎回来</div>
                <div className="mt-1.5 text-[13px] text-white/45">登录系统后管理账号与控制台数据</div>
              </div>

              {error && (
                <div className="login-error mt-5 flex items-start gap-2 rounded-xl border border-red-400/25 bg-red-500/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-red-200">
                  <AlertCircle size={15} className="mt-0.5 shrink-0 text-red-300" />
                  <span className="min-w-0 break-words">{error}</span>
                </div>
              )}

              <div className="mt-6 space-y-4">
                <label className="block">
                  <span className="mb-1.5 block text-[12px] font-medium tracking-wide text-white/55">账号</span>
                  <div className="login-field group flex h-12 items-center gap-3 rounded-xl px-3.5 transition">
                    <User size={17} className="shrink-0 text-white/35 transition group-focus-within:text-[#5ee89b]" />
                    <input
                      value={account}
                      onChange={(e) => {
                        setAccount(e.target.value)
                        if (error) setError('')
                      }}
                      autoComplete="username"
                      autoFocus={!savedAccount}
                      placeholder="请输入系统账号"
                      className="min-w-0 flex-1 bg-transparent text-[14px] text-white outline-none placeholder:text-white/25"
                    />
                  </div>
                </label>

                <label className="block">
                  <span className="mb-1.5 block text-[12px] font-medium tracking-wide text-white/55">密码</span>
                  <div className="login-field group flex h-12 items-center gap-3 rounded-xl px-3.5 transition">
                    <Lock size={17} className="shrink-0 text-white/35 transition group-focus-within:text-[#5ee89b]" />
                    <input
                      ref={pwdRef}
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value)
                        if (error) setError('')
                      }}
                      type={showPwd ? 'text' : 'password'}
                      autoComplete="current-password"
                      autoFocus={!!savedAccount}
                      placeholder="请输入登录密码"
                      className="min-w-0 flex-1 bg-transparent text-[14px] text-white outline-none placeholder:text-white/25"
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => setShowPwd((v) => !v)}
                      title={showPwd ? '隐藏密码' : '显示密码'}
                      aria-label={showPwd ? '隐藏密码' : '显示密码'}
                      className="rounded-lg p-1 text-white/35 transition hover:bg-white/10 hover:text-white/75"
                    >
                      {showPwd ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </label>
              </div>

              <div className="mt-4 flex items-center justify-between gap-3 text-[12.5px]">
                <label className="flex cursor-pointer select-none items-center gap-2 text-white/55 hover:text-white/75">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-[#25d366]"
                  />
                  记住账号
                </label>
                <button
                  type="button"
                  onClick={() => {
                    if (!serverOpen) setApiInput(getApiBase())
                    setServerOpen((v) => !v)
                  }}
                  className="inline-flex items-center gap-1.5 text-white/45 transition hover:text-[#7ef0b4]"
                >
                  <Server size={13} /> 服务器设置
                </button>
              </div>

              {serverOpen && (
                <div className="mt-3 rounded-xl border border-white/10 bg-white/[0.04] p-3">
                  <div className="mb-1.5 flex items-center justify-between text-[11.5px] text-white/50">
                    <span>后端服务地址</span>
                    <span className="text-white/30">留空使用当前站点代理</span>
                  </div>
                  <input
                    value={apiInput}
                    onChange={(e) => setApiInput(e.target.value)}
                    placeholder="例如 http://127.0.0.1:49593"
                    spellCheck={false}
                    className="login-field h-10 w-full rounded-lg px-3 text-[12.5px] text-white outline-none placeholder:text-white/25"
                  />
                  <div className="mt-1.5 text-[11px] leading-relaxed text-white/35">
                    同源部署可由服务器反向代理到后端；跨域部署请填写后端完整地址（需开启 CORS）。
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="login-submit group mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-xl text-[14.5px] font-semibold text-white shadow-lg transition disabled:cursor-not-allowed disabled:opacity-70"
              >
                {loading ? (
                  <>
                    <Loader2 size={18} className="animate-spin" /> 正在验证身份…
                  </>
                ) : (
                  <>
                    登录系统
                    <ArrowRight size={17} className="transition-transform group-hover:translate-x-0.5" />
                  </>
                )}
              </button>

              <div className="mt-5 flex items-center justify-center gap-1.5 text-[11.5px] text-white/35">
                <ShieldCheck size={12} className="text-[#5ee89b]/70" />
                密码经 SM2 加密传输 · 登录凭证仅保存在本机
              </div>
            </div>
          </form>

          <div className="mt-5 grid grid-cols-2 gap-2 lg:hidden">
            {FEATURES.slice(0, 4).map((f) => (
              <div key={f.title} className="flex items-center gap-2 rounded-xl border border-white/[0.07] bg-white/[0.035] px-3 py-2 text-[11.5px] text-white/55">
                <span className="text-[#5ee89b]">{f.icon}</span>
                {f.title}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
