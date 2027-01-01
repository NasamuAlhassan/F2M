import { useEffect, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AppIcon, Glyph } from '../components/engrave';
import { LangSwitch } from '../components/LangSwitch';
import { useMoneyLine } from '../components/publicConfig';
import { QrTile } from '../components/QrImage';
import { SkipLink } from '../components/SkipLink';
import { ThemeToggle } from '../components/ThemeSwitch';
import { btnLargeCls, textLinkCls } from '../components/ui';
import { DRIVER_PHONE_URL, FARMER_PHONE_URL, shortAddress } from '../lib/booth';
import { useT } from '../lib/i18n';
import { useScrolled } from '../lib/useScrolled';

/**
 * The booth poster, open to anyone (/demo): one big QR code to the farmer's
 * Demo phone, a sale in three pictures, and a small code for the driver's
 * phone. On screen it is a page to hand a visitor; printed, it is one clean
 * A4 sheet (the print rules below), light whatever the screen's theme.
 *
 * Every picture is an illustration of the Demo phone, and the page says it is
 * a demo: no real money moves and the voices are machine-made.
 */

/** One A4 sheet: the page's chrome and buttons go, the code grows, the three steps sit in a row. */
const PRINT_CSS = `
@media print {
  @page { size: A4 portrait; margin: 10mm; }
  html { scrollbar-gutter: auto !important; }
  html, body { background: #fff !important; }
  .poster-qr { width: 74mm !important; height: 74mm !important; padding: 4mm !important; }
  .poster-qr-small { width: 30mm !important; height: 30mm !important; padding: 2mm !important; }
  .poster-step, .poster-driver { break-inside: avoid; }
}
`;

/** The poster's one headline, with its gold word (<em>…</em>). */
function withEm(text: string): ReactNode {
  const m = /^(.*?)<em>(.*?)<\/em>(.*)$/s.exec(text);
  if (!m) return text;
  return (
    <>
      {m[1]}
      <em>{m[2]}</em>
      {m[3]}
    </>
  );
}

/** A basic phone's screen, as in the Demo phone: its greens are the screen's, not the app's. */
function LcdPicture() {
  const { t } = useT();
  return (
    <div className="w-[150px] rounded-[22px] bg-[#1c1c1e] p-2 shadow-[var(--shadow-card)] print:shadow-none">
      <div className="rounded-[14px] bg-[#c9d6a4] px-3 py-2.5 font-mono text-[12px] leading-[1.55] text-[#1a2005]">
        <div className="font-bold">{t('web.demo.lcdSell', 'Sell')}</div>
        <div>{t('web.demo.lcdCrop', 'Maize, 10 bags')}</div>
        <div>{t('web.demo.lcdConfirm', '1. Confirm')}</div>
      </div>
    </div>
  );
}

/** A text message arriving, with the buyer's basket. */
function OfferPicture() {
  const { t } = useT();
  return (
    <div className="flex items-end gap-2">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--tint-wash)] text-[var(--tint-strong)]">
        <Glyph name="buyer" className="h-6 w-6" />
      </span>
      <div className="max-w-[150px] rounded-[18px_18px_18px_6px] border border-[var(--separator)] bg-[var(--bg-cell)] px-3.5 py-2.5 text-subhead text-[var(--label)]">
        <Glyph name="sms" className="mb-1 h-4 w-4 text-[var(--tint)]" />
        {t('web.demo.smsOffer', 'New offer for your maize')}
      </div>
    </div>
  );
}

/** The driver on the road, then the money released. */
function PaidPicture() {
  const { t } = useT();
  return (
    <div className="flex items-center gap-2">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--fill)] text-[var(--label)]">
        <Glyph name="driver" className="h-6 w-6" />
      </span>
      <span className="h-px w-8 border-t-2 border-dashed border-[var(--border-control)] print:w-3" />
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--fill)] text-[var(--label)]">
        <Glyph name="lock" className="h-6 w-6" />
      </span>
      <span className="h-px w-8 border-t-2 border-dashed border-[var(--border-control)] print:w-3" />
      <span className="flex flex-col items-center gap-1">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--tint-fill)] text-[var(--on-tint)]">
          <Glyph name="check" strokeWidth={2.25} className="h-6 w-6" />
        </span>
        <span className="text-caption1 font-semibold text-[var(--tint)]">{t('web.demo.paid', 'Paid')}</span>
      </span>
    </div>
  );
}

