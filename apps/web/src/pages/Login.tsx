import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiError, intlLocale, type InspectorSelf, type Registries, type Role } from '../api';
import { AppIcon, Glyph, VehicleMark } from '../components/engrave';
import { ThemeToggle } from '../components/ThemeSwitch';
import { RowIcon } from '../components/list';
import {
  affixInputCls,
  affixTextCls,
  affixWrapCls,
  backLinkCls,
  btnGhostCls,
  btnLargeCls,
  BusyLabel,
  ErrorStamp,
  errorText,
  fieldAria,
  fieldCls,
  FormField,
  PasswordInput,
  popNav,
  quietBtnCls,
  RadioCard,
  Skeleton, LoadGate,
  textLinkCls } from '../components/ui';
import { pillItemCls, SegmentedControl } from '../components/SlidingPill';
import { LangSwitch } from '../components/LangSwitch';
import { AuthError, HOME_FOR, isAdminNext, isInspectorNext, isReporterNext, safeNext, signIn, signOut, signUp, useAccount, type AccountView } from '../lib/session';
import { useMoneyLine, usePublicConfig } from '../components/publicConfig';
import { useT, type Translate } from '../lib/i18n';
import { phoneProblem } from '../lib/phone';
import { supabaseConfigured } from '../lib/supabase';
import { SimPicker } from '../components/SimPicker';
import { GuestButtons } from '../components/GuestButtons';
import { SkipLink } from '../components/SkipLink';

/**
 * One door for everyone on the web (D-047): sign in, or create an account
 * with a phone number and password and then say who you are on F2M:
 * farmer, buyer or driver. The same phone a farmer dials USSD from opens the
 * same profile here.
 *
 * The URL carries where the person was going (?next=), which tab is open
 * (?mode=signup) and, from a landing link, which role to preselect (?role=).
 * Switching tabs keeps the other two.
 */

const ROLE_CHOICES: Role[] = ['farmer', 'buyer', 'driver'];

function isRole(v: string | null): v is Role {
  return v === 'farmer' || v === 'buyer' || v === 'driver';
}

function RoleIcon({ role, className }: { role: Role; className: string }) {
  if (role === 'driver') return <VehicleMark code="van" className={className} />;
  if (role === 'farmer') return <Glyph name="farmer" className={className} />;
  return <Glyph name="buyer" className={className} />;
}

/**
 * A Ghana number grouped as it is typed: "024 123 4567", or "24 123 4567"
 * without the 0. Anything starting with + or 233 (a pasted international
 * number) is left as typed; normalizeGh reads all of these.
 */
