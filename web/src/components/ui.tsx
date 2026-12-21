import type { ReactNode } from 'react'

export function PanelHeader({ en, zh, right, className = '' }: { en: string; zh: string; right?: ReactNode; className?: string }) {
  return (
    <div className={`flex items-center justify-between gap-3 px-3.5 pt-3 pb-2 ${className}`}>
      <div className="flex items-baseline gap-2 min-w-0">
        <span className="label">{en}</span>
        <span className="text-[13px] font-medium text-fg truncate">{zh}</span>
      </div>
      {right}
    </div>
  )
}

export function Dot({ tone, pulse = false }: { tone: 'ok' | 'warn' | 'bad' | 'off' | 'human'; pulse?: boolean }) {
  const c = { ok: 'bg-sprout', warn: 'bg-amber', bad: 'bg-alert', off: 'bg-mute', human: 'bg-human' }[tone]
  return (
    <span className="relative inline-flex h-2 w-2">
      {pulse && <span className={`absolute inset-0 rounded-full ${c} opacity-60 motion-safe:animate-ping`} />}
      <span className={`relative inline-flex h-2 w-2 rounded-full ${c}`} />
    </span>
  )
}

export function StateBox({ kind, title, hint }: { kind: 'loading' | 'empty' | 'error' | 'offline'; title: string; hint?: string }) {
  const tone = kind === 'error' || kind === 'offline' ? 'text-alert' : 'text-dim'
  return (
    <div className="flex h-full min-h-24 flex-col items-center justify-center gap-1.5 px-4 py-6 text-center">
      {kind === 'loading' ? (
        <div className="flex gap-1">
          {[0, 1, 2].map((i) => (
            <span key={i} className="h-1.5 w-1.5 rounded-full bg-leaf motion-safe:animate-pulse" style={{ animationDelay: `${i * 150}ms` }} />
          ))}
        </div>
      ) : (
        <span className={`label ${tone}`}>{kind === 'empty' ? 'NO DATA' : kind === 'offline' ? 'OFFLINE' : 'ERROR'}</span>
      )}
      <div className={`text-[13px] ${kind === 'loading' ? 'text-dim' : tone}`}>{title}</div>
      {hint && <div className="max-w-64 text-[11px] text-mute">{hint}</div>}
    </div>
  )
}

export const SOURCE_STYLE: Record<string, { label: string; cls: string; color: string }> = {
  server: { label: 'SRV', cls: 'text-[#8ab4f8]', color: '#8ab4f8' },
  bot: { label: 'BOT', cls: 'text-sprout', color: '#76df84' },
  esp: { label: 'ESP', cls: 'text-water', color: '#58bfe6' },
  human: { label: 'HUM', cls: 'text-human', color: '#f2a93b' },
}
export const LEVEL_STYLE: Record<string, string> = {
  debug: 'text-mute', info: 'text-dim', warn: 'text-amber', error: 'text-alert',
}
