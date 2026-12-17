'use client'

import { useState, useEffect, useCallback } from 'react'
import { Switch } from '@/components/ui/switch'
import { Slider } from '@/components/ui/slider'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { toast } from 'sonner'
import { useJarumy } from '@/lib/store'
import { TOOL_CATEGORIES } from '@/lib/tools-data'
import { ToolIcon } from './ToolIcon'
import { TotpLive } from './TotpLive'
import type { SecuritySettings, DesignSettings } from '@/lib/settings'

interface AdminUser { username: string; displayName: string | null; role: string }

interface ManagedUser {
  id: string
  username: string
  displayName: string | null
  role: string
  disabled: boolean
  mustChangePassword: boolean
  twoFactor: boolean
  pending2fa?: boolean
  planCount: number
  createdAt: string
}

const ROLE_OPTIONS: Array<{ id: string; label: string; desc: string }> = [
  { id: 'admin', label: 'Admin', desc: 'Todo: usuarios, ajustes, planos y auditoría' },
  { id: 'editor', label: 'Editor', desc: 'Crea y edita planos propios; sin gestión de usuarios' },
  { id: 'visor', label: 'Visor', desc: 'Solo lectura: consulta planos, sin guardar cambios' },
]

// ---------- bloqueo de login con cuenta regresiva ----------
// El servidor responde 429 con retryAfter (segundos exactos que
// faltan según SU reloj); la UI los convierte en un temporizador
// vivo que baja cada segundo y se recalibra en cada reintento.
const fmtCountdown = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
const LOCK_R = 24
const LOCK_CIRC = 2 * Math.PI * LOCK_R

export const PRIMARY_PRESETS: Record<string, string> = {
  amber: '#f59e0b', orange: '#f97316', emerald: '#10b981', rose: '#f43f5e',
  violet: '#8b5cf6', teal: '#14b8a6', lime: '#84cc16',
}

const TABS = [
  { id: 'resumen', label: 'Resumen', icon: 'Home' },
  { id: 'seguridad', label: 'Seguridad', icon: 'ShieldCheck' },
  { id: 'usuarios', label: 'Usuarios', icon: 'UserCog' },
  { id: 'diseno', label: 'Diseño web', icon: 'Palette' },
  { id: 'cuenta', label: 'Cuenta y clave', icon: 'Users' },
  { id: 'herramientas', label: 'Herramientas', icon: 'Wrench' },
] as const

type TabId = (typeof TABS)[number]['id']

