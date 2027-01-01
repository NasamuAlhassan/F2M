import { useId, useRef, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from 'react';
import { useT } from '../lib/i18n';

/**
 * The handset — a feature phone rendered as an object rather than a rectangle.
 *
 * The chassis is cut from the world's own ink (D-039) so the device sits inside
 * the Trade Instrument rather than beside it, but the screen stays an honest
 * monochrome LCD: that panel is the whole point of the claim that a farmer on a
 * Nokia is a first-class counterparty. Type on it is Courier Prime — self-hosted
 * like every other face here, because a demo cannot depend on the network to
 * look like itself.
 */

export interface SoftKey {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
}

/** Keypad face, in the order a phone actually carries them. */
const KEYS: ReadonlyArray<readonly [string, string]> = [
  ['1', ''],
  ['2', 'ABC'],
  ['3', 'DEF'],
  ['4', 'GHI'],
  ['5', 'JKL'],
  ['6', 'MNO'],
  ['7', 'PQRS'],
  ['8', 'TUV'],
  ['9', 'WXYZ'],
  ['*', ''],
  ['0', '+'],
  ['#', ''],
];

/** How long a press has to hold before it counts as a hold instead of a tap. */
const HOLD_MS = 450;

/** The four-bar waveform shown while the far end is speaking. */
export function WaveBars({ className }: { className?: string }) {
  return (
    <span className={`inline-flex h-[15px] items-end gap-[2px] align-middle ${className ?? ''}`}>
      {[0, 1, 2, 3].map((i) => (
        <i
          key={i}
          className="wave-bar w-[3px] rounded-[1px] bg-[#3d4a12]"
          style={{ animationDelay: `${i * 0.12}s` }}
        />
      ))}
    </span>
  );
}

interface HandsetProps {
  /** Right-hand status text — the clock. */
  statusRight?: ReactNode;
  /** Network label, left of the status bar. */
  network?: string;
  /** Screen contents. */
  children: ReactNode;
  /** Shell shivers and the backlight surges. */
  ringing?: boolean;
  /** Dark screen when the handset is idle. */
  powered?: boolean;
  softLeft?: SoftKey;
  softRight?: SoftKey;
  /** `held` is true for a press-and-hold — a real keypad's shortcut straight
   *  to the digit, instead of tapping through that key's letters to reach it. */
  onKey?: (key: string, held: boolean) => void;
  keysDisabled?: boolean;
  /** Green send key. */
  call?: SoftKey;
  /** Red end key. */
  end?: SoftKey;
  /** D-pad centre — OK/Send for a composed line, when text entry is live. */
  ok?: SoftKey;
  /** The screen region (tabIndex -1), so a page can move focus to it when a
   *  session opens. */
  screenRef?: Ref<HTMLDivElement>;
}

export function Handset({
  statusRight,
  network = 'Demo SIM',
  children,
  ringing = false,
  powered = true,
  softLeft,
  softRight,
  onKey,
  keysDisabled = false,
  call,
  end,
  ok,
  screenRef,
}: HandsetProps) {
  const { t } = useT();
  const keypadHintId = useId();
  return (
    <div className={`w-full max-w-[330px] ${ringing ? 'handset-ring' : ''}`}>
      <div
        className="rounded-t-[42px] rounded-b-[30px] border border-black/40 px-4 pb-5 pt-4"
        style={{
          background: 'linear-gradient(168deg, #22453b 0%, #14322b 42%, #0e241f 100%)',
          boxShadow:
            '0 30px 60px -18px rgba(0,0,0,.55), inset 0 1px 0 rgba(255,255,255,.14), inset 0 -2px 6px rgba(0,0,0,.5)',
        }}
      >
        {/* Earpiece — a milled slot with a grille behind it. */}
        <div className="mx-auto mb-3 flex h-[7px] w-20 items-center justify-center overflow-hidden rounded-full bg-black/55 shadow-[inset_0_1px_2px_rgba(0,0,0,.9)]">
          <span
            className="h-full w-full opacity-60"
            style={{
              backgroundImage: 'radial-gradient(circle, rgba(255,255,255,.35) 0.5px, transparent 0.6px)',
              backgroundSize: '4px 4px',
            }}
          />
        </div>

        {/* Maker's mark: embossed, wordless — this is a handset, not a brand. */}
        <div className="mx-auto mb-3 flex items-center justify-center gap-[3px] opacity-30">
          <span className="h-[3px] w-[3px] rounded-full bg-[#efe9df]" />
          <span className="h-[3px] w-8 rounded-full bg-[#efe9df]" />
          <span className="h-[3px] w-[3px] rounded-full bg-[#efe9df]" />
        </div>

        {/* ── The LCD ── */}
        <div
          className="rounded-[6px] border-[5px] border-[#0b1a16] p-[3px]"
          style={{ boxShadow: 'inset 0 3px 12px rgba(0,0,0,.55), 0 1px 0 rgba(255,255,255,.06)' }}
        >
          <div
            className={`serial flex min-h-[200px] flex-col sm:min-h-[236px] rounded-[2px] px-3 py-2.5 text-[12.5px] leading-[1.55] ${
              ringing ? 'lcd-pulse' : ''
            }`}
            style={
              powered
                ? { background: '#8b9a3c', color: '#1a2005' }
                : { background: '#7f8c38', color: '#1a2005' } // standby: dimmer than lit, still 4.5:1
            }
          >
            <div className="mb-2 flex items-center justify-between border-b border-[#1a2005]/25 pb-1.5 text-[11px] tracking-wide">
              <span className="flex items-center gap-1">
                <SignalBars />
                {network}
              </span>
              <span>{statusRight}</span>
            </div>
            <div
              ref={screenRef}
              tabIndex={-1}
              role="region"
              aria-label={t('web.phone.screen', 'Phone screen')}
              className="flex-1 whitespace-pre-wrap break-words rounded-[2px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1a2005]"
            >
              <div aria-live="polite" aria-atomic="true">
                {children}
              </div>
            </div>
          </div>
        </div>

        {/* ── Soft keys ── */}
        <div className="mt-3 flex items-start justify-between gap-2">
          <SoftButton soft={softLeft} align="left" />
          <SoftButton soft={softRight} align="right" />
        </div>

        {/* ── Call keys flanking the D-pad ── */}
        <div className="mt-3 flex items-center justify-between gap-2">
          <CallKey soft={call} tone="send" />
          <DPad ok={ok} label={t('web.phone.okLabel', 'OK, send')} />
          <CallKey soft={end} tone="end" />
        </div>

        {/* ── Keypad ── */}
        <span id={keypadHintId} className="sr-only">
          {t(
            'web.phone.keypadHint',
            'Tap, or press Enter, to cycle letters. Hold, or press Shift+Enter, for the digit.',
          )}
        </span>
        <div className="mt-3 grid grid-cols-3 gap-x-2.5 gap-y-2">
          {KEYS.map(([digit, letters]) => (
            <KeypadButton
              key={digit}
              digit={digit}
              letters={letters}
              disabled={keysDisabled || !onKey}
              onKey={onKey}
              describedBy={keypadHintId}
            />
          ))}
        </div>

        {/* Microphone port. */}
        <div className="mx-auto mt-4 h-[5px] w-14 rounded-full bg-black/45 shadow-[inset_0_1px_2px_rgba(0,0,0,.9)]" />
      </div>
    </div>
  );
}

function SignalBars() {
  return (
    <span className="inline-flex h-[9px] items-end gap-[1.5px]" aria-hidden="true">
      {[3, 5, 7, 9].map((h) => (
        <i key={h} className="w-[2px] rounded-[0.5px] bg-[#1a2005]" style={{ height: `${h}px` }} />
      ))}
    </span>
  );
}

/* Soft keys are drawn 30px tall and call keys 36px, the size of the real
   thing, but each carries a transparent hit area to 44px (WCAG 2.5.8 and the
   44px floor on phones). The rows are spaced so those areas never overlap. */
function SoftButton({ soft, align }: { soft?: SoftKey; align: 'left' | 'right' }) {
  if (!soft) return <span className="h-[30px] w-[96px]" />;
  return (
    <button
      type="button"
      disabled={soft.disabled}
      onClick={soft.onClick}
      className={`relative h-[30px] font-bold uppercase tracking-[0.08em] min-w-[96px] max-w-[48%] border border-black/45 px-2 text-[11px] leading-tight text-[#efe9df] shadow-[0_2px_0_#0a1c17] transition-[translate,box-shadow,filter] before:absolute before:inset-x-0 before:-inset-y-[8px] not-disabled:hover:brightness-115 active:translate-y-[2px] active:shadow-none disabled:opacity-50 disabled:active:translate-y-0 disabled:active:shadow-[0_2px_0_#0a1c17] ${
        align === 'left' ? 'rounded-[4px_12px_12px_4px]' : 'rounded-[12px_4px_4px_12px]'
      }`}
      style={{ background: 'linear-gradient(180deg, #2f5449 0%, #1c3b33 100%)' }}
    >
      {soft.label}
    </button>
  );
}

function CallKey({ soft, tone }: { soft?: SoftKey; tone: 'send' | 'end' }) {
  const face =
    tone === 'send'
      ? 'linear-gradient(180deg, #2e6b45 0%, #1d4a2e 100%)'
      : 'linear-gradient(180deg, #8f3527 0%, #66231a 100%)';
  if (!soft) return <span className="h-[36px] w-[76px]" />;
  return (
    <button
      type="button"
      disabled={soft.disabled}
      onClick={soft.onClick}
      className="relative h-[36px] font-bold uppercase tracking-[0.08em] w-[76px] rounded-[10px] border border-black/45 px-1 text-[11px] leading-tight text-[#efe9df] shadow-[0_2.5px_0_#0a1c17] transition-[translate,box-shadow,filter] before:absolute before:inset-x-0 before:-inset-y-[5px] not-disabled:hover:brightness-115 active:translate-y-[2.5px] active:shadow-none disabled:opacity-50 disabled:active:translate-y-0 disabled:active:shadow-[0_2.5px_0_#0a1c17]"
      style={{ background: face }}
    >
      {soft.label}
    </button>
  );
}

/** Navigation ring. The whole ring is OK/Send while a line is being composed —
 *  the one button that submits what the keypad typed, same as the centre key
 *  on a real feature phone. Decorative (no input) the rest of the time. */
function DPad({ ok, label }: { ok?: SoftKey; label: string }) {
  const ring = 'h-[52px] w-[52px] shrink-0 rounded-full border border-black/45 shadow-[0_2.5px_0_#0a1c17]';
  const face = { background: 'linear-gradient(180deg, #2f5449 0%, #1c3b33 100%)' };
  const centre =
    'serial flex h-[26px] w-[26px] items-center justify-center rounded-full border border-black/40 bg-[#14322b] text-[11px] font-bold text-[#8fd0a8] shadow-[inset_0_1px_2px_rgba(0,0,0,.6)]';
  if (!ok) {
    return (
      <div aria-hidden="true" className={`flex items-center justify-center ${ring}`} style={face}>
        <div className={centre} />
      </div>
    );
  }
  return (
    <button
      type="button"
      disabled={ok.disabled}
      onClick={ok.onClick}
      aria-label={label}
      className={`flex items-center justify-center transition-[translate,box-shadow,filter] not-disabled:hover:brightness-115 active:translate-y-[2.5px] active:shadow-none disabled:opacity-50 disabled:active:translate-y-0 disabled:active:shadow-[0_2.5px_0_#0a1c17] ${ring}`}
      style={face}
    >
      <span aria-hidden="true" className={centre}>
        OK
      </span>
    </button>
  );
}

/** One keypad key: a quick tap cycles onto the next letter it carries (the
 *  same key pressed again advances the cycle), a press-and-hold jumps
 *  straight to the digit — the two-speed input every feature-phone keypad
 *  actually offers, letters by tapping, digits by holding. */
function KeypadButton({
  digit,
  letters,
  disabled,
  onKey,
  describedBy,
}: {
  digit: string;
  letters: string;
  disabled: boolean;
  onKey?: (key: string, held: boolean) => void;
  describedBy?: string;
}) {
  const timerRef = useRef<number | null>(null);
  const firedRef = useRef(false);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const onPointerDown = () => {
    if (disabled) return;
    firedRef.current = false;
    timerRef.current = window.setTimeout(() => {
      firedRef.current = true;
      onKey?.(digit, true);
    }, HOLD_MS);
  };

  const onPointerUp = () => {
    clearTimer();
    if (!firedRef.current) onKey?.(digit, false);
  };

  const onPointerLeave = () => {
    // A drag-off cancels the press entirely, same as any button.
    clearTimer();
    firedRef.current = true;
  };

  // Keyboard: Enter/Space arrive as a click with detail 0 and count as a tap.
  // Pointer clicks (detail >= 1) are already handled by the pointer events.
  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (disabled || e.detail !== 0 || e.shiftKey || e.altKey) return;
    onKey?.(digit, false);
  };

  // Shift/Alt + Enter or Space is the keyboard's press-and-hold: the digit itself.
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || !(e.shiftKey || e.altKey)) return;
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    if (e.repeat) return;
    onKey?.(digit, true);
  };

  return (
    <button
      type="button"
      disabled={disabled}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerLeave}
      onClick={onClick}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      className="group flex h-[46px] flex-col items-center justify-center rounded-[9px] border border-black/45 leading-none text-[#efe9df] shadow-[0_2.5px_0_#0a1c17] transition-[translate,box-shadow,filter] not-disabled:hover:brightness-115 active:translate-y-[2.5px] active:shadow-none disabled:opacity-60 disabled:active:translate-y-0 disabled:active:shadow-[0_2.5px_0_#0a1c17]"
      style={{ background: 'linear-gradient(180deg, #2f5449 0%, #1c3b33 100%)', touchAction: 'manipulation' }}
      aria-label={letters ? `${digit} ${letters}` : digit}
      aria-describedby={describedBy}
    >
      <span
        className={`text-[15px] font-semibold ${
          digit === '*' ? 'text-[#d97a1f]' : digit === '#' ? 'text-[#8fd0a8]' : ''
        }`}
      >
        {digit}
      </span>
      {letters && (
        <span aria-hidden="true" className="mt-[3px] text-[11px] tracking-[0.1em] text-[#bcbdb1]">
          {letters}
        </span>
      )}
    </button>
  );
}
