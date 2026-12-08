import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Glyph } from '../components/engrave';
import { btnTintedCls, EmptyState } from '../components/ui';
import { useT } from '../lib/i18n';
import { popNav } from '../lib/nav';
import { HOME_FOR, useAccount } from '../lib/session';

/**
 * A wrong turn, said kindly (D-060: an EmptyState with one way back). A
 * signed-in person goes back to their desk; anyone else to the home page,
 * where signing in is one tap away.
 */
export function NotFoundPage() {
  const { t } = useT();
  const { account } = useAccount();
  useEffect(() => {
    document.title = `${t('web.notFound.tab', 'Page not found')} · Farm to Market`;
  }, [t]);
  const back = account
    ? { to: HOME_FOR[account.role], label: t('web.notFound.desk', 'Back to your desk') }
    : { to: '/', label: t('web.notFound.home', 'Home page') };
  return (
    <main
      id="main"
      tabIndex={-1}
      className="flex min-h-dvh flex-col items-center justify-center bg-[var(--bg-grouped)] px-gutter pb-[max(2rem,env(safe-area-inset-bottom))] pt-[max(2rem,env(safe-area-inset-top))] outline-none"
    >
      <EmptyState
        icon={<Glyph name="search" />}
        // The page's one heading: EmptyState draws its title as a paragraph.
        title={
          <span role="heading" aria-level={1}>
            {t('web.notFound.heading', 'We can’t find that page')}
          </span>
        }
        body={t('web.notFound.bodyPlain', 'The link may be old or mistyped. Your listings and orders are where you left them.')}
        action={
          <Link to={back.to} viewTransition onClick={popNav} className={`${btnTintedCls} inline-flex items-center justify-center`}>
            {back.label}
          </Link>
        }
      />
    </main>
  );
}