export function DemoPage() {
  const { t } = useT();
  const scrolled = useScrolled();
  const moneyLine = useMoneyLine();
  useEffect(() => {
    document.title = `${t('web.demo.tab', 'Try the Demo phone')} · Farm to Market`;
  }, [t]);

  const steps = [
    { picture: <LcdPicture />, head: t('web.demo.step1', 'List a harvest by phone'), line: t('web.demo.step1Line', 'Any basic phone, by menu or by voice.') },
    { picture: <OfferPicture />, head: t('web.demo.step2', 'A buyer makes an offer'), line: t('web.demo.step2Line', 'A text and a call, in your language.') },
    { picture: <PaidPicture />, head: t('web.demo.step3', 'A driver collects, money is released'), line: t('web.demo.step3Line', 'Held until delivery, then paid to mobile money.') },
  ];

  return (
    <div className="min-h-dvh bg-[var(--bg)] text-[var(--label)] print:bg-white">
      <style>{PRINT_CSS}</style>
      <SkipLink />
      <header className={`bar-material bar-clear sticky top-0 z-20 pt-[env(safe-area-inset-top)] print:hidden ${scrolled ? 'is-scrolled' : ''}`}>
        <div className="mx-auto flex h-[var(--navbar-h)] max-w-[1100px] items-center gap-3 px-gutter lg:h-[var(--toolbar-h)]">
          <Link to="/" className="flex min-h-11 shrink-0 items-center gap-2 rounded-full pr-1 transition-opacity active:opacity-50" aria-label={t('web.landing.home', 'Farm to Market, home')}>
            <AppIcon size={36} />
            <span className="whitespace-nowrap text-[15px] font-extrabold uppercase leading-none tracking-[0.04em] text-[var(--tint-strong)] max-[359px]:sr-only min-[400px]:text-lg">
              Farm to Market
            </span>
          </Link>
          <div className="ml-auto flex items-center gap-1">
            <LangSwitch compact />
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main id="main" tabIndex={-1} className="mx-auto max-w-[1100px] px-gutter pb-12 pt-6 outline-none sm:pt-10 print:max-w-none print:px-[1mm] print:py-0">
        {/* On paper the bar is gone, so the name goes on the sheet. */}
        <div className="mb-6 hidden items-center gap-3 print:mb-2 print:flex">
          <AppIcon size={44} />
          <span className="text-xl font-extrabold uppercase tracking-[0.04em] text-[var(--tint-strong)]">Farm to Market</span>
        </div>

        <section aria-labelledby="demo-title" className="grid items-center gap-8 lg:grid-cols-[1.1fr_1fr] lg:gap-14 print:grid-cols-1 print:gap-5 print:text-center">
          <div>
            <p className="inline-flex items-center gap-2 rounded-full bg-[var(--tint-wash)] px-3 py-1 text-footnote font-semibold text-[var(--tint-strong)]">
              <Glyph name="phone" strokeWidth={2} className="h-4 w-4" />
              {t('web.demo.eyebrow', 'Demo phone · no app, no account')}
            </p>
            <h1 id="demo-title" className="headline mt-4 text-[40px] leading-[1.08] min-[735px]:text-[52px] print:mt-2 print:text-[32pt]">
              {withEm(t('web.demo.title', 'Sell a harvest from <em>any phone</em>.'))}
            </h1>
            <p className="mt-4 max-w-md text-pretty text-[19px] leading-[1.38] text-[var(--label-secondary)] print:mx-auto print:max-w-none print:text-[14pt]">
              {t('web.demo.scan', 'Scan with your phone’s camera to try it.')}
            </p>
            <div className="mt-6 max-w-sm print:hidden">
              <Link to="/phone?as=farmer" className={btnLargeCls}>
                <Glyph name="phone" strokeWidth={2} className="h-5 w-5" />
                {t('web.landing.tryNow', 'Try it now')}
              </Link>
            </div>
          </div>

          <figure className="flex flex-col items-center gap-3">
            <QrTile url={FARMER_PHONE_URL} size={272} className="poster-qr" alt={t('web.demo.qrFarmerAlt', 'QR code for the farmer’s Demo phone')} />
            <figcaption className="text-center">
              <span className="serial block text-callout text-[var(--label)] print:text-[13pt]">{shortAddress(FARMER_PHONE_URL)}</span>
              <span className="mt-0.5 block text-footnote text-[var(--label-secondary)]">{t('web.demo.farmerCaption', 'The farmer’s phone')}</span>
            </figcaption>
          </figure>
        </section>

        <section aria-labelledby="demo-steps" className="mt-12 sm:mt-16 print:mt-5">
          <h2 id="demo-steps" className="headline text-[30px] leading-[1.1] min-[735px]:text-[36px] print:text-center print:text-[20pt]">
            {t('web.demo.stepsTitle', 'One sale, three steps')}
          </h2>
          <ol className="mt-6 grid gap-4 sm:grid-cols-3 print:mt-4 print:grid-cols-3 print:gap-3">
            {steps.map((s, i) => (
              <li key={i} className="poster-step certificate flex flex-col p-5 print:p-3">
                <div aria-hidden="true" className="flex h-[120px] items-center justify-center print:h-[88px]">
                  {s.picture}
                </div>
                <div className="mt-4 flex items-baseline gap-3 print:mt-2">
                  <span aria-hidden="true" className="headline text-[34px] leading-none text-[var(--accent-large)]">
                    {i + 1}
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-headline text-[var(--label)]">
                      <span className="sr-only">{i + 1}. </span>
                      {s.head}
                    </h3>
                    <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">{s.line}</p>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="demo-driver" className="poster-driver certificate mt-6 flex flex-wrap items-center gap-5 p-5 sm:flex-nowrap print:mt-4 print:flex-nowrap print:p-3">
          <QrTile url={DRIVER_PHONE_URL} size={112} className="poster-qr-small" alt={t('web.demo.qrDriverAlt', 'QR code for the driver’s Demo phone')} />
          <div className="min-w-0 flex-1">
            <h2 id="demo-driver" className="flex items-center gap-2 text-title3 text-[var(--label)]">
              <Glyph name="driver" strokeWidth={2} className="h-5 w-5 text-[var(--tint-strong)]" />
              {t('web.demo.driverTitle', 'Drive loads on your route?')}
            </h2>
            <p className="mt-1 text-subhead text-[var(--label-secondary)]">{t('web.demo.driverLine', 'Scan for the driver’s phone.')}</p>
            <p className="serial mt-1 text-footnote text-[var(--label-secondary)]">{shortAddress(DRIVER_PHONE_URL)}</p>
            <Link to="/phone?as=driver" className={`${textLinkCls} mt-1 inline-flex min-h-11 items-center gap-1 text-body text-[var(--tint)] print:hidden`}>
              {t('web.demo.driverTry', 'Try the driver phone')}
              <Glyph name="chevronRight" strokeWidth={2} className="h-4 w-4" />
            </Link>
          </div>
        </section>

        <div className="mt-8 flex flex-col items-center gap-1 text-center print:mt-3">
          <p className="text-subhead font-semibold text-[var(--label)]">Twi · Ewe · Dagbani · Hausa · Kusaal · English</p>
          <p className="text-footnote text-[var(--label-secondary)]">
            {t('web.demo.honest', 'A demo: the voices are machine-made and still improving.')}
            {moneyLine && <> {moneyLine}</>}
          </p>
        </div>
      </main>
    </div>
  );
}
