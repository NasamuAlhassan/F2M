import { useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, type LocaleInfo, type Role } from '../api';
import { AiMark, RulesMark } from '../components/AiMark';
import { AppIcon, Glyph } from '../components/engrave';
import { GuestButtons } from '../components/GuestButtons';
import { ThemeToggle } from '../components/ThemeSwitch';
import { LangSwitch } from '../components/LangSwitch';
import { ListRow } from '../components/list';
import { useDemoPhone, usePublicConfig } from '../components/publicConfig';
import { SkipLink } from '../components/SkipLink';
import { btnLargeCls, btnTintedCls, pillSolidCls, textLinkCls } from '../components/ui';
import { useT } from '../lib/i18n';
import { HOME_FOR, useAccount, useCachedRole } from '../lib/session';
import { hasStoredSession } from '../lib/supabase';
import { useScrolled } from '../lib/useScrolled';

type T = ReturnType<typeof useT>['t'];

/**
 * The public front door, in the Harvest Journal (D-048, D-061). It explains
 * F2M through one ordinary sale, told step by step with real places, instead
 * of slogans.
 *
 * Every claim is one the prototype can back today: USSD and voice listing,
 * bids, SMS and voice-call offers, held payment, driver pickup, grading at
 * pickup, mobile money payout, simulated payments. The named farmer in the
 * walkthrough is an example and is labelled as one. No figures, no
 * testimonials, no partner logos.
 *
 * Sections alternate cream and a deeper cream, one idea each, in a 980px
 * column; the "why" section is deep green. Each section rises in once as it
 * scrolls into view, never under reduced motion or on a lite device. The
 * --landing-* colours (index.css) have a dark pair each. The USSD card is a
 * device illustration and keeps its own fixed colours in both modes.
 */

/** Signing up for one role: every signup link says which. */
const signupFor = (role: 'farmer' | 'buyer' | 'driver') => `/login?mode=signup&role=${role}`;

/** The demo phone is linked only when this site has it switched on. */
function usePhoneOn(): boolean {
  return usePublicConfig()?.simulator === true;
}

/** Splits a translated sentence at its one <em>…</em> marker, so the hero
 *  title stays a single phrase for translators. */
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

/** The page's sections. `bar: false` stays off the desk bar (the menu and footer still list it): five links there overflow 1280px in Dagbani. */
const sections = (t: T): Array<{ id: string; label: string; bar?: false }> => [
  { id: 'how', label: t('web.landing.navHow', 'How a sale works') },
  { id: 'ai', label: t('web.landing.navAi', 'What the AI does'), bar: false },
  { id: 'who', label: t('web.landing.navWho', 'Who it is for') },
  { id: 'languages', label: t('web.landing.navLanguages', 'Languages') },
];

/* Newsreader headlines (.headline): the hero's one gold italic word comes from <em>. */
const heroCls =
  'headline text-[42px] leading-[1.08] text-[var(--label)] min-[735px]:text-[52px] min-[735px]:[&_em]:whitespace-nowrap min-[1069px]:text-[54px] min-[1069px]:leading-[1.06]';
const sectionTitleCls = 'headline text-[34px] leading-[1.1] min-[735px]:text-[42px] min-[1069px]:text-[48px]';
const introCls = 'text-pretty text-[19px] leading-[1.381] min-[735px]:text-[21px]';
const bodyCls = 'text-pretty text-[17px] leading-[1.47]';
/** One idea per section, 48–64px apart on phones and 80–112px on desk, in a 980px column. */
const sectionPad = 'mx-auto max-w-[980px] px-gutter py-12 sm:py-16 lg:py-28';
/** The hero's second button: tinted, as tall and wide as the filled one above it. */
const secondLargeCls = `${btnTintedCls} inline-flex min-h-[50px] w-full items-center justify-center gap-2 px-6 text-center`;

/**
 * Who is looking, as early as it can be known: the role already in the cache
 * first, so a returning person never sees "Sign in" flash before "Open your
 * desk". While a saved login is still being checked, neither call to action
 * shows (pending), rather than the wrong one.
 */
function useVisitor(): { role: Role | null; pending: boolean } {
  const { account, loading } = useAccount();
  const cached = useCachedRole();
  const role = account?.role ?? cached;
  return { role, pending: !role && loading && hasStoredSession() };
}

/**
 * A section that rises in once (24px over 600ms) the first time it scrolls
 * into view. Off under reduced motion, on a lite device and without
 * IntersectionObserver; a section already on screen at load never hides.
 */