function groupPhone(raw: string): string {
  const trimmed = raw.replace(/^\s+/, '');
  if (/^[+(]/.test(trimmed) || /^00|^233/.test(trimmed.replace(/\D/g, ''))) return raw;
  if (/[^\d\s\-.]/.test(trimmed)) return raw;
  const d = trimmed.replace(/\D/g, '');
  if (d.startsWith('0')) {
    if (d.length > 10) return raw;
    return [d.slice(0, 3), d.slice(3, 6), d.slice(6)].filter(Boolean).join(' ');
  }
  if (d.length > 9) return raw;
  return [d.slice(0, 2), d.slice(2, 5), d.slice(5)].filter(Boolean).join(' ');
}

/** A sign-in or sign-up failure as a sentence in the person's language. */
function authText(err: unknown, t: Translate): string {
  if (err instanceof AuthError) {
    switch (err.code) {
      case 'MISMATCH':
        return t('web.login.errMismatch', 'That phone number and password do not match.');
      case 'ALREADY_REGISTERED':
        return t('web.login.errAlreadyRegistered', 'This phone number already has an account.');
      case 'NOT_INVITED':
        return t('web.login.errNotInvited', 'This number is not on the invite list yet.');
      case 'RATE_LIMITED':
        return t('web.login.errRateLimited', 'Too many tries. Wait a minute and try again.');
      case 'WEAK_PASSWORD':
        return t('web.login.passwordShort', 'Use at least 6 characters.');
      case 'INVALID_PHONE':
        return t('web.login.phoneInvalidPrefix', 'That is not a Ghana number. It should look like 24 123 4567.');
      default:
        return t('web.login.errGeneric', 'Something went wrong. Try again in a minute.');
    }
  }
  return errorText(err, t, t('web.login.errGeneric', 'Something went wrong. Try again in a minute.'));
}

/**
 * The sign-in page: one centred 400px column on the cream page. A bar with the way home and the language switch,
 * then the seal, the serif title and one line, then the
 * form (fields in a white group, one 50px primary). The basic-phone note and
 * the "payments are simulated" line close every state of the page.
 */
function Frame({ title, note, children }: { title?: string; note?: string; children: React.ReactNode }) {
  const { t } = useT();
  const moneyLine = useMoneyLine();
  const phoneOn = usePublicConfig()?.simulator === true;
  return (
    <div className="flex min-h-dvh flex-col bg-[var(--bg-grouped)]">
      <SkipLink />
      <header className="flex items-center justify-between gap-3 px-gutter pt-[max(8px,env(safe-area-inset-top))]">
        <Link to="/" viewTransition onClick={popNav} aria-label={t('web.common.backTo', 'Back to {place}', { place: t('web.login.backHome', 'Home') })} className={backLinkCls}>
          <Glyph name="chevronLeft" strokeWidth={2} className="h-[22px] w-[22px]" />
          {t('web.login.backHome', 'Home')}
        </Link>
        {/* The language first: a farmer should be able to read the form before filling it. */}
        <div className="flex min-w-0 items-center gap-1">
          <LangSwitch compact />
          <ThemeToggle />
        </div>
      </header>

      <main id="main" tabIndex={-1} className="mx-auto flex w-full max-w-[400px] flex-1 flex-col px-gutter pb-10 pt-6 outline-none sm:pt-12">
        {title && (
          <div className="mb-8 flex flex-col items-center text-center">
            <AppIcon size={72} />
            <h1 className="mt-4 text-balance text-title1 text-[var(--label)]">{title}</h1>
            {note && <p className="mt-2 max-w-[22rem] text-pretty text-subhead leading-relaxed text-[var(--label-secondary)]">{note}</p>}
          </div>
        )}
        {children}
        {/* A farmer on a borrowed smartphone hears about the phone menu, honestly:
            no dial code has been applied for yet (docs/OVERVIEW.md §11). */}
        <p className="mt-8 flex items-start gap-3 rounded-notice bg-[var(--bg-cell)] px-4 py-3 text-subhead leading-relaxed text-[var(--label)]">
          <Glyph name="phone" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--label-secondary)]" />
          <span>
            {t('web.login.phoneNoteNoCode', 'Selling from a basic phone? The phone menu has no dial code yet.')}
            {phoneOn && (
              <>
                {' '}
                <Link to="/phone?as=farmer" className={`${textLinkCls} text-[var(--tint)]`}>
                  {t('web.login.phoneTry', 'Try it in the demo phone.')}
                </Link>
              </>
            )}
          </span>
        </p>
        <Link to="/privacy" className="mt-2 inline-flex min-h-11 items-center self-center text-footnote text-[var(--tint)] underline underline-offset-4">
          {t('web.login.privacyLink', 'How F2M uses your information')}
        </Link>
        <Link to="/terms" className="inline-flex min-h-11 items-center self-center text-footnote text-[var(--tint)] underline underline-offset-4">
          {t('web.terms.title', 'Terms of use')}
        </Link>
        {/* Honesty (PRODUCT.md): this stays visible before anyone signs in. */}
        <p className="mt-6 text-center text-footnote text-[var(--label-secondary)]">{moneyLine}</p>
      </main>
    </div>
  );
}

/** A failure above the primary button: the shared inline notice (role="alert"). */
function ErrorLine({ message }: { message: string | null }) {
  if (!message) return null;
  return <ErrorStamp message={message} />;
}

/** The white group that holds a form's fields (Apple Account: fields in a group). */
const groupCls = 'certificate flex flex-col gap-4 p-4 sm:p-5';

type Mode = 'signin' | 'signup';
type CredField = 'phone' | 'password' | 'confirm';
type CredValues = { phone: string; password: string; confirm: string };