export default function AdminPanel({ onDesignChange }: { onDesignChange: (d: DesignSettings) => void }) {
  const s = useJarumy()
  const [tab, setTab] = useState<TabId>('resumen')
  const [user, setUser] = useState<AdminUser | null>(null)
  const [checking, setChecking] = useState(true)

  // login
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [otp, setOtp] = useState('')
  const [totp, setTotp] = useState<{ active: boolean; pending?: boolean; secret?: string | null } | null>(null)
  const [totpSetup, setTotpSetup] = useState<{ secret: string; uri: string; qrSvg?: string } | null>(null)
  const [totpCode, setTotpCode] = useState('')
  const [totpBusy, setTotpBusy] = useState(false)
  // desactivación del 2FA desde la casilla (requiere código del autenticador)
  const [totpDisableOpen, setTotpDisableOpen] = useState(false)
  const [totpDisableCode, setTotpDisableCode] = useState('')
  const [needs2FA, setNeeds2FA] = useState(false)
  const [loginError, setLoginError] = useState('')
  // pista: la "contraseña" enviada parece un código TOTP de 6 dígitos
  const [pwLooksOtp, setPwLooksOtp] = useState(false)
  const [logging, setLogging] = useState(false)
  // bloqueo con cuenta regresiva (429 del servidor con retryAfter)
  const [lockMsg, setLockMsg] = useState('')
  const [lockUntil, setLockUntil] = useState(0)   // deadline epoch ms
  const [lockTotal, setLockTotal] = useState(0)   // duración inicial (anillo)
  const [lockLeft, setLockLeft] = useState(0)     // segundos restantes

  // settings
  const [security, setSecurity] = useState<SecuritySettings | null>(null)
  const [design, setDesign] = useState<DesignSettings | null>(null)
  const [audit, setAudit] = useState<Array<{ id: string; username: string; action: string; detail: string | null; createdAt: string }>>([])
  const [saving, setSaving] = useState(false)

  // cambio de clave
  const [cur, setCur] = useState('')
  const [nw, setNw] = useState('')
  const [cf, setCf] = useState('')

  // categorías ocultas
  const [hiddenCats, setHiddenCats] = useState<string[]>([])

  // gestión de usuarios (Ola 8)
  const [managedUsers, setManagedUsers] = useState<ManagedUser[] | null>(null)
  const [nuName, setNuName] = useState('')
  const [nuDisplay, setNuDisplay] = useState('')
  const [nuRole, setNuRole] = useState('editor')
  const [nuPass, setNuPass] = useState('')
  const [usersBusy, setUsersBusy] = useState(false)
  const [resetTarget, setResetTarget] = useState<ManagedUser | null>(null)
  const [resetPass, setResetPass] = useState('')

  const refreshUsers = useCallback(async () => {
    try {
      const r = await fetch('/api/users')
      if (!r.ok) { setManagedUsers(null); return }
      const d = await r.json()
      setManagedUsers(d.users ?? [])
    } catch { setManagedUsers(null) }
  }, [])

  // Carga de datos al abrir el panel (sincronización con el servidor)
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (s.adminOpen && user && tab === 'usuarios') refreshUsers()
  }, [s.adminOpen, user, tab, refreshUsers])

  // localStorage solo existe en el cliente: se lee tras hidratar
  useEffect(() => {
    setHiddenCats(JSON.parse(localStorage.getItem('jarumy_hidden_cats') || '[]'))
  }, [])
  /* eslint-enable react-hooks/set-state-in-effect */

  const refresh = useCallback(async () => {
    try {
      const [sess, st, aud] = await Promise.all([
        fetch('/api/auth/session').then((r) => r.json()),
        fetch('/api/settings').then((r) => r.json()),
        fetch('/api/audit').then((r) => (r.ok ? r.json() : null)),
      ])
      if (sess.authenticated) setUser(sess.user)
      setSecurity(st.security)
      setDesign(st.design)
      if (aud?.logs) setAudit(aud.logs)
    } catch { /* noop */ } finally {
      setChecking(false)
    }
  }, [])

  // estado del 2FA TOTP del usuario (cuenta · seguridad · resumen)
  useEffect(() => {
    if (!user || (tab !== 'cuenta' && tab !== 'seguridad' && tab !== 'resumen')) return
    fetch('/api/auth/totp')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) setTotp({ active: !!d.active, pending: !!d.pending, secret: d.secret ?? null }) })
      .catch(() => { /* sin servidor */ })
  }, [user, tab])

  // ---------- acciones 2FA compartidas (casilla de Seguridad · Cuenta y clave) ----------
  // La casilla y el Resumen muestran el estado REAL (totp.active de la BD);
  // el ajuste security.twoFactor se sincroniza en silencio para no mentir en la API.
  const syncTwoFactorSetting = (active: boolean) => {
    setTotp({ active, pending: false })
    if (security) {
      const next = { ...security, twoFactor: active }
      setSecurity(next)
      void fetch('/api/settings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ security: next, design }),
      }).catch(() => { /* mejor esfuerzo */ })
    }
  }

  // activar la casilla → genera secreto + QR y abre el flujo de confirmación
  const startTotpSetup = async () => {
    if (totpBusy || totpSetup) return
    setTotpBusy(true)
    setTotpDisableOpen(false)
    try {
      const r = await fetch('/api/auth/totp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'setup' }) })
      const d = await r.json()
      if (r.ok) {
        setTotpSetup({ secret: d.secret, uri: d.uri, qrSvg: d.qrSvg })
        setTotp({ active: false, pending: true })
        toast.success('QR generado — escanéelo con Google Authenticator')
      } else toast.error(d.error || 'No se pudo generar el secreto')
    } finally { setTotpBusy(false) }
  }

  const confirmTotpSetup = async () => {
    setTotpBusy(true)
    try {
      const r = await fetch('/api/auth/totp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'verify', code: totpCode }) })
      const d = await r.json()
      if (r.ok) {
        setTotpSetup(null)
        setTotpCode('')
        syncTwoFactorSetting(true)
        toast.success('2FA activado — el login exigirá su código')
      } else toast.error(d.error || 'Código incorrecto')
    } finally { setTotpBusy(false) }
  }

  const disableTotpWithCode = async (code: string) => {
    setTotpBusy(true)
    try {
      const r = await fetch('/api/auth/totp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'disable', code }) })
      const d = await r.json()
      if (r.ok) {
        setTotpDisableOpen(false)
        setTotpDisableCode('')
        setTotpSetup(null)
        syncTwoFactorSetting(false)
        toast.success('2FA desactivado')
      } else toast.error(d.error || 'No se pudo desactivar')
      return r.ok
    } finally { setTotpBusy(false) }
  }

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (s.adminOpen) refresh() }, [s.adminOpen, refresh])

  // ---------- ticker de la cuenta regresiva (1 tick/s) ----------
  // Al llegar a 0 avisa y limpia; si el usuario reintenta antes, el
  // servidor devuelve un retryAfter fresco y el contador se recalibra.
  useEffect(() => {
    if (!lockUntil) return
    const tick = () => {
      const left = Math.max(0, Math.ceil((lockUntil - Date.now()) / 1000))
      setLockLeft(left)
      if (left <= 0) {
        setLockUntil(0)
        setLockTotal(0)
        setLockMsg('')
        toast.success('Tiempo de espera cumplido — ya puede reintentar el acceso')
      }
    }
    tick()
    const t = setInterval(tick, 1000)
    return () => clearInterval(t)
  }, [lockUntil])

  const doLogin = async (e?: React.FormEvent, otpVal?: string) => {
    e?.preventDefault()
    setLogging(true)
    setLoginError('')
    setPwLooksOtp(false)
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, otp: otpVal }),
      })
      const data = await res.json()
      // 429 con espera conocida → cuenta regresiva en vivo (m:ss)
      const waitS = Math.max(0, Math.floor(Number(data.retryAfter) || 0))
      if (waitS > 0) {
        setNeeds2FA(false)
        setLockMsg(String(data.error || 'Acceso temporalmente bloqueado'))
        setLockUntil(Date.now() + waitS * 1000)
        setLockTotal(waitS)
        setLockLeft(waitS)
        setLoginError('')
      } else if (data.requires2FA) {
        setNeeds2FA(true)
        if (data.method === 'totp') {
          if (otpVal && data.error) setLoginError(data.error)
          else toast.info('Escriba el código de 6 dígitos de su app autenticadora')
        }
      } else if (!res.ok) {
        setLoginError(data.error || 'Error de autenticación')
        // ¿puso el código del autenticador en el campo Contraseña?
        // (error típico en el primer login con 2FA: el código se pide
        // DESPUÉS, en el paso siguiente a usuario y contraseña)
        setPwLooksOtp(res.status === 401 && /^\d{6}$/.test(String(password || '').trim()))
      } else {
        setUser(data.user)
        setLockMsg('')
        setLockUntil(0)
        setLockLeft(0)
        setLockTotal(0)
        setPwLooksOtp(false)
        toast.success(`Bienvenido, ${data.user.displayName || data.user.username}`)
        refresh()
      }
    } catch {
      setLoginError('Error de conexión con el servidor')
    } finally {
      setLogging(false)
    }
  }

  const doLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' })
    setUser(null)
    setUsername('')
    setPassword('')
    setOtp('')
    setNeeds2FA(false)
    setLockMsg('')
    setLockUntil(0)
    setLockLeft(0)
    setLockTotal(0)
    setPwLooksOtp(false)
    toast.success('Sesión cerrada')
  }

  const saveSettings = async (sec?: SecuritySettings, des?: DesignSettings) => {
    setSaving(true)
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ security: sec ?? security, design: des ?? design }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      if (sec) setSecurity(sec)
      if (des) { setDesign(des); onDesignChange(des) }
      toast.success('Configuración guardada')
      const aud = await fetch('/api/audit').then((r) => (r.ok ? r.json() : null))
      if (aud?.logs) setAudit(aud.logs)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al guardar')
    } finally {
      setSaving(false)
    }
  }

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!security) return
    const errs: string[] = []
    if (nw.length < security.minPasswordLength) errs.push(`mínimo ${security.minPasswordLength} caracteres`)
    if (security.requireUpper && !/[A-ZÁÉÍÓÚÑ]/.test(nw)) errs.push('una mayúscula')
    if (security.requireDigit && !/[0-9]/.test(nw)) errs.push('un número')
    if (security.requireSymbol && !/[^A-Za-z0-9]/.test(nw)) errs.push('un símbolo')
    if (errs.length) { toast.error(`La contraseña debe incluir: ${errs.join(', ')}`); return }
    if (nw !== cf) { toast.error('Las contraseñas no coinciden'); return }
    try {
      const res = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: cur, newPassword: nw, confirmPassword: cf }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      toast.success('Contraseña actualizada correctamente')
      setCur(''); setNw(''); setCf('')
      refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al cambiar la clave')
    }
  }

  if (!s.adminOpen) return null

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 backdrop-blur-sm p-2 sm:p-6">
      <div className="w-full max-w-5xl h-full max-h-[92vh] rounded-2xl border jy-border jy-bg shadow-2xl overflow-hidden flex flex-col jy-pop-in">
        {/* header */}
        <div className="flex items-center gap-3 px-5 py-3 border-b jy-border shrink-0"
          style={{ background: 'linear-gradient(90deg, rgba(245,158,11,0.12), transparent 60%)' }}>
          <span className="flex items-center justify-center w-9 h-9 rounded-xl jy-bg-primary text-zinc-950 font-black text-lg">
            {(design?.logoInitial) || 'J'}
          </span>
          <div className="min-w-0">
            <h2 className="text-[15px] font-black jy-text leading-tight truncate">
              Panel de Administración — {design?.brand || 'Jarumy app'}
            </h2>
            <p className="text-[10.5px] jy-muted">
              {user ? `Sesión: ${user.displayName || user.username} · ${user.role}` : 'Autenticación requerida'}
            </p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {user && (
              <Button variant="outline" size="sm" onClick={doLogout} className="h-8 text-[11px]">
                Cerrar sesión
              </Button>
            )}
            <button onClick={() => s.setAdminOpen(false)} className="jy-muted hover:text-amber-400 p-1"
              title="Volver a la app">
              <ToolIcon name="X" size={18} />
            </button>
          </div>
        </div>

        {/* body */}
        <div className="flex flex-1 min-h-0">
          {/* sidebar */}
          <nav className="w-40 sm:w-48 border-r jy-border py-3 shrink-0 hidden xs:block sm:flex flex-col gap-0.5 px-2"
            style={{ display: 'flex' }}>
            {TABS.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                disabled={!user}
                className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-[12px] font-semibold text-left transition-colors disabled:opacity-40
                  ${tab === t.id ? 'bg-amber-500/15 text-amber-300' : 'jy-muted hover:bg-white/5 hover:jy-text'}`}
              >
                <ToolIcon name={t.icon} size={15} />
                {t.label}
              </button>
            ))}
          </nav>

          <div className="flex-1 overflow-y-auto jy-scroll p-5">
            {/* ---------------- LOGIN ---------------- */}
            {!user && (
              <div className="max-w-xs mx-auto pt-6">
                {checking ? (
                  <p className="text-center jy-muted text-sm py-8">Verificando sesión…</p>
                ) : (
                  <form onSubmit={(e) => doLogin(e)} className="space-y-3.5">
                    <div className="text-center mb-4">
                      <span className="inline-flex items-center justify-center w-14 h-14 rounded-2xl jy-bg-primary text-zinc-950 mb-2 jy-pulse">
                        <ToolIcon name="ShieldCheck" size={26} />
                      </span>
                      <h3 className="text-base font-bold jy-text">Acceso administrador</h3>
                      <p className="text-[11px] jy-muted">Seguridad Jarumy · v1.0</p>
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-[11px] jy-muted">Usuario</Label>
                      <Input value={username} onChange={(e) => setUsername(e.target.value)}
                        placeholder="Usuario" autoComplete="username" className="h-9 bg-black/20" />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-[11px] jy-muted">Contraseña</Label>
                      <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••" autoComplete="current-password" className="h-9 bg-black/20" />
                    </div>
                    {needs2FA && (
                      <div className="space-y-1.5 rounded-lg border border-amber-500/40 bg-amber-500/8 p-3">
                        <Label className="text-[11px] text-amber-300">Código del autenticador (TOTP · 6 dígitos)</Label>
                        <Input value={otp} onChange={(e) => setOtp(e.target.value)}
                          placeholder="123 456" inputMode="numeric" className="h-9 bg-black/20 font-mono" />
                        <Button type="button" size="sm" className="w-full h-8"
                          onClick={() => doLogin(undefined, otp)} disabled={logging}>
                          Verificar código
                        </Button>
                        <p className="text-[9.5px] jy-muted leading-relaxed">
                          Escriba el código <b className="jy-text">actual</b> de Google Authenticator (se
                          renueva cada 30 s). El código se solicita <b className="jy-text">después</b> de
                          usuario y contraseña.
                        </p>
                      </div>
                    )}
                    {lockLeft > 0 ? (
                      <div
                        className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 flex items-center gap-3 select-none"
                        role="status"
                        aria-label="Cuenta bloqueada temporalmente. Reintento disponible al terminar la cuenta regresiva."
                      >
                        {/* anillo de progreso de la espera (mismo lenguaje visual del Autenticador Jarumy) */}
                        <svg width="56" height="56" viewBox="0 0 56 56" className="shrink-0" aria-hidden="true">
                          <circle cx="28" cy="28" r={LOCK_R} fill="none" stroke="currentColor" strokeWidth="4" className="text-white/10" />
                          <circle
                            cx="28" cy="28" r={LOCK_R} fill="none"
                            stroke={lockLeft <= 10 ? '#fb7185' : '#f43f5e'}
                            strokeWidth="4" strokeLinecap="round"
                            strokeDasharray={LOCK_CIRC}
                            strokeDashoffset={LOCK_CIRC * (1 - (lockTotal > 0 ? lockLeft / lockTotal : 0))}
                            transform="rotate(-90 28 28)"
                            style={{ transition: 'stroke-dashoffset 0.9s linear, stroke 0.3s' }}
                          />
                          <text x="28" y="32.5" textAnchor="middle" fontSize="11.5" fontWeight="700" fill="currentColor" className="jy-text font-mono">
                            {fmtCountdown(lockLeft)}
                          </text>
                        </svg>
                        <div className="min-w-0">
                          <p className="text-[11px] font-semibold text-rose-300 leading-snug flex items-center gap-1.5">
                            <ToolIcon name="Clock" size={12} className="shrink-0" /> {lockMsg}
                          </p>
                          <p className="text-[9.5px] jy-muted mt-1 leading-relaxed">
                            Reintento disponible al terminar la cuenta regresiva.
                          </p>
                        </div>
                      </div>
                    ) : loginError ? (
                      <div className="space-y-1">
                        <p className="text-[11px] text-rose-400">{loginError}</p>
                        {pwLooksOtp && (
                          <p className="text-[10px] text-amber-300 leading-relaxed">
                            Pista: el código de 6 dígitos del autenticador se solicita en el paso
                            siguiente — verifique que el campo Contraseña contenga su contraseña
                            (no el código) y que el usuario esté escrito exactamente como siempre
                            (mayúsculas indiferentes; punto y espacio sí cuentan).
                          </p>
                        )}
                      </div>
                    ) : null}
                    <Button type="submit" className="w-full" disabled={logging || !username || !password}>
                      {logging ? 'Verificando…' : 'Iniciar sesión'}
                    </Button>
                    <div className="rounded-md border jy-border bg-black/15 px-3 py-2 text-[10px] jy-muted leading-relaxed">
                      <b className="jy-text">Primer acceso:</b> el usuario administrador se crea la primera vez que el
                      servidor arranca. Su contraseña inicial se imprime en el registro del servidor (variable
                      <span className="font-mono text-amber-300"> JARUMY_ADMIN_PASSWORD</span> para fijarla usted mismo).
                      Cámbiela luego desde <b>Cuenta y clave</b> y active el 2FA real (TOTP).
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* ---------------- RESUMEN ---------------- */}
            {user && tab === 'resumen' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {[
                    { v: String(managedUsers?.length ?? (user ? 1 : 0)), l: 'Usuarios', i: 'Users' },
                    { v: String(audit.length), l: 'Eventos de auditoría', i: 'History' },
                    { v: String(totp?.active ? 'Sí' : 'No'), l: '2FA activo', i: 'ShieldCheck' },
                    { v: `${security?.sessionTimeout ?? 30} min`, l: 'Timeout de sesión', i: 'Activity' },
                  ].map((c, i) => (
                    <div key={i} className="rounded-xl border jy-border jy-bg2 p-3">
                      <ToolIcon name={c.i} className="text-amber-400 mb-1.5" size={16} />
                      <p className="text-lg font-black jy-text leading-none">{c.v}</p>
                      <p className="text-[10px] jy-muted mt-1">{c.l}</p>
                    </div>
                  ))}
                </div>
                <div className="rounded-xl border jy-border overflow-hidden">
                  <div className="px-3 py-2 border-b jy-border flex items-center gap-2">
                    <ToolIcon name="History" className="text-amber-400" size={14} />
                    <span className="text-[12px] font-bold jy-text">Registro de auditoría (últimos 30)</span>
                  </div>
                  <div className="max-h-64 overflow-y-auto jy-scroll">
                    {audit.length === 0 && <p className="p-3 text-[11px] jy-muted">Sin eventos registrados aún.</p>}
                    {audit.map((a) => (
                      <div key={a.id} className="flex items-center gap-3 px-3 py-1.5 border-b border-white/4 text-[11px]">
                        <span className={`font-mono shrink-0 ${
                          a.action.includes('fallido') ? 'text-rose-400' : 'text-emerald-400'}`}>
                          {new Date(a.createdAt).toLocaleTimeString('es-PE')}
                        </span>
                        <span className="jy-muted shrink-0 w-32 truncate">{new Date(a.createdAt).toLocaleDateString('es-PE')}</span>
                        <span className="jy-text font-semibold shrink-0">{a.username}</span>
                        <span className="text-amber-300/90 shrink-0">{a.action}</span>
                        <span className="jy-muted truncate">{a.detail}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* ---------------- SEGURIDAD ---------------- */}
            {user && tab === 'seguridad' && security && (
              <div className="space-y-4 max-w-xl">
                <SectionTitle icon="ShieldCheck" title="Autenticación" desc="Control de accesos al panel de administración" />
                <div className="rounded-xl border jy-border jy-bg2 divide-y divide-white/5">
                  {/* casilla 2FA conectada al TOTP REAL: al activarla se genera
                      el QR escaneable; se enciende al confirmar el código */}
                  <div className="px-4 py-3">
                    <div className="flex items-center justify-between gap-4">
                      <Field
                        label="Autenticación en dos factores (2FA)"
                        desc={totp?.active
                          ? 'ACTIVO: el login exige el código de 6 dígitos de su app autenticadora'
                          : totpSetup
                            ? 'Escanee el QR y confirme el código — la casilla se encenderá al activarse'
                            : 'Al activarla se muestra el código QR para escanear con Google Authenticator'}
                      />
                      <Switch
                        checked={!!totp?.active}
                        onCheckedChange={(v) => {
                          if (v === !!totp?.active) return
                          if (v) void startTotpSetup()
                          else setTotpDisableOpen(true)
                        }}
                      />
                    </div>

                    {/* secreto pendiente de un intento anterior */}
                    {totp?.pending && !totpSetup && !totp?.active && (
                      <div className="mt-2.5 rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2 text-[10.5px] text-amber-300 leading-relaxed">
                        Tiene un secreto TOTP pendiente de confirmación (aún no se exige en el login).
                        <button type="button" className="underline font-semibold ml-1" onClick={() => { setTotpSetup(null); void startTotpSetup() }}>
                          Regenerar QR
                        </button>
                      </div>
                    )}

                    {/* flujo de configuración: QR + match + confirmación */}
                    {totpSetup && (
                      <div className="mt-3">
                        <TotpSetupFlow
                          setup={totpSetup}
                          code={totpCode}
                          setCode={setTotpCode}
                          busy={totpBusy}
                          onConfirm={() => void confirmTotpSetup()}
                          onCancel={() => { setTotpSetup(null); setTotpCode('') }}
                        />
                      </div>
                    )}

                    {/* desactivación con código del autenticador */}
                    {totpDisableOpen && (
                      <div className="mt-3 rounded-lg border jy-border bg-black/20 p-3 space-y-2">
                        <p className="text-[11px] jy-muted leading-relaxed">
                          Para desactivar el 2FA escriba el código actual de su app autenticadora:
                        </p>
                        <div className="flex gap-2">
                          <Input value={totpDisableCode}
                            onChange={(e) => setTotpDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            placeholder="123 456" inputMode="numeric" className="h-9 bg-black/20 font-mono" />
                          <Button type="button" disabled={totpDisableCode.length < 6 || totpBusy}
                            onClick={() => void disableTotpWithCode(totpDisableCode)}>
                            Desactivar
                          </Button>
                          <Button type="button" variant="ghost" size="sm" className="h-9"
                            onClick={() => { setTotpDisableOpen(false); setTotpDisableCode('') }}>
                            Cancelar
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                  <SliderRow
                    label="Timeout de sesión"
                    desc="Los administradores serán desconectados tras este tiempo de inactividad"
                    value={security.sessionTimeout} min={5} max={120} step={5}
                    fmt={(v) => `${v} minutos`}
                    onChange={(v) => setSecurity({ ...security, sessionTimeout: v })}
                  />
                  <SliderRow
                    label="Intentos máximos de inicio de sesión"
                    desc="Bloqueo temporal de la cuenta al superar los intentos fallidos"
                    value={security.maxAttempts} min={3} max={10} step={1}
                    fmt={(v) => `${v} intentos`}
                    onChange={(v) => setSecurity({ ...security, maxAttempts: v })}
                  />
                  <SliderRow
                    label="Duración del bloqueo"
                    value={security.lockMinutes} min={1} max={30} step={1}
                    fmt={(v) => `${v} minutos`}
                    onChange={(v) => setSecurity({ ...security, lockMinutes: v })}
                  />
                  <SwitchRow
                    label="Registro de auditoría"
                    desc="Guarda cada inicio de sesión, cambio de clave y configuración"
                    checked={security.auditEnabled}
                    onChange={(v) => setSecurity({ ...security, auditEnabled: v })}
                  />
                </div>

                <SectionTitle icon="Lock" title="Política de contraseñas" desc="Reglas aplicadas al crear o cambiar contraseñas" />
                <div className="rounded-xl border jy-border jy-bg2 divide-y divide-white/5">
                  <SliderRow
                    label="Longitud mínima"
                    value={security.minPasswordLength} min={6} max={20} step={1}
                    fmt={(v) => `${v} caracteres`}
                    onChange={(v) => setSecurity({ ...security, minPasswordLength: v })}
                  />
                  <SwitchRow label="Requerir mayúscula" checked={security.requireUpper}
                    onChange={(v) => setSecurity({ ...security, requireUpper: v })} />
                  <SwitchRow label="Requerir número" checked={security.requireDigit}
                    onChange={(v) => setSecurity({ ...security, requireDigit: v })} />
                  <SwitchRow label="Requerir símbolo (!@#$…)" checked={security.requireSymbol}
                    onChange={(v) => setSecurity({ ...security, requireSymbol: v })} />
                </div>

                <div className="flex items-center gap-2">
                  <Button onClick={() => saveSettings(security)} disabled={saving}>
                    {saving ? 'Guardando…' : 'Guardar seguridad'}
                  </Button>
                  <Button variant="outline" onClick={() => setSecurity(security)}>Descartar</Button>
                </div>
              </div>
            )}

            {/* ---------------- USUARIOS (roles admin/editor/visor) ---------------- */}
            {user && tab === 'usuarios' && (
              <div className="space-y-4 max-w-2xl">
                <SectionTitle icon="UserCog" title="Gestión de usuarios" desc="Cree cuentas con roles y controle el acceso de su estudio" />

                {/* ---- crear usuario ---- */}
                <div className="rounded-xl border jy-border jy-bg2 p-3 space-y-2.5">
                  <p className="text-[11px] font-bold jy-text">Nuevo usuario</p>
                  <div className="grid sm:grid-cols-2 gap-2">
                    <div>
                      <Label className="text-[10px] jy-muted">Usuario (acceso)</Label>
                      <Input value={nuName} onChange={(e) => setNuName(e.target.value)} placeholder="jperez" className="h-8 text-[12px]" autoComplete="off" />
                    </div>
                    <div>
                      <Label className="text-[10px] jy-muted">Nombre a mostrar</Label>
                      <Input value={nuDisplay} onChange={(e) => setNuDisplay(e.target.value)} placeholder="Jorge Pérez" className="h-8 text-[12px]" autoComplete="off" />
                    </div>
                  </div>
                  <div className="grid sm:grid-cols-[1fr_auto] gap-2 items-end">
                    <div>
                      <Label className="text-[10px] jy-muted">Contraseña inicial (debe cambiarla al entrar)</Label>
                      <Input type="password" value={nuPass} onChange={(e) => setNuPass(e.target.value)} placeholder="Mínimo según política" className="h-8 text-[12px]" autoComplete="new-password" />
                    </div>
                    <div className="flex gap-1 rounded-lg border jy-border p-0.5">
                      {ROLE_OPTIONS.map((r) => (
                        <button key={r.id} onClick={() => setNuRole(r.id)} title={r.desc}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold ${nuRole === r.id ? 'jy-bg-primary text-zinc-950' : 'jy-muted hover:jy-text'}`}>
                          {r.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <Button
                    disabled={usersBusy || !nuName.trim() || !nuPass}
                    onClick={async () => {
                      setUsersBusy(true)
                      try {
                        const r = await fetch('/api/users', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ username: nuName.trim(), password: nuPass, displayName: nuDisplay.trim(), role: nuRole }),
                        })
                        const d = await r.json()
                        if (!r.ok) throw new Error(d.error || 'Error al crear')
                        toast.success(`Usuario ${d.user.username} creado`, { description: `Rol: ${d.user.role} · debe cambiar su clave al entrar` })
                        setNuName(''); setNuDisplay(''); setNuPass('')
                        refreshUsers()
                      } catch (err) {
                        toast.error('No se pudo crear el usuario', { description: String(err instanceof Error ? err.message : err) })
                      } finally { setUsersBusy(false) }
                    }}
                  >
                    {usersBusy ? 'Creando…' : 'Crear usuario'}
                  </Button>
                </div>

                {/* ---- tabla de usuarios ---- */}
                <div className="rounded-xl border jy-border overflow-hidden">
                  <div className="px-3 py-2 border-b jy-border flex items-center gap-2">
                    <ToolIcon name="Users" className="text-amber-400" size={14} />
                    <span className="text-[12px] font-bold jy-text">Usuarios ({managedUsers?.length ?? 0})</span>
                  </div>
                  {managedUsers === null && <p className="p-3 text-[11px] jy-muted">Cargando usuarios… (requiere rol admin)</p>}
                  {managedUsers?.map((u) => (
                    <div key={u.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5 border-b border-white/4">
                      <div className="min-w-0 flex-1">
                        <p className="text-[12px] font-bold jy-text leading-tight">
                          {u.displayName || u.username}
                          {u.disabled && <span className="ml-1.5 text-[9px] font-bold text-rose-400">DESHABILITADO</span>}
                          {u.mustChangePassword && !u.disabled && <span className="ml-1.5 text-[9px] text-amber-400">debe cambiar clave</span>}
                        </p>
                        <p className="text-[10px] jy-muted leading-tight">
                          @{u.username} · {u.planCount} plano(s) · {u.twoFactor ? '2FA activo' : u.pending2fa ? '2FA pendiente' : 'sin 2FA'} · desde {new Date(u.createdAt).toLocaleDateString('es-PE')}
                        </p>
                      </div>
                      <div className="flex gap-0.5 rounded-lg border jy-border p-0.5">
                        {ROLE_OPTIONS.map((r) => (
                          <button
                            key={r.id}
                            title={r.desc}
                            disabled={usersBusy}
                            onClick={async () => {
                              if (u.role === r.id) return
                              setUsersBusy(true)
                              try {
                                const res = await fetch(`/api/users/${u.id}`, {
                                  method: 'PATCH',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ role: r.id }),
                                })
                                const d = await res.json()
                                if (!res.ok) throw new Error(d.error || 'Error')
                                toast.success(`Rol de ${u.username} → ${r.label}`)
                                refreshUsers()
                              } catch (err) {
                                toast.error('No se pudo cambiar el rol', { description: String(err instanceof Error ? err.message : err) })
                              } finally { setUsersBusy(false) }
                            }}
                            className={`px-2 py-0.5 rounded-md text-[10.5px] font-bold ${u.role === r.id ? 'jy-bg-primary text-zinc-950' : 'jy-muted hover:jy-text'} disabled:opacity-40`}
                          >
                            {r.label}
                          </button>
                        ))}
                      </div>
                      <button
                        disabled={usersBusy}
                        title={u.disabled ? 'Habilitar' : 'Deshabilitar (revoca sus sesiones)'}
                        onClick={async () => {
                          setUsersBusy(true)
                          try {
                            const res = await fetch(`/api/users/${u.id}`, {
                              method: 'PATCH',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ disabled: !u.disabled }),
                            })
                            const d = await res.json()
                            if (!res.ok) throw new Error(d.error || 'Error')
                            toast.success(u.disabled ? `${u.username} habilitado` : `${u.username} deshabilitado`)
                            refreshUsers()
                          } catch (err) {
                            toast.error('No se pudo cambiar el estado', { description: String(err instanceof Error ? err.message : err) })
                          } finally { setUsersBusy(false) }
                        }}
                        className="flex h-7 w-7 items-center justify-center rounded-lg border jy-border jy-muted hover:jy-text hover:border-amber-500/40 disabled:opacity-40"
                      >
                        <ToolIcon name={u.disabled ? 'ToggleRight' : 'ToggleLeft'} size={14} />
                      </button>
                      <button
                        title="Restablecer contraseña"
                        onClick={() => { setResetTarget(u); setResetPass('') }}
                        className="flex h-7 w-7 items-center justify-center rounded-lg border jy-border jy-muted hover:jy-text hover:border-amber-500/40"
                      >
                        <ToolIcon name="KeyRound" size={13} />
                      </button>
                      {(u.twoFactor || u.pending2fa) && (
                        <button
                          disabled={usersBusy}
                          title={u.twoFactor ? 'Restablecer 2FA (usuario perdió su app autenticadora)' : 'Descartar secreto TOTP pendiente'}
                          onClick={async () => {
                            const ok = window.confirm(`¿Restablecer el 2FA de ${u.username}? Deberá volver a configurarlo desde su cuenta.`)
                            if (!ok) return
                            setUsersBusy(true)
                            try {
                              const res = await fetch(`/api/users/${u.id}`, {
                                method: 'PATCH',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ resetTwoFactor: true }),
                              })
                              const d = await res.json()
                              if (!res.ok) throw new Error(d.error || 'Error')
                              toast.success(`2FA de ${u.username} restablecido`)
                              refreshUsers()
                            } catch (err) {
                              toast.error('No se pudo restablecer el 2FA', { description: String(err instanceof Error ? err.message : err) })
                            } finally { setUsersBusy(false) }
                          }}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border jy-border jy-muted hover:jy-text hover:border-rose-500/40 disabled:opacity-40"
                        >
                          <ToolIcon name="ShieldOff" size={13} />
                        </button>
                      )}
                      <button
                        disabled={usersBusy || u.username === user.username}
                        title={u.username === user.username ? 'No puede deshabilitar su propia cuenta' : 'Deshabilitar (blando)'}
                        onClick={async () => {
                          setUsersBusy(true)
                          try {
                            const res = await fetch(`/api/users/${u.id}`, { method: 'DELETE' })
                            const d = await res.json()
                            if (!res.ok) throw new Error(d.error || 'Error')
                            toast.success(`${u.username} deshabilitado`)
                            refreshUsers()
                          } catch (err) {
                            toast.error('No se pudo deshabilitar', { description: String(err instanceof Error ? err.message : err) })
                          } finally { setUsersBusy(false) }
                        }}
                        className="flex h-7 w-7 items-center justify-center rounded-lg border jy-border text-rose-400/80 hover:text-rose-300 hover:border-rose-500/40 disabled:opacity-30"
                      >
                        <ToolIcon name="Trash2" size={13} />
                      </button>
                    </div>
                  ))}
                  <p className="p-2.5 text-[9.5px] jy-muted">
                    El borrado es lógico (deshabilitado): conserva planos y auditoría. Los roles se aplican en el servidor:
                    visor no puede guardar planos ni crear enlaces; editor sí; admin gestiona usuarios y ajustes.
                  </p>
                </div>

                {/* ---- diálogo restablecer clave ---- */}
                {resetTarget && (
                  <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true">
                    <div className="w-full max-w-sm rounded-2xl border jy-border jy-bg2 p-4 space-y-3">
                      <p className="text-[13px] font-bold jy-text">Restablecer clave de {resetTarget.username}</p>
                      <p className="text-[10.5px] jy-muted">
                        La nueva clave debe cumplir la política. Se revocan TODAS sus sesiones y deberá cambiarla al volver a entrar.
                      </p>
                      <Input
                        type="password" value={resetPass} onChange={(e) => setResetPass(e.target.value)}
                        placeholder="Nueva contraseña" className="h-9 text-[12px]" autoComplete="new-password"
                        onKeyDown={async (e) => { if (e.key === 'Enter' && resetPass) { (document.activeElement as HTMLElement)?.blur(); } }}
                      />
                      <div className="flex justify-end gap-2">
                        <Button variant="outline" onClick={() => setResetTarget(null)}>Cancelar</Button>
                        <Button
                          disabled={usersBusy || !resetPass}
                          onClick={async () => {
                            setUsersBusy(true)
                            try {
                              const res = await fetch(`/api/users/${resetTarget.id}`, {
                                method: 'PATCH',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ password: resetPass }),
                              })
                              const d = await res.json()
                              if (!res.ok) throw new Error(d.error || 'Error')
                              toast.success(`Clave de ${resetTarget.username} restablecida`)
                              setResetTarget(null)
                              refreshUsers()
                            } catch (err) {
                              toast.error('No se pudo restablecer', { description: String(err instanceof Error ? err.message : err) })
                            } finally { setUsersBusy(false) }
                          }}
                        >
                          Restablecer
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ---------------- DISEÑO ---------------- */}
            {user && tab === 'diseno' && design && (
              <div className="space-y-4 max-w-xl">
                <SectionTitle icon="Palette" title="Identidad de la aplicación" desc="Personaliza el nombre y el logotipo" />
                <div className="rounded-xl border jy-border jy-bg2 divide-y divide-white/5">
                  <InputRow label="Nombre de la marca" value={design.brand}
                    onChange={(v) => { const d = { ...design, brand: v }; setDesign(d); onDesignChange(d) }} />
                  <InputRow label="Inicial del logotipo" value={design.logoInitial} max={2}
                    onChange={(v) => { const d = { ...design, logoInitial: v.slice(0, 2) }; setDesign(d); onDesignChange(d) }} />
                  <div className="flex items-center justify-between px-4 py-3">
                    <Field label="Tema de la interfaz" desc="Oscuro estilo CAD o claro estilo lámina" />
                    <div className="flex gap-1 rounded-lg border jy-border p-0.5">
                      {(['dark', 'light'] as const).map((t) => (
                        <button key={t} onClick={() => { const d = { ...design, theme: t }; setDesign(d); onDesignChange(d) }}
                          className={`px-3 py-1 rounded-md text-[11px] font-bold ${design.theme === t ? 'jy-bg-primary text-zinc-950' : 'jy-muted'}`}>
                          {t === 'dark' ? 'Oscuro' : 'Claro'}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <SectionTitle icon="Sparkles" title="Colores y forma" desc="Se aplican en vivo a toda la aplicación" />
                <div className="rounded-xl border jy-border jy-bg2 divide-y divide-white/5">
                  <div className="px-4 py-3">
                    <Field label="Color primario" />
                    <div className="flex gap-1.5 mt-2 flex-wrap">
                      {Object.entries(PRIMARY_PRESETS).map(([k, c]) => (
                        <button key={k} title={k}
                          onClick={() => { const d = { ...design, primaryColor: k }; setDesign(d); onDesignChange(d) }}
                          className={`w-8 h-8 rounded-lg border-2 transition-transform hover:scale-110 ${design.primaryColor === k ? 'border-white scale-110' : 'border-transparent'}`}
                          style={{ background: c }} />
                      ))}
                    </div>
                  </div>
                  <div className="px-4 py-3">
                    <Field label="Color de acento" />
                    <div className="flex gap-1.5 mt-2 flex-wrap">
                      {Object.entries(PRIMARY_PRESETS).map(([k, c]) => (
                        <button key={k} title={k}
                          onClick={() => { const d = { ...design, accentColor: k }; setDesign(d); onDesignChange(d) }}
                          className={`w-8 h-8 rounded-lg border-2 transition-transform hover:scale-110 ${design.accentColor === k ? 'border-white scale-110' : 'border-transparent'}`}
                          style={{ background: c }} />
                      ))}
                    </div>
                  </div>
                  <SliderRow label="Radio de bordes" value={design.radius} min={4} max={24} step={1}
                    fmt={(v) => `${v} px`}
                    onChange={(v) => { const d = { ...design, radius: v }; setDesign(d); onDesignChange(d) }} />
                  <div className="flex items-center justify-between px-4 py-3">
                    <Field label="Densidad de la interfaz" />
                    <div className="flex gap-1 rounded-lg border jy-border p-0.5">
                      {(['compact', 'comfortable', 'spacious'] as const).map((t) => (
                        <button key={t} onClick={() => { const d = { ...design, density: t }; setDesign(d); onDesignChange(d) }}
                          className={`px-2.5 py-1 rounded-md text-[10.5px] font-bold ${design.density === t ? 'jy-bg-primary text-zinc-950' : 'jy-muted'}`}>
                          {t === 'compact' ? 'Compacta' : t === 'comfortable' ? 'Media' : 'Amplia'}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex gap-2">
                  <Button onClick={() => saveSettings(undefined, design)} disabled={saving}>
                    {saving ? 'Guardando…' : 'Guardar diseño'}
                  </Button>
                </div>
              </div>
            )}

            {/* ---------------- CUENTA / CLAVE ---------------- */}
            {user && tab === 'cuenta' && security && (
              <div className="space-y-4 max-w-md">
                <SectionTitle icon="Users" title="Cuenta de administrador" desc="Datos de la cuenta actual" />
                <div className="rounded-xl border jy-border jy-bg2 p-4 space-y-2 text-[12.5px]">
                  <div className="flex justify-between"><span className="jy-muted">Usuario</span><b className="jy-text">{user.username}</b></div>
                  <div className="flex justify-between"><span className="jy-muted">Nombre</span><b className="jy-text">{user.displayName}</b></div>
                  <div className="flex justify-between"><span className="jy-muted">Rol</span><b className="text-amber-300">{user.role}</b></div>
                </div>

                <SectionTitle icon="Lock" title="Cambiar contraseña" desc={`Política actual: mín. ${security.minPasswordLength} caracteres${security.requireUpper ? ', mayúscula' : ''}${security.requireDigit ? ', número' : ''}${security.requireSymbol ? ', símbolo' : ''}`} />
                <form onSubmit={changePassword} className="rounded-xl border jy-border jy-bg2 p-4 space-y-3">
                  <div className="space-y-1.5">
                    <Label className="text-[11px] jy-muted">Contraseña actual</Label>
                    <Input type="password" value={cur} onChange={(e) => setCur(e.target.value)} className="h-9 bg-black/20" />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-[11px] jy-muted">Nueva contraseña</Label>
                    <Input type="password" value={nw} onChange={(e) => setNw(e.target.value)} className="h-9 bg-black/20" />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-[11px] jy-muted">Confirmar nueva contraseña</Label>
                    <Input type="password" value={cf} onChange={(e) => setCf(e.target.value)} className="h-9 bg-black/20" />
                  </div>
                  <Button type="submit" disabled={!cur || !nw || !cf} className="w-full">
                    Actualizar contraseña
                  </Button>
                </form>

                {/* ---------- 2FA REAL (TOTP RFC 6238) ---------- */}
                <SectionTitle icon="ShieldCheck" title="Doble factor (TOTP real)" desc="Compatible con Google Authenticator, Authy, 1Password, Bitwarden…" />
                <div className="rounded-xl border jy-border jy-bg2 p-4 space-y-3">
                  {totp?.active && !totpSetup && (
                    <>
                      <div className="flex items-center gap-2 text-[12px] text-emerald-400 font-bold">
                        <ToolIcon name="ShieldCheck" size={15} /> 2FA ACTIVO — el login exige el código de 6 dígitos
                        <span className="ml-auto" />
                        <Button type="button" variant="outline" size="sm" className="h-8"
                          onClick={async () => {
                            const pw = await useJarumy.getState().requestPrompt('Código actual del autenticador (para confirmar la desactivación):')
                            if (!pw || !pw.trim()) return
                            await disableTotpWithCode(pw.trim())
                          }} disabled={totpBusy}>
                          Desactivar
                        </Button>
                      </div>
                      {/* Autenticador Jarumy: código en vivo, igual que Google Authenticator */}
                      <TotpLive title="Autenticador Jarumy — código en vivo" variant="full" />
                    </>
                  )}
                  {totp?.pending && !totpSetup && (
                    <p className="text-[11px] text-amber-300 leading-relaxed">
                      Tiene un secreto TOTP <b>pendiente de confirmación</b>. El 2FA no se exige en el
                      login hasta confirmarlo. Vuelva a ejecutar la configuración para regenerarlo.
                    </p>
                  )}
                  {!totp?.active && !totpSetup && (
                    <Button type="button" className="w-full" onClick={() => void startTotpSetup()} disabled={totpBusy}>
                      <ToolIcon name="QrCode" size={14} className="mr-1.5" /> Configurar 2FA con app autenticadora
                    </Button>
                  )}
                  {totpSetup && (
                    <TotpSetupFlow
                      setup={totpSetup}
                      code={totpCode}
                      setCode={setTotpCode}
                      busy={totpBusy}
                      onConfirm={() => void confirmTotpSetup()}
                      onCancel={() => { setTotpSetup(null); setTotpCode('') }}
                    />
                  )}
                  <p className="text-[10px] jy-muted leading-relaxed">
                    Estándar RFC 6238 (SHA-1, 30 s, 6 dígitos) verificado contra los vectores oficiales.
                    Contraseñas con scrypt + sal aleatoria; sesiones firmadas y revocables.
                  </p>
                </div>
              </div>
            )}

            {/* ---------------- HERRAMIENTAS ---------------- */}
            {user && tab === 'herramientas' && (
              <div className="space-y-3 max-w-lg">
                <SectionTitle icon="Wrench" title="Módulos de herramientas" desc="Activa o desactiva las pestañas de la cinta de la aplicación principal" />
                <div className="rounded-xl border jy-border jy-bg2 divide-y divide-white/5">
                  {TOOL_CATEGORIES.map((c) => {
                    const hidden = hiddenCats.includes(c.id)
                    return (
                      <div key={c.id} className="flex items-center gap-3 px-4 py-2.5">
                        <span className="flex items-center justify-center w-8 h-8 rounded-lg shrink-0"
                          style={{ background: `${c.color}22`, color: c.color }}>
                          <ToolIcon name={c.icon} size={15} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-[12.5px] font-semibold jy-text">{c.label}</p>
                          <p className="text-[10px] jy-muted">{c.tools.length} herramientas</p>
                        </div>
                        <Switch
                          checked={!hidden}
                          onCheckedChange={(v) => {
                            const next = v ? hiddenCats.filter((h) => h !== c.id) : [...hiddenCats, c.id]
                            setHiddenCats(next)
                            localStorage.setItem('jarumy_hidden_cats', JSON.stringify(next))
                            toast.success(`${c.label}: ${v ? 'visible' : 'oculto'} en la cinta`)
                          }}
                        />
                      </div>
                    )
                  })}
                </div>
                <p className="text-[10.5px] jy-muted">
                  Nota: los módulos desactivados se ocultan de la cinta al recargar la aplicación principal.
                  El menú radial contextual siempre permanece activo sobre el plano.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

// ---------------- subcomponentes del admin ----------------

function SectionTitle({ icon, title, desc }: { icon: string; title: string; desc?: string }) {
  return (
    <div className="flex items-center gap-2.5 -mb-1">
      <span className="flex items-center justify-center w-8 h-8 rounded-lg jy-bg-primary/15 text-amber-400">
        <ToolIcon name={icon} size={16} />
      </span>
      <div>
        <h3 className="text-[13.5px] font-bold jy-text leading-tight">{title}</h3>
        {desc && <p className="text-[10.5px] jy-muted">{desc}</p>}
      </div>
    </div>
  )
}

function Field({ label, desc }: { label: string; desc?: string }) {
  return (
    <div>
      <p className="text-[12.5px] font-semibold jy-text">{label}</p>
      {desc && <p className="text-[10.5px] jy-muted">{desc}</p>}
    </div>
  )
}

function SwitchRow({ label, desc, checked, onChange }: { label: string; desc?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <Field label={label} desc={desc} />
      <Switch checked={checked} onCheckedChange={onChange} />
    </div>
  )
}

function SliderRow({ label, desc, value, min, max, step, fmt, onChange }: {
  label: string; desc?: string; value: number; min: number; max: number; step: number
  fmt: (v: number) => string; onChange: (v: number) => void
}) {
  return (
    <div className="px-4 py-3">
      <div className="flex items-center justify-between mb-2">
        <Field label={label} desc={desc} />
        <span className="text-[12px] font-bold text-amber-300 font-mono">{fmt(value)}</span>
      </div>
      <Slider value={[value]} min={min} max={max} step={step}
        onValueChange={(v) => onChange(v[0])} className="cursor-pointer" />
    </div>
  )
}

function InputRow({ label, value, onChange, max }: { label: string; value: string; onChange: (v: string) => void; max?: number }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <Field label={label} />
      <Input value={value} maxLength={max}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 w-44 bg-black/20 text-[12px]" />
    </div>
  )
}

// ---------------- flujo de configuración TOTP (QR + confirmación) ----------------
// Reutilizado por la casilla de la pestaña Seguridad y por Cuenta y clave:
// QR escaneable por Google Authenticator + clave manual + código en vivo
// para comprobar el match + confirmación con el código de 6 dígitos.
function TotpSetupFlow({ setup, code, setCode, busy, onConfirm, onCancel }: {
  setup: { secret: string; uri: string; qrSvg?: string }
  code: string
  setCode: (v: string) => void
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <div className="space-y-2.5">
      <p className="text-[11px] jy-muted leading-relaxed">
        1. Abra <b>Google Authenticator</b> → añadir cuenta → <b>escanear código QR</b>:
      </p>
      {setup.qrSvg ? (
        <div
          className="mx-auto w-[196px] h-[196px] rounded-xl bg-white p-2 shadow-lg [&>svg]:block [&>svg]:mx-auto [&>svg]:w-[180px] [&>svg]:h-[180px]"
          aria-label="Código QR otpauth para Google Authenticator"
          role="img"
          dangerouslySetInnerHTML={{ __html: setup.qrSvg }}
        />
      ) : (
        <div className="mx-auto w-[196px] h-[196px] rounded-xl border jy-border jy-bg2 grid place-items-center text-[10px] jy-muted">
          QR no disponible — use la clave manual
        </div>
      )}
      <p className="text-[10.5px] jy-muted leading-relaxed">
        ¿Sin cámara? Ingreso manual con la clave (A-Z y 2-7):
      </p>
      <div className="rounded-lg border jy-border bg-black/30 px-3 py-2 font-mono text-[12px] tracking-[0.18em] text-amber-300 select-all text-center">
        {setup.secret}
      </div>
      <p className="text-[9px] jy-muted break-all font-mono">{setup.uri}</p>
      {/* Comparación en vivo: este código debe IGUALAR al de Google Authenticator */}
      <TotpLive title="Compruebe el match con Google Authenticator" variant="compact" />
      <p className="text-[11px] jy-muted">2. Si ambos códigos coinciden, confirme para activar el 2FA:</p>
      <div className="flex gap-2">
        <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="123 456"
          inputMode="numeric" className="h-9 bg-black/20 font-mono" />
        <Button type="button" disabled={code.replace(/\D/g, '').length < 6 || busy} onClick={onConfirm}>
          Confirmar
        </Button>
        <Button type="button" variant="ghost" size="sm" className="h-9" onClick={onCancel}>
          Cancelar
        </Button>
      </div>
    </div>
  )
}