function Reveal({ children, className = '', as: Tag = 'section', ...rest }: { children: ReactNode; className?: string; as?: 'section' | 'div' } & React.HTMLAttributes<HTMLElement>) {
  const ref = useRef<HTMLElement | null>(null);
  const [state, setState] = useState<'static' | 'hidden' | 'shown'>('static');
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const html = document.documentElement;
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || html.classList.contains('lite')) return;
    // Already in view (or above it, after a reload mid-page): leave it be.
    if (el.getBoundingClientRect().top < window.innerHeight) return;
    setState('hidden');
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setState('shown');
          io.disconnect();
        }
      },
      { rootMargin: '0px 0px -10% 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const motion =
    state === 'static'
      ? ''
      : `transition-[opacity,translate] duration-[600ms] ease-[var(--ease-out)] ${state === 'hidden' ? 'translate-y-6 opacity-0' : 'translate-y-0 opacity-100'}`;
  return (
    <Tag ref={ref as never} className={`${className} ${motion}`} {...rest}>
      {children}
    </Tag>
  );
}

function Header() {
  const { t } = useT();
  const scrolled = useScrolled();
  const { role, pending } = useVisitor();
  const phoneOn = usePhoneOn();
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLElement | null>(null);

  // The open menu: focus its first link; Escape or a click outside closes it,
  // and Escape hands focus back to the toggle.
  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('a, button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setOpen(false);
      toggleRef.current?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || toggleRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  // Section links on the bar: --label-secondary-strong (5.98 under worst-case glass), --label on hover.
  const navLinkCls =
    'inline-flex min-h-11 items-center whitespace-nowrap rounded-full px-3 text-subhead text-[var(--label-secondary-strong)] transition-colors hover:text-[var(--label)] active:opacity-50';
  const menuRowCls =
    'relative flex min-h-[var(--row-min)] items-center px-1 text-body text-[var(--label)] transition-colors duration-[var(--dur-highlight)] after:absolute after:inset-x-1 after:bottom-0 after:h-px after:bg-[var(--separator)] last:after:hidden hover:bg-[var(--fill)] active:bg-[var(--highlight)] active:duration-0';
  return (
    <header
      // A menu open over the page needs a solid bar under it, scrolled or not.
      className={`bar-material bar-clear sticky top-0 z-30 pt-[env(safe-area-inset-top)] ${scrolled || open ? 'is-scrolled' : ''}`}
    >
      <div className="mx-auto flex h-[var(--navbar-h)] max-w-[1100px] items-center gap-3 px-gutter lg:h-[var(--toolbar-h)]">
        <Link
          to="/"
          className="flex min-h-11 shrink-0 items-center gap-2 rounded-full pr-1 transition-opacity active:opacity-50"
          aria-label={t('web.landing.home', 'Farm to Market, home')}
        >
          <AppIcon size={40} />
          <span className="whitespace-nowrap text-[15px] font-extrabold uppercase leading-none tracking-[0.04em] text-[var(--tint-strong)] max-[359px]:sr-only min-[400px]:text-lg">
            Farm to Market
          </span>
        </Link>

        <nav aria-label={t('web.landing.sections', 'Sections')} className="mx-auto hidden items-center xl:flex">
          {/* Four links from xl up; below that they live in the menu, so the
              bar never wraps (Twi and Ewe labels run longer). The demo phone
              is in the hero, the menu and the footer. */}
          {sections(t).filter((s) => s.bar !== false).map((s) => (
            <a key={s.id} href={`#${s.id}`} className={navLinkCls}>
              {s.label}
            </a>
          ))}
          <Link to="/prices" className={navLinkCls}>
            {t('web.landing.prices', 'Market prices')}
          </Link>
        </nav>

        <div className="ml-auto flex items-center gap-1 xl:ml-0">
          <ThemeToggle />
          {/* One small filled pill. Below sm it lives in the menu, so the bar never scrolls sideways. */}
          {role ? (
            <Link to={HOME_FOR[role]} className={`${pillSolidCls} whitespace-nowrap px-4 max-sm:hidden`}>
              {t('web.landing.openDesk', 'Open your desk')}
            </Link>
          ) : pending ? null : (
            <Link to="/login" className={`${pillSolidCls} whitespace-nowrap px-4 max-sm:hidden`}>
              {t('web.landing.signIn', 'Sign in')}
            </Link>
          )}
          {/* The icon and the word: a bare burger is not read as a menu by everyone.
              The word is the button's name; aria-expanded says open or shut. */}
          <button
            ref={toggleRef}
            type="button"
            className="-mr-2 inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-subhead font-semibold text-[var(--label)] transition-[background-color] hover:bg-[var(--fill)] active:bg-[var(--highlight)] xl:hidden"
            aria-expanded={open}
            aria-controls="landing-menu"
            onClick={() => setOpen((v) => !v)}
          >
            <span aria-hidden className="flex w-[18px] flex-col gap-[5px]">
              <span className={`h-[1.75px] rounded bg-current transition-[translate,rotate] duration-[var(--dur-base)] ${open ? 'translate-y-[3.4px] rotate-45' : ''}`} />
              <span className={`h-[1.75px] rounded bg-current transition-[translate,rotate] duration-[var(--dur-base)] ${open ? '-translate-y-[3.4px] -rotate-45' : ''}`} />
            </span>
            {t('web.landing.menu', 'Menu')}
          </button>
        </div>
      </div>
      {open && (
        <nav
          ref={menuRef}
          id="landing-menu"
          aria-label={t('web.landing.sections', 'Sections')}
          className="mx-auto max-w-[980px] px-gutter pb-5 pt-1 xl:hidden"
        >
          {sections(t).map((s) => (
            <a key={s.id} href={`#${s.id}`} onClick={() => setOpen(false)} className={menuRowCls}>
              {s.label}
            </a>
          ))}
          <Link to="/prices" className={menuRowCls}>
            {t('web.landing.prices', 'Market prices')}
          </Link>
          {phoneOn && (
            <Link to="/phone" className={menuRowCls}>
              {t('web.landing.demoPhoneLink', 'Demo phone')}
            </Link>
          )}
          {role && (
            <div className="pt-4 sm:hidden">
              <Link to={HOME_FOR[role]} className={btnLargeCls}>
                {t('web.landing.openDesk', 'Open your desk')}
              </Link>
            </div>
          )}
          {!role && !pending && (
            <div className="pt-4 sm:hidden">
              <Link to="/login" className={btnLargeCls}>
                {t('web.landing.signIn', 'Sign in')}
              </Link>
            </div>
          )}
        </nav>
      )}
    </header>
  );
}

/** A basic-phone screen showing the real USSD home menu (catalog keys ussd.home.*).
 *  An illustration of a handset LCD: its greens are the screen's, not the app's.
 *  No dial code on it: none has been applied for yet (docs/OVERVIEW.md §11),
 *  so the screen is labelled a demo instead. */
function UssdCard() {
  const { t } = useT();
  return (
    <figure className="w-[230px] rounded-[30px] bg-[#1c1c1e] p-3 shadow-[var(--shadow-raised)]">
      <div className="rounded-[18px] bg-[#c9d6a4] px-4 py-3.5 font-mono text-[13px] leading-[1.6] text-[#1a2005]">
        <div className="mb-1.5 flex justify-between text-[11px]">
          <span>{t('web.landing.ussdDemo', 'Demo')}</span>
          <span aria-hidden>▮▮▮</span>
        </div>
        <div className="font-bold">{t('web.landing.ussdHello', 'Hello {name}', { name: 'Ama' })}</div>
        <div>{t('web.landing.ussd1b', '1. Sell')}</div>
        <div>{t('web.landing.ussd2', '2. My offers')}</div>
        <div>{t('web.landing.ussd3', '3. My lots')}</div>
        <div>{t('web.landing.ussd4', '4. Payments')}</div>
        <div>{t('web.landing.ussd5b', '5. Prices')}</div>
        <div>{t('web.landing.ussd7', '7. Language')}</div>
      </div>
      <figcaption className="px-2 pb-0.5 pt-2 text-[12px] leading-snug text-[#c7c7cc]">
        {t('web.landing.ussdShortenedReg', "A registered farmer's menu, shortened")}
      </figcaption>
    </figure>
  );
}

function Hero() {
  const { t } = useT();
  // "Try it now" leads, unless this site has the demo phone off (or its
  // config never answered): then the button would only reach a dead page.
  // While the config loads it shows, so the live site's buttons never jump.
  const tryFirst = useDemoPhone() !== 'off';
  // Below lg the photo sits under the fold, after the words: let it wait.
  const [lazyPhoto] = useState(() => {
    try {
      return !window.matchMedia('(min-width: 1024px)').matches;
    } catch {
      return false;
    }
  });
  return (
    <section className="bg-[var(--bg)]">
      <div className="mx-auto grid max-w-[980px] items-center gap-12 px-gutter pb-20 pt-10 sm:pt-14 lg:grid-cols-[1.05fr_1fr] lg:gap-14 lg:pb-28 lg:pt-20">
        <div>
          <h1 className={heroCls}>{withEm(t('web.landing.heroTitleFull', 'Sell your harvest from <em>any phone</em>, in your own language.'))}</h1>
          <p className={`mt-5 max-w-lg text-[var(--label-secondary)] ${introCls}`}>
            {t(
              'web.landing.heroBodyAny',
              'List your harvest from any basic phone. Buyers across Ghana make you an offer. When you accept, a driver on your road collects it.',
            )}
          </p>
          {/* One filled button: the demo phone, public and with no account.
              Joining is the tinted second. */}
          <div className="mt-8 flex max-w-sm flex-col gap-2">
            {tryFirst && (
              <Link to="/phone?as=farmer" className={btnLargeCls}>
                <Glyph name="phone" strokeWidth={2} className="h-5 w-5" />
                {t('web.landing.tryNow', 'Try it now')}
              </Link>
            )}
            <Link to={signupFor('farmer')} className={tryFirst ? secondLargeCls : btnLargeCls}>
              {t('web.landing.join', 'Join the pilot')}
            </Link>
          </div>
          {/* Demo mode only: look around as a made-up buyer, farmer or driver, no account needed. */}
          <GuestButtons className="mt-6 max-w-sm" />
          <p className={`mt-4 max-w-lg text-[var(--label-secondary)] ${bodyCls}`}>
            {/* Honest about the code: none has been applied for (docs/OVERVIEW.md §11). */}
            {tryFirst
              ? t('web.landing.anyPhoneDemo', 'Works on any basic phone, with no internet. No dial code yet, so try it now in the demo phone.')
              : t('web.landing.anyPhone', 'Works on any basic phone, with no internet. No dial code yet.')}
          </p>
          <p className={`mt-8 max-w-md border-t border-[var(--separator)] pt-4 text-[var(--label-secondary)] ${bodyCls}`}>
            {t('web.landing.heroBuyersAsk', 'Buying for a shop, a school kitchen or a processor?')}{' '}
            <Link to={signupFor('buyer')} className={`${textLinkCls} text-[var(--tint)]`}>
              {t('web.landing.heroBuyersJoin', 'Join as a buyer to see what farmers have listed.')}
            </Link>
          </p>
        </div>

        <div className="relative mx-auto w-full max-w-[520px] lg:pb-10">
          {/* One real produce photo: no filter, never dimmed. */}
          <div className="aspect-[16/9] overflow-hidden rounded-group bg-[var(--fill-strong)] lg:aspect-[4/5]">
            {/* Low data first: a phone takes the 13-53 KB WebP that fits it, not the 251 KB original.
                On desktop the box is portrait and the photo landscape, so object-cover draws it
                about twice the box's width: `sizes` says 920px there. */}
            <picture>
              <source
                type="image/webp"
                srcSet="/images/marketing/market-hero-480.webp 480w, /images/marketing/market-hero-800.webp 800w, /images/marketing/market-hero-1200.webp 1200w"
                sizes="(min-width: 1024px) 920px, (min-width: 560px) 520px, calc(100vw - 32px)"
              />
              <img
                src="/images/marketing/market-hero.jpg"
                alt={t('web.landing.heroAlt', 'Tomatoes, carrots, peppers and potatoes piled together')}
                className="h-full w-full object-cover"
                width={1600}
                height={1000}
                decoding="async"
                loading={lazyPhoto ? 'lazy' : 'eager'}
              />
            </picture>
          </div>
          {/* Below lg the card sits under the photo, over its bottom edge only,
              so the produce still reads; from lg it overlaps the portrait's corner. */}
          <div className="relative -mt-8 flex justify-center lg:absolute lg:-bottom-2 lg:-left-6 lg:mt-0 lg:block">
            <UssdCard />
          </div>
        </div>
      </div>
    </section>
  );
}

/** One sale in five pictures, each with a few words (docs/plans/overnight-web.md: pictures and numbers before sentences). */
function HowASaleWorks() {
  const { t } = useT();
  const steps = [
    { glyph: 'phone', head: t('web.landing.how1List', 'List your harvest'), line: t('web.landing.how1LineAny', 'From any phone, by menu or by voice.') },
    { glyph: 'basket', head: t('web.landing.how2', 'It is on the market'), line: t('web.landing.how2Line', 'Buyers across Ghana see it.') },
    { glyph: 'sms', head: t('web.landing.how3', 'A buyer makes an offer'), line: t('web.landing.how3Line', 'You get an SMS and a call in your language.') },
    { glyph: 'lock', head: t('web.landing.how4', 'The money is held'), line: t('web.landing.how4Line', 'A driver on your road collects the bags.') },
    { glyph: 'check', head: t('web.landing.how5', 'You are paid'), line: t('web.landing.how5Line', 'To your mobile money number.') },
  ];
  return (
    <Reveal id="how" className="scroll-mt-14 bg-[var(--landing-alt)]">
      <div className={`${sectionPad} grid gap-8 lg:grid-cols-[0.85fr_1.15fr] lg:gap-14`}>
        <h2 className={`${sectionTitleCls} text-[var(--label)]`}>{t('web.landing.howTitle', 'How a sale works')}</h2>
        <ol className="flex flex-col">
          {steps.map((step, i) => (
            <li key={step.glyph} className="flex gap-4">
              {/* The picture, with a line down to the next one. */}
              <span aria-hidden="true" className="flex flex-col items-center">
                <span className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--tint-wash)] text-[var(--tint-strong)]">
                  <Glyph name={step.glyph} className="h-6 w-6" />
                  <span className="serial absolute -left-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--tint)] text-caption2 font-semibold text-[var(--on-tint)]">{i + 1}</span>
                </span>
                {i < steps.length - 1 && <span className="my-1 w-px flex-1 bg-[var(--separator)]" />}
              </span>
              <div className={i < steps.length - 1 ? 'pb-6' : ''}>
                <p className="text-headline text-[var(--label)]">{step.head}</p>
                <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">{step.line}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </Reveal>
  );
}

/* ── What the AI does: four pictures, each of something the code does today ──
   Speech: providers/tts and providers/asr (the owner's language Space, five
   languages). The request box: AiRequestBox (it only fills the form). The
   grader: providers/grading (a vision model, a crop rubric, a reason per
   criterion; domain/inspections for asking a person). The price guide is not
   AI: a range worked out from recorded prices (F2M rules, as the deal page's
   AI trail marks it). The forecasts tested on WFP's Ghana prices did not beat
   "same as last month" (docs/research/price-forecast-evaluation.md), and the
   tile says so. The pictures are drawings, never results: no grade, no price,
   no score. */

/** A chip inside a picture: drawn text, not a control. */
const chipCls = 'rounded-full border border-[var(--separator)] bg-[var(--bg-cell)] px-2 py-0.5 text-caption1 font-semibold text-[var(--label)]';

function SpeakPicture() {
  return (
    <div className="flex flex-col items-center gap-2.5">
      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--tint-fill)] text-[var(--on-tint)]">
        <Glyph name="speak" strokeWidth={2} className="h-6 w-6" />
      </span>
      {/* Language names, left as they are (docs/I18N.md). */}
      <div className="flex max-w-[210px] flex-wrap justify-center gap-1.5">
        {['Twi', 'Ewe', 'Dagbani', 'Hausa', 'Kusaal'].map((l) => (
          <span key={l} className={chipCls}>
            {l}
          </span>
        ))}
      </div>
    </div>
  );
}