const CRED_IDS: Record<CredField, string> = { phone: 'login-phone', password: 'login-password', confirm: 'login-confirm' };

function CredentialsForm({ mode, setMode }: { mode: Mode; setMode: (m: Mode) => void }) {
  const { t, tn } = useT();
  const queryClient = useQueryClient();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<Partial<Record<CredField, string>>>({});
  const [error, setError] = useState<string | null>(null);
  // "This number already has an account" comes with a way straight to Sign in.
  const [offerSignin, setOfferSignin] = useState(false);
  const [busy, setBusy] = useState(false);
  // A ref, not the state: two taps inside one frame both see busy=false.
  const inFlight = useRef(false);
  const values: CredValues = { phone, password, confirm };
  const order: CredField[] = mode === 'signup' ? ['phone', 'password', 'confirm'] : ['phone', 'password'];

  function check(field: CredField, v: CredValues): string | undefined {
    if (field === 'phone') {
      const raw = v.phone.trim();
      // Written to match the +233 prefix and the placeholder beside it.
      if (!raw) return t('web.login.phoneMissingPrefix', 'Enter your phone number, like 24 123 4567.');
      return phoneProblem(raw, { t, tn }) ?? undefined;
    }
    if (field === 'password') {
      if (mode === 'signup') {
        if (!v.password) return t('web.login.passwordChoose', 'Choose a password with at least 6 characters.');
        if (v.password.length < 6) return t('web.login.passwordShort', 'Use at least 6 characters.');
        return undefined;
      }
      return v.password ? undefined : t('web.login.passwordMissing', 'Enter your password.');
    }
    if (mode !== 'signup') return undefined;
    if (!v.confirm) return t('web.login.confirmMissing', 'Type your password again.');
    if (v.confirm !== v.password) return t('web.login.confirmMismatch', 'The two passwords are not the same. Type the same password in both boxes.');
    return undefined;
  }

  // On blur: only judge what was typed. Tabbing past an empty box is not a mistake yet.
  function onBlurField(field: CredField) {
    if (!values[field] && !errors[field]) return;
    const message = check(field, values);
    setErrors((cur) => ({ ...cur, [field]: message }));
  }

  // While typing: never add an error, only take one away once it is fixed.
  function edit(field: CredField, value: string) {
    if (field === 'phone') setPhone(value);
    else if (field === 'password') setPassword(value);
    else setConfirm(value);
    const next = { ...values, [field]: value };
    setErrors((cur) => {
      const out = { ...cur };
      for (const f of Object.keys(cur) as CredField[]) if (cur[f] && !check(f, next)) delete out[f];
      return out;
    });
  }

  // The phone number stays when the tab changes; only the messages go.
  function switchMode(m: Mode) {
    setMode(m);
    setErrors({});
    setError(null);
    setOfferSignin(false);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    setError(null);
    setOfferSignin(false);
    const found: Partial<Record<CredField, string>> = {};
    for (const f of order) {
      const message = check(f, values);
      if (message) found[f] = message;
    }
    setErrors(found);
    const first = order.find((f) => found[f]);
    if (first) {
      document.getElementById(CRED_IDS[first])?.focus();
      return;
    }
    inFlight.current = true;
    setBusy(true);
    try {
      const number = phone.trim();
      await (mode === 'signin' ? signIn(number, password) : signUp(number, password));
      await queryClient.invalidateQueries({ queryKey: ['account'] });
    } catch (err) {
      setError(authText(err, t));
      setOfferSignin(mode === 'signup' && err instanceof AuthError && err.code === 'ALREADY_REGISTERED');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const phoneDescribedBy = [`${CRED_IDS.phone}-pre`, !errors.phone && `${CRED_IDS.phone}-hint`];

  return (
    <>
      <SegmentedControl watch={mode} role="tablist" aria-label={t('web.login.modeLabel', 'Sign in or create an account')} className="mb-6 w-full">
        {(['signin', 'signup'] as const).map((m) => (
          <button
            key={m}
            id={`login-tab-${m}`}
            type="button"
            role="tab"
            aria-selected={mode === m}
            aria-controls="login-panel"
            tabIndex={mode === m ? 0 : -1}
            onClick={() => switchMode(m)}
            onKeyDown={(e) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
              e.preventDefault();
              const next: Mode = e.key === 'Home' ? 'signin' : e.key === 'End' ? 'signup' : m === 'signin' ? 'signup' : 'signin';
              switchMode(next);
              document.getElementById(`login-tab-${next}`)?.focus();
            }}
            className={`${pillItemCls(mode === m)} w-full`}
          >
            {m === 'signin' ? t('web.login.segSignin', 'Sign in') : t('web.login.segSignup', 'Create account')}
          </button>
        ))}
      </SegmentedControl>
      <div id="login-panel" role="tabpanel" aria-labelledby={`login-tab-${mode}`}>
        <form onSubmit={submit} noValidate aria-busy={busy} className="flex flex-col gap-4">
          <div className={groupCls}>
            <FormField
              id={CRED_IDS.phone}
              label={t('web.login.phoneLabel', 'Phone number')}
              hint={errors.phone ? undefined : t('web.login.phoneHintPrefix', 'Ghana number, like 24 123 4567. The 0 at the start is fine too.')}
              error={errors.phone}
            >
              <div className={affixWrapCls}>
                <span id={`${CRED_IDS.phone}-pre`} className={`${affixTextCls} serial pl-3 font-semibold`}>
                  +233
                </span>
                <input
                  {...fieldAria(CRED_IDS.phone, errors.phone, ...phoneDescribedBy)}
                  className={affixInputCls}
                  type="tel"
                  name="phone"
                  inputMode="tel"
                  autoComplete="tel"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="24 123 4567"
                  value={phone}
                  onChange={(e) => {
                    const el = e.target;
                    // Group the digits only while typing at the end, so the caret never jumps mid-edit.
                    const atEnd = el.selectionStart === el.value.length;
                    edit('phone', atEnd ? groupPhone(el.value) : el.value);
                  }}
                  onBlur={() => onBlurField('phone')}
                  required
                />
              </div>
            </FormField>
            <FormField
              id={CRED_IDS.password}
              label={t('web.login.passwordLabel', 'Password')}
              hint={mode === 'signup' && !errors.password ? t('web.login.passwordHint', 'At least 6 characters.') : undefined}
              error={errors.password}
            >
              <PasswordInput
                {...fieldAria(CRED_IDS.password, errors.password, mode === 'signup' && !errors.password && `${CRED_IDS.password}-hint`)}
                showLabel={t('web.form.showPassword', 'Show password')}
                name="password"
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                minLength={mode === 'signup' ? 6 : undefined}
                value={password}
                onChange={(e) => edit('password', e.target.value)}
                onBlur={() => onBlurField('password')}
                required
              />
            </FormField>
            {mode === 'signup' && (
              <FormField id={CRED_IDS.confirm} label={t('web.login.confirmLabel', 'Password again')} error={errors.confirm}>
                <PasswordInput
                  {...fieldAria(CRED_IDS.confirm, errors.confirm)}
                  showLabel={t('web.form.showPassword', 'Show password')}
                  name="confirm-password"
                  autoComplete="new-password"
                  minLength={6}
                  value={confirm}
                  onChange={(e) => edit('confirm', e.target.value)}
                  onBlur={() => onBlurField('confirm')}
                  required
                />
              </FormField>
            )}
          </div>
          <ErrorLine message={error} />
          {offerSignin && (
            <button type="button" className={`${btnGhostCls} min-h-[50px] w-full`} onClick={() => switchMode('signin')}>
              {t('web.login.signinInstead', 'Sign in instead')}
            </button>
          )}
          <button type="submit" className={`${btnLargeCls} mt-2`} aria-disabled={busy || undefined} aria-busy={busy || undefined}>
            <BusyLabel
              busy={busy}
              label={mode === 'signin' ? t('web.login.submitSignin', 'Sign in') : t('web.login.submitSignup', 'Create account')}
              busyLabel={mode === 'signin' ? t('web.login.busySignin', 'Signing in…') : t('web.login.busySignup', 'Creating your account…')}
            />
          </button>
        </form>
      </div>
    </>
  );
}

/** Spaces collapsed and trimmed, as the server stores it. */
const tidyName = (raw: string): string => raw.replace(/\s+/g, ' ').trim();

/**
 * The phone menu's name rule (core personName), mirrored here so a name typed
 * on the web is one the USSD and voice menus would also accept: letters of any
 * language, spaces, apostrophes, hyphens and full stops; at least 2 letters;
 * at most 60 characters. The register endpoint does not enforce it yet.
 */
function nameProblem(raw: string, t: Translate): string | undefined {
  const name = tidyName(raw);
  if (name.length > 60) return t('web.login.nameTooLong', 'Use 60 letters or fewer. A short form of your name is fine.');
  if (!/^[\p{L}\p{M} '’.-]+$/u.test(name))
    return t('web.login.nameLetters', 'Use letters only. Spaces, apostrophes, hyphens and full stops are fine, but not numbers.');
  if ((name.match(/\p{L}/gu) ?? []).length < 2) return t('web.login.nameShort', 'Enter at least 2 letters.');
  return undefined;
}

type ProfileFieldKey = 'name' | 'region' | 'vehicle';
type ProfileValues = { name: string; regionCode: string; vehicleClassCode: string };

const PROFILE_IDS: Record<ProfileFieldKey, string> = { name: 'profile-name', region: 'profile-region', vehicle: 'profile-vehicle' };

function ProfileForm() {
  const { t, code } = useT();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const registriesQuery = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries') });
  const registries = registriesQuery.data;
  // The lists are needed to finish: while they load the selects wait, and if they fail, saving waits too.
  const listsPending = registriesQuery.isPending;
  const listsFailed = !registries && registriesQuery.isError;
  const [role, setRole] = useState<Role | null>(() => {
    const wanted = params.get('role');
    return isRole(wanted) ? wanted : null;
  });
  const [name, setName] = useState('');
  const [regionCode, setRegionCode] = useState('');
  const [district, setDistrict] = useState('');
  const [company, setCompany] = useState('');
  const [vehicleClassCode, setVehicleClassCode] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<ProfileFieldKey, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const values: ProfileValues = { name, regionCode, vehicleClassCode };
  const order: ProfileFieldKey[] = role === 'driver' ? ['name', 'region', 'vehicle'] : ['name', 'region'];

  // Static keys, so i18n:extract finds every one.
  const roleText = (r: Role): { label: string; blurb: string } =>
    r === 'farmer'
      ? { label: t('web.login.roleFarmer', 'Farmer'), blurb: t('web.login.roleFarmerBlurb', 'I grow and sell produce') }
      : r === 'buyer'
        ? { label: t('web.login.roleBuyer', 'Buyer'), blurb: t('web.login.roleBuyerBlurb', 'I buy produce for my business') }
        : { label: t('web.login.roleDriver', 'Driver'), blurb: t('web.login.roleDriverBlurb', 'I move produce with my vehicle') };

  function check(field: ProfileFieldKey, v: ProfileValues): string | undefined {
    if (field === 'name') {
      if (v.name.trim()) return nameProblem(v.name, t);
      return role === 'buyer'
        ? t('web.login.nameMissingBuyer', 'Enter the name of the person farmers and drivers should ask for.')
        : t('web.login.nameMissing', 'Enter your name, the way people know you.');
    }
    if (field === 'region') return v.regionCode ? undefined : t('web.login.regionMissing', 'Choose your region from the list.');
    if (role !== 'driver') return undefined;
    return v.vehicleClassCode ? undefined : t('web.login.vehicleMissing', 'Choose the vehicle you drive from the list.');
  }

  function onBlurField(field: ProfileFieldKey, value: string) {
    if (!value.trim() && !errors[field]) return;
    const message = check(field, values);
    setErrors((cur) => ({ ...cur, [field]: message }));
  }

  function clearFixed(next: ProfileValues) {
    setErrors((cur) => {
      const out = { ...cur };
      for (const f of Object.keys(cur) as ProfileFieldKey[]) if (cur[f] && !check(f, next)) delete out[f];
      return out;
    });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!role || inFlight.current || !registries) return;
    setError(null);
    const found: Partial<Record<ProfileFieldKey, string>> = {};
    for (const f of order) {
      const message = check(f, values);
      if (message) found[f] = message;
    }
    setErrors(found);
    const first = order.find((f) => found[f]);
    if (first) {
      document.getElementById(PROFILE_IDS[first])?.focus();
      return;
    }
    inFlight.current = true;
    setBusy(true);
    try {
      const body = {
        role,
        name: tidyName(name),
        regionCode,
        ...(role === 'farmer' && district.trim() ? { district: district.trim() } : {}),
        ...(role === 'buyer' && company.trim() ? { company: company.trim() } : {}),
        ...(role === 'driver' ? { vehicleClassCode } : {}),
        // The language these screens are in becomes the profile's language for SMS and calls too.
        locale: code,
      };
      const { account } = await api<{ account: AccountView }>('/api/account/register', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      await queryClient.invalidateQueries({ queryKey: ['account'] });
      navigate(safeNext(params.get('next'), account.role) ?? HOME_FOR[account.role], { replace: true });
    } catch (err) {
      setError(errorText(err, t, t('web.login.profileError', 'Could not save your details. Check your connection and try again.')));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate aria-busy={busy} className="flex flex-col gap-4">
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="px-4 pb-2 text-footnote text-[var(--label-secondary)]">{t('web.login.iAm', 'I am a…')}</legend>
        <div className="certificate overflow-hidden">
          {ROLE_CHOICES.map((r) => {
            const text = roleText(r);
            return (
              <RadioCard
                key={r}
                name="role"
                value={r}
                checked={role === r}
                onChange={() => {
                  setRole(r);
                  setErrors({});
                }}
                icon={
                  <RowIcon>
                    <RoleIcon role={r} className="h-[18px] w-[18px]" />
                  </RowIcon>
                }
                title={text.label}
                detail={text.blurb}
              />
            );
          })}
        </div>
      </fieldset>

      {role && (
        <>
          <div className={groupCls}>
            <FormField
              id={PROFILE_IDS.name}
              label={role === 'buyer' ? t('web.login.nameLabelBuyer', 'Your name (the contact person)') : t('web.login.nameLabel', 'Your name')}
              error={errors.name}
            >
              <input
                {...fieldAria(PROFILE_IDS.name, errors.name)}
                className={fieldCls}
                type="text"
                name="name"
                autoComplete="name"
                autoCapitalize="words"
                maxLength={80}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  clearFixed({ ...values, name: e.target.value });
                }}
                onBlur={(e) => onBlurField('name', e.target.value)}
                required
              />
            </FormField>
            {role === 'buyer' && (
              <FormField id="profile-company" label={t('web.login.companyLabel', 'Business name')} optional={t('web.common.optional', 'Optional')}>
                <input
                  id="profile-company"
                  className={fieldCls}
                  type="text"
                  name="organization"
                  autoComplete="organization"
                  autoCapitalize="words"
                  maxLength={120}
                  value={company}
                  onChange={(e) => setCompany(e.target.value)}
                />
              </FormField>
            )}
            <FormField id={PROFILE_IDS.region} label={t('web.login.regionLabel', 'Region')} error={errors.region}>
              <select
                {...fieldAria(PROFILE_IDS.region, errors.region)}
                className={fieldCls}
                name="region"
                autoComplete="address-level1"
                value={regionCode}
                onChange={(e) => {
                  setRegionCode(e.target.value);
                  clearFixed({ ...values, regionCode: e.target.value });
                }}
                onBlur={(e) => onBlurField('region', e.target.value)}
                disabled={!registries}
                required
              >
                <option value="">{t('web.login.regionPlaceholder', 'Choose your region')}</option>
                {registries?.regions.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.name}
                  </option>
                ))}
              </select>
              {listsPending && (
                <div className="mt-2">
                  <Skeleton lines={1} label={t('web.login.listsLoading', 'Loading the lists of regions and vehicles')} />
                </div>
              )}
            </FormField>
            {role === 'farmer' && (
              <FormField id="profile-district" label={t('web.login.districtLabel', 'District or community')} optional={t('web.common.optional', 'Optional')}>
                <input
                  id="profile-district"
                  maxLength={80}
                  className={fieldCls}
                  type="text"
                  name="district"
                  autoComplete="address-level2"
                  autoCapitalize="words"
                  value={district}
                  onChange={(e) => setDistrict(e.target.value)}
                />
              </FormField>
            )}
            {role === 'driver' && (
              <FormField id={PROFILE_IDS.vehicle} label={t('web.login.vehicleLabel', 'Your vehicle')} error={errors.vehicle}>
                <select
                  {...fieldAria(PROFILE_IDS.vehicle, errors.vehicle)}
                  className={fieldCls}
                  name="vehicle"
                  value={vehicleClassCode}
                  onChange={(e) => {
                    setVehicleClassCode(e.target.value);
                    clearFixed({ ...values, vehicleClassCode: e.target.value });
                  }}
                  onBlur={(e) => onBlurField('vehicle', e.target.value)}
                  disabled={!registries}
                  required
                >
                  <option value="">{t('web.login.vehiclePlaceholder', 'Choose your vehicle')}</option>
                  {registries?.vehicleClasses.map((v) => (
                    <option key={v.code} value={v.code}>
                      {t('web.login.vehicleOption', '{name} (up to {kg} kg)', {
                        name: v.name,
                        kg: v.capacityKg.toLocaleString(intlLocale(code)),
                      })}
                    </option>
                  ))}
                </select>
              </FormField>
            )}
          </div>
          {listsFailed && (
            <div className="flex flex-col gap-2">
              <ErrorStamp
                message={errorText(
                  registriesQuery.error,
                  t,
                  t('web.login.listsError', 'Could not load the lists of regions and vehicles. Try again to finish.'),
                )}
              />
              <button
                type="button"
                className={`${btnGhostCls} self-start`}
                onClick={() => void registriesQuery.refetch()}
                disabled={registriesQuery.isFetching}
                aria-busy={registriesQuery.isFetching || undefined}
              >
                <BusyLabel
                  busy={registriesQuery.isFetching}
                  label={t('web.common.retry', 'Retry')}
                  busyLabel={t('web.common.retrying', 'Retrying…')}
                />
              </button>
            </div>
          )}
          <ErrorLine message={error} />
          <button
            type="submit"
            className={`${btnLargeCls} mt-2`}
            aria-disabled={busy || !registries || undefined}
            aria-busy={busy || undefined}
          >
            <BusyLabel busy={busy} label={t('web.login.continue', 'Continue')} busyLabel={t('web.login.saving', 'Saving…')} />
          </button>
        </>
      )}
      <button
        type="button"
        className={`${quietBtnCls} mt-2 self-center text-center`}
        disabled={leaving}
        aria-busy={leaving || undefined}
        onClick={() => {
          setLeaving(true);
          void signOut()
            .then(() => queryClient.invalidateQueries({ queryKey: ['account'] }))
            .finally(() => setLeaving(false));
        }}
      >
        <BusyLabel busy={leaving} label={t('web.login.notYou', 'Not your number? Sign out')} busyLabel={t('web.login.signingOut', 'Signing out…')} />
      </button>
    </form>
  );
}

