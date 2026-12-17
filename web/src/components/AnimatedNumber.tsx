import { memo } from 'react'

const DIGITS = '0123456789'

/** 机械滚轮式数字：每一位单独滚动到新值；非数字字符（小数点、负号、千分位）直接显示 */
export const AnimatedNumber = memo(function AnimatedNumber({ value, digits = 0, className = '' }: { value: number | null | undefined; digits?: number; className?: string }) {
  if (value == null || !Number.isFinite(value)) return <span className={`num ${className}`}>—</span>
  const text = value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  const chars = text.split('')
  return (
    <span className={`num inline-flex overflow-hidden leading-none ${className}`} role="img" aria-label={text}>
      {chars.map((ch, i) => {
        const key = `${chars.length - i}`   // 从右往左对齐，位数变化时个位不乱跳
        if (!DIGITS.includes(ch)) return <span key={key + ch} aria-hidden>{ch}</span>
        return (
          <span key={key} aria-hidden className="relative inline-block h-[1em] w-[0.62em] overflow-hidden">
            <span
              className="absolute left-0 top-0 flex flex-col transition-transform duration-700 ease-out-quint"
              style={{ transform: `translateY(-${Number(ch)}em)` }}
            >
              {DIGITS.split('').map((d) => (
                <span key={d} className="h-[1em] leading-none">{d}</span>
              ))}
            </span>
          </span>
        )
      })}
    </span>
  )
})

export function Delta({ cur, prev, digits = 0, invert = false }: { cur?: number | null; prev?: number | null; digits?: number; invert?: boolean }) {
  if (cur == null || prev == null || !Number.isFinite(cur) || !Number.isFinite(prev)) return null
  const d = cur - prev
  const eps = Math.pow(10, -digits) / 2
  if (Math.abs(d) < eps) return <span className="num shrink-0 text-[10px] text-mute" title="与上一次上报相比没有变化">=</span>
  const up = d > 0
  // invert：土壤原始值越大越干，所以"升"对植物是坏方向，用琥珀色提示
  const tone = invert ? (up ? 'text-amber' : 'text-water') : 'text-dim'
  return (
    <span className={`num shrink-0 text-[10px] ${tone}`} title="与上一次上报相比">
      {up ? '▲' : '▼'} {Math.abs(d).toLocaleString('en-US', { maximumFractionDigits: digits })}
    </span>
  )
}