function RequestPicture({ t }: { t: T }) {
  return (
    <div className="flex w-full max-w-[220px] flex-col items-center">
      <p className="w-full rounded-field border border-[var(--border-control)] bg-[var(--bg-cell)] px-3 py-2 text-footnote text-[var(--label)]">
        {t('web.landing.aiReqSaid', '“20 bags of grade A maize”')}
      </p>
      <Glyph name="chevron" strokeWidth={2} className="my-1 h-4 w-4 text-[var(--label-tertiary)]" />
      <div className="flex flex-wrap justify-center gap-1.5">
        <span className={chipCls}>{t('web.landing.aiReqCrop', 'Maize')}</span>
        <span className={chipCls}>{t('web.landing.aiReqQty', '20 bags')}</span>
        <span className={chipCls}>{t('web.landing.aiReqGrade', 'Grade A')}</span>
      </div>
    </div>
  );
}

function PhotoPicture({ t }: { t: T }) {
  // The tomato checklist's own criteria (db/seed.ts): what the model looks at, not what it found.
  const looksAt = [t('web.landing.aiCritRipe', 'Ripeness'), t('web.landing.aiCritBruise', 'Bruising'), t('web.landing.aiCritRot', 'Rot')];
  return (
    <div className="flex items-center gap-3">
      <span className="relative h-[84px] w-[84px] shrink-0 overflow-hidden rounded-tile bg-[var(--fill-strong)]">
        <img src="/images/crops/tomato.jpg" alt="" width={84} height={84} loading="lazy" decoding="async" className="h-full w-full object-cover" />
        <span className="absolute bottom-1 right-1 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--bg-cell)] text-[var(--label)]">
          <Glyph name="camera" strokeWidth={2} className="h-3.5 w-3.5" />
        </span>
      </span>
      <ul className="flex flex-col gap-1.5">
        {looksAt.map((c) => (
          <li key={c} className="flex items-center gap-1.5 text-caption1 font-semibold text-[var(--label)]">
            <Glyph name="search" strokeWidth={2} className="h-3.5 w-3.5 text-[var(--tint)]" />
            {c}
          </li>
        ))}
      </ul>
    </div>
  );
}