/**
 * Signed in with no profile yet. An appointed inspector needs none, so ask first and
 * send them to their jobs; everyone else is asked who they are.
 */
function FinishSignUp() {
  const { t } = useT();
  const inspector = useQuery({
    // Its own key, never kept: the next person to sign in on this phone is asked afresh.
    queryKey: ['inspector', 'check'],
    queryFn: () => api<{ inspector: InspectorSelf }>('/api/inspector/me'),
    retry: (n, e) => !(e instanceof ApiError && e.status === 403) && n < 1,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  if (inspector.data) return <Navigate to="/inspector" replace />;
  return (
    <Frame
      title={t('web.login.titleProfile', 'One more step')}
      note={t('web.login.noteProfile', 'Tell us who you are, and we will set up the right desk for you.')}
    >
      {/* isFetched, not isPending: a later retry must not take away a half-filled form. */}
      {inspector.isError && !(inspector.error instanceof ApiError && [403, 404].includes(inspector.error.status)) ? (
        // Never offer a profile to someone who may be an inspector: a role cannot be changed.
        <LoadGate isError error={inspector.error} onRetry={() => void inspector.refetch()} retrying={inspector.isFetching} label={t('web.login.yourAccount', 'your account')} />
      ) : !inspector.isFetched ? (
        <div className="certificate p-4 sm:p-5">
          <Skeleton lines={4} label={t('web.login.checking', 'Checking your account')} />
        </div>
      ) : (
        <ProfileForm />
      )}
    </Frame>
  );
}

export function LoginPage() {
  const { t } = useT();
  const { loading, signedIn, account, error } = useAccount();
  const sim = usePublicConfig()?.sim;
  // The tab lives in the URL so the landing page can link straight to
  // "create an account" (/login?mode=signup).
  const [params, setParams] = useSearchParams();
  const mode: Mode = params.get('mode') === 'signup' ? 'signup' : 'signin';
  useEffect(() => {
    document.title = `${mode === 'signup' ? t('web.login.tabSignup', 'Create an account') : t('web.login.tabSignin', 'Sign in')} · Farm to Market`;
  }, [mode, t]);
  // Keep ?next and ?role when the tab changes: they are where the person was going and who they said they are.
  const setMode = (m: Mode) =>
    setParams(
      (cur) => {
        const out = new URLSearchParams(cur);
        if (m === 'signup') out.set('mode', 'signup');
        else out.delete('mode');
        return out;
      },
      { replace: true },
    );

  useEffect(() => {
    if (!supabaseConfigured) {
      // For whoever runs this copy; the visitor gets a plain sentence.
      console.warn('[auth] VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are missing from .env (see supabase/README.md).');
    }
  }, []);

  if (import.meta.env.DEV && sim && !loading && !account) {
    return (
      <Frame title="Simulation" note="Pick who you are in this tab. Everyone here is made up and there are no passwords.">
        <SimPicker />
      </Frame>
    );
  }
  if (!supabaseConfigured) {
    return (
      <Frame title={t('web.login.titleSignin', 'Sign in')}>
        {/* Demo mode: looking around needs no Supabase login at all. */}
        <GuestButtons className="mb-6" />
        <ErrorLine message={t('web.login.notSetUp', 'Signing in is not available on this copy of F2M yet.')} />
      </Frame>
    );
  }
  if (loading) {
    // The same header as the form that most often follows, so the page has its
    // h1 at once and nothing jumps when the check finishes.
    return (
      <Frame
        title={mode === 'signin' ? t('web.login.titleSignin', 'Sign in') : t('web.login.titleSignup', 'Create your account')}
        note={t('web.login.storyOthers', 'Buyers, drivers and farmers with a smartphone can sign in here.')}
      >
        <div className="certificate p-4 sm:p-5">
          <Skeleton lines={4} label={t('web.login.checking', 'Checking your account')} />
        </div>
      </Frame>
    );
  }
  if (account) return <Navigate to={safeNext(params.get('next'), account.role) ?? HOME_FOR[account.role]} replace />;
  // A reviewer signs in with no buyer/farmer/driver profile: send them on, not to "One more step".
  if (signedIn && isAdminNext(params.get('next'))) return <Navigate to="/admin" replace />;
  if (signedIn && isInspectorNext(params.get('next'))) return <Navigate to={params.get('next')!} replace />;
  if (signedIn && isReporterNext(params.get('next'))) return <Navigate to="/report-price" replace />;
  if (signedIn) return <FinishSignUp />;
  return (
    <Frame
      title={mode === 'signin' ? t('web.login.titleSignin', 'Sign in') : t('web.login.titleSignup', 'Create your account')}
      note={t('web.login.storyOthers', 'Buyers, drivers and farmers with a smartphone can sign in here.')}
    >
      {error && (
        <div className="mb-4">
          <ErrorLine message={t('web.login.accountUnavailable', 'We could not check your account. Your connection may be weak.')} />
        </div>
      )}
      {/* Demo mode only: a made-up person of your own, no number or password (components/GuestButtons). */}
      <GuestButtons className="mb-8" />
      <CredentialsForm mode={mode} setMode={setMode} />
    </Frame>
  );
}