function PricePicture({ t }: { t: T }) {
  // A drawn range and a line through it: the shape of the price guide, no real figures.
  return (
    <div className="relative w-full max-w-[210px]">
      <svg viewBox="0 0 200 84" className="block h-auto w-full" aria-hidden="true">
        <path d="M0 52 C30 44 50 30 80 34 S130 52 160 40 S190 26 200 28 L200 56 C190 54 175 66 160 64 S110 70 80 60 S30 66 0 72 Z" style={{ fill: 'var(--tint-wash)' }} />
        <path d="M0 62 C30 56 50 44 80 47 S130 61 160 52 S190 40 200 42" style={{ fill: 'none', stroke: 'var(--tint)', strokeWidth: 2.25, strokeLinecap: 'round' }} />
        <path d="M0 83 H200" style={{ stroke: 'var(--separator)', strokeWidth: 1 }} />
        <circle cx="200" cy="42" r="4" style={{ fill: 'var(--tint)' }} transform="translate(-4 0)" />
      </svg>
      <span className={`absolute left-0 top-0 ${chipCls}`}>{t('web.board.tagEstimate', 'Estimate')}</span>
    </div>
  );
}

function WhatTheAiDoes() {
  const { t } = useT();
  const phoneOn = useDemoPhone() !== 'off';
  // Which mark each tile carries: a model's work is AI, F2M's own arithmetic is F2M rules.
  const tiles: Array<{ id: string; mark: 'ai' | 'rules'; picture: ReactNode; head: string; line: string }> = [
    {
      id: 'speak',
      mark: 'ai',
      picture: <SpeakPicture />,
      head: t('web.landing.aiSpeak', 'Speaks your language'),
      line: t('web.landing.aiSpeakLine', 'Call prompts and listening in Twi, Ewe, Dagbani, Hausa and Kusaal. Machine-made voices, still improving.'),
    },
    {
      id: 'request',
      mark: 'ai',
      picture: <RequestPicture t={t} />,
      head: t('web.landing.aiRequest', 'Reads a buyer’s request'),
      line: t('web.landing.aiRequestLine', 'Turns one sentence into a request. The buyer checks it before posting.'),
    },
    {
      id: 'photo',
      mark: 'ai',
      picture: <PhotoPicture t={t} />,
      head: t('web.landing.aiPhoto', 'Grades a photo'),
      line: t('web.landing.aiPhotoLine', 'A vision model scores the produce against a crop checklist and gives its reasons. Buyer or farmer can ask for an inspector.'),
    },
    {
      id: 'price',
      mark: 'rules',
      picture: <PricePicture t={t} />,
      head: t('web.landing.aiPrice', 'Checks prices'),
      line: t('web.landing.aiPriceLine', 'A range from recorded prices, shown as an estimate, not the market price. Our forecasts did not beat last month’s price.'),
    },
  ];
  return (
    <Reveal id="ai" aria-labelledby="ai-title" className="scroll-mt-14 bg-[var(--bg)]">
      <div className={sectionPad}>
        <h2 id="ai-title" className={`${sectionTitleCls} text-[var(--label)]`}>
          {t('web.landing.aiTitle', 'What the AI does')}
        </h2>
        <p className={`mt-4 flex max-w-xl flex-wrap items-center gap-x-3 gap-y-2 text-[var(--label-secondary)] ${introCls}`}>
          <AiMark />
          <span>{t('web.landing.aiIntro', 'It suggests. A person decides.')}</span>
        </p>
        <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {tiles.map((tile) => (
            <li key={tile.id} className="certificate flex flex-col overflow-hidden">
              <div aria-hidden="true" className="flex h-[150px] items-center justify-center bg-[var(--bg-cell-nested)] px-4">
                {tile.picture}
              </div>
              <div className="flex flex-1 flex-col p-5">
                {tile.mark === 'rules' ? <RulesMark className="self-start" /> : <AiMark className="self-start" />}
                <h3 className="mt-3 text-title2 text-[var(--label)]">{tile.head}</h3>
                <p className="mt-1.5 text-subhead text-[var(--label-secondary)]">{tile.line}</p>
                {tile.id === 'speak' && phoneOn && (
                  <Link to="/phone?as=farmer" className={`${textLinkCls} mt-auto inline-flex min-h-11 items-center gap-1 pt-2 text-body text-[var(--tint)]`}>
                    {t('web.landing.aiSpeakTry', 'Try the Demo phone')}
                    <Glyph name="chevronRight" strokeWidth={2} className="h-4 w-4" />
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>
    </Reveal>
  );
}

function WhoItIsFor() {
  const { t } = useT();
  const rows = [
    {
      who: t('web.landing.whoFarmers', 'Farmers'),
      text: t('web.landing.whoFarmersShort', 'Any phone works. No data needed.'),
      cta: t('web.landing.joinFarmer', 'Join as a farmer'),
      role: 'farmer' as const,
      icon: 'farmer',
    },
    {
      who: t('web.landing.whoBuyers', 'Buyers'),
      text: t('web.landing.whoBuyersShort', 'See what is for sale before you travel.'),
      cta: t('web.landing.joinBuyer', 'Join as a buyer'),
      role: 'buyer' as const,
      icon: 'buyer',
    },
    {
      who: t('web.landing.whoDrivers', 'Drivers'),
      text: t('web.landing.whoDriversShort', 'Loads that fit your route come to you first.'),
      cta: t('web.landing.joinDriver', 'Join as a driver'),
      role: 'driver' as const,
      icon: 'driver',
    },
  ];
  return (
    <Reveal id="who" className="scroll-mt-14 bg-[var(--landing-alt)]">
      <div className={sectionPad}>
        <h2 className={`${sectionTitleCls} text-[var(--label)]`}>{t('web.landing.whoTitle', 'Who it is for')}</h2>
        <p className={`mt-4 max-w-xl text-[var(--label-secondary)] ${introCls}`}>
          {t('web.landing.whoJoin', 'Pick your role to join the pilot.')}
        </p>
        {/* Grouped rows on the deeper cream section: the group takes the page cream. */}
        <div className="certificate mt-10 overflow-hidden bg-[var(--bg)]">
          {rows.map((r) => (
            <ListRow
              key={r.role}
              to={signupFor(r.role)}
              aria-label={`${r.who}. ${r.cta}`}
              record
              leading={
                <span aria-hidden="true" className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-tile bg-[var(--bg-cell)] text-[var(--label)]">
                  <Glyph name={r.icon} className="h-[18px] w-[18px]" />
                </span>
              }
              title={r.who}
              subtitle={
                <>
                  <span className="block py-0.5 leading-[1.47]">{r.text}</span>
                  <span className="block text-[var(--tint)]">{r.cta}</span>
                </>
              }
            />
          ))}
        </div>
      </div>
    </Reveal>
  );
}

function Why() {
  const { t } = useT();
  const payments = usePublicConfig()?.payments;
  return (
    <Reveal className="bg-[var(--landing-dark)]">
      <div className={`${sectionPad} max-w-[820px]`}>
        <h2 className={`${sectionTitleCls} text-[var(--landing-dark-text)]`}>{t('web.landing.whyTitle', 'Why we are building this')}</h2>
        <p className={`mt-6 text-[var(--landing-dark-secondary)] ${introCls}`}>
          {t('web.landing.why1Short', "Most harvests up north sell at the farm gate, at the trader's price. Buyers in Kumasi and Accra would often pay more, but cannot see what is for sale.")}
        </p>
        <p className={`mt-5 text-[var(--landing-dark-secondary)] ${introCls}`}>
          {payments === 'mock'
            ? t(
                'web.landing.why2',
                'F2M lets them see it. It is an early prototype: we are testing it with a small group of farmers, buyers and drivers, and payments are simulated for now.',
              )
            : payments === 'manual'
              ? t(
                  'web.landing.why2Pilot',
                  'F2M lets them see it. It is an early pilot: we are testing it with a small group of farmers, buyers and drivers, and payments are made by mobile money and checked by hand.',
                )
              : t('web.landing.why2Plain', 'F2M lets them see it. We are testing it with a small group of farmers, buyers and drivers.')}
        </p>
      </div>
    </Reveal>
  );
}

function Languages() {
  const { t, code, setCode } = useT();
  const { data } = useQuery({
    queryKey: ['locales'],
    queryFn: () => api<{ locales: LocaleInfo[] }>('/api/i18n/locales'),
    staleTime: 60_000,
  });
  const locales = data?.locales ?? [];
  return (
    <Reveal id="languages" className="scroll-mt-14 bg-[var(--bg)]">
      <div className={`${sectionPad} grid gap-10 lg:grid-cols-[0.85fr_1.15fr] lg:gap-14`}>
        <div>
          <h2 className={`${sectionTitleCls} text-[var(--label)]`}>{t('web.landing.langTitle', 'Use it in your language')}</h2>
          <p className={`mt-4 max-w-md text-[var(--label-secondary)] ${introCls}`}>
            {t(
              'web.landing.langBody',
              'Menus, messages and voice calls work in the languages of the farmers who use F2M. The translations are made by machine for now, and native speakers are checking them line by line.',
            )}
          </p>
        </div>
        {/* A live language is a capsule that switches this page; one still
            locked is flat text, so it never looks pressable. The chosen one
            is tinted with a check (position and the glyph carry it, not
            colour alone). Text on a fill or the wash is --label-secondary-strong. */}
        <ul className="flex flex-wrap content-center items-center gap-3">
          {locales.map((l) => {
            const on = code === l.code;
            const status =
              l.code === 'en'
                ? null // the source language: nothing to check
                : l.reviewed
                  ? t('web.landing.langChecked', 'Checked')
                  : l.live
                    ? t('web.landing.langMachine', 'Machine translated, being checked')
                    : t('web.landing.langSoon', 'Coming soon');
            const words = (
              <>
                <span className="text-title3" lang={l.code}>
                  {l.endonym}
                </span>
                {status && (
                  <>
                    <span className="sr-only">, </span>
                    <span className="text-footnote">{status}</span>
                  </>
                )}
              </>
            );
            return (
              <li key={l.code}>
                {l.live ? (
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => setCode(l.code)}
                    className={`inline-flex min-h-12 items-baseline gap-2 rounded-full px-5 py-2.5 text-left transition-[background-color,scale] motion-safe:active:scale-[0.97] ${
                      on
                        ? 'bg-[var(--tint-wash)] text-[var(--tint-strong)]'
                        : 'bg-[var(--fill)] text-[var(--label)] hover:bg-[var(--fill-strong)] [&>.text-footnote]:text-[var(--label-secondary-strong)]'
                    }`}
                  >
                    {on && <Glyph name="check" strokeWidth={2.25} className="h-4 w-4 shrink-0 self-center" />}
                    {words}
                  </button>
                ) : (
                  <span className="inline-flex items-baseline gap-2 px-1 py-2.5 text-[var(--label-secondary)]">{words}</span>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </Reveal>
  );
}

function Footer() {
  const { t } = useT();
  const payments = usePublicConfig()?.payments;
  const { role, pending } = useVisitor();
  const phoneOn = usePhoneOn();
  // 12px #6E6E73 text (4.66) and #1D1D1F links (15.46) on #F5F5F7, as apple.com's footer.
  const footLinkCls =
    'inline-flex min-h-11 items-center text-[var(--landing-foot-link)] underline decoration-transparent underline-offset-[0.2em] transition-[text-decoration-color,opacity] hover:decoration-current active:opacity-50';
  return (
    <footer className="bg-[var(--landing-alt)] text-[12px] leading-[1.33] text-[var(--landing-foot-text)]">
      <div className="mx-auto max-w-[980px] px-gutter pb-[max(2rem,env(safe-area-inset-bottom))] pt-6">
        <div className="flex items-center gap-2 border-b border-[var(--separator)] pb-3 text-[var(--landing-foot-link)]">
          <AppIcon size={20} />
          <span className="font-semibold">Farm to Market</span>
        </div>
        <ul className="flex flex-wrap gap-x-5 py-2">
          {sections(t).map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`} className={footLinkCls}>
                {s.label}
              </a>
            </li>
          ))}
          <li>
            <Link to="/prices" className={footLinkCls}>
              {t('web.landing.prices', 'Market prices')}
            </Link>
          </li>
          <li>
            <Link to="/privacy" className={footLinkCls}>
              {t('web.privacy.title', 'Privacy')}
            </Link>
          </li>
          <li>
            <Link to="/terms" className={footLinkCls}>
              {t('web.terms.title', 'Terms of use')}
            </Link>
          </li>
          {phoneOn && (
            <li>
              <Link to="/phone" className={footLinkCls}>
                {t('web.landing.demoPhoneLink', 'Demo phone')}
              </Link>
            </li>
          )}
          {role ? (
            <li>
              <Link to={HOME_FOR[role]} className={footLinkCls}>
                {t('web.landing.openDesk', 'Open your desk')}
              </Link>
            </li>
          ) : pending ? null : (
            <>
              <li>
                <a href="#who" className={footLinkCls}>
                  {t('web.landing.join', 'Join the pilot')}
                </a>
              </li>
              <li>
                <Link to="/login" className={footLinkCls}>
                  {t('web.landing.signIn', 'Sign in')}
                </Link>
              </li>
            </>
          )}
        </ul>
        <div className="border-t border-[var(--separator)] pt-3">
          <LangSwitch />
        </div>
        {/* The honest note stays visible (PRODUCT.md). */}
        <p className="mt-3">
          {payments === 'mock' && t('web.landing.prototype', 'Prototype. Payments are simulated and no real money moves.')}
          {payments === 'manual' && t('web.landing.pilot', 'Pilot. Payments are made by mobile money and checked by hand.')} © {new Date().getFullYear()} Farm to Market
        </p>
      </div>
    </footer>
  );
}

export function LandingPage() {
  const { t } = useT();
  useEffect(() => {
    // The same words as index.html's <title>, in the reader's language.
    document.title = `F2M · Farm to Market — ${t('web.landing.tabTitleGhana', 'sell crops from any phone, in your language (Ghana)')}`;
  }, [t]);
  return (
    <div className="min-h-dvh bg-[var(--bg)] text-[var(--label)]">
      <SkipLink />
      <Header />
      <main id="main" tabIndex={-1} className="outline-none">
        <Hero />
        <HowASaleWorks />
        <WhatTheAiDoes />
        <WhoItIsFor />
        <Why />
        <Languages />
      </main>
      <Footer />
    </div>
  );
}
