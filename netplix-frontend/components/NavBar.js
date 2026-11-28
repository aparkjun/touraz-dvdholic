'use client';
import { useState, useEffect, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { setUserLanguage } from '@/lib/i18n';
import { ChevronLeft, Globe, Crown, LogOut } from 'lucide-react';
import DashboardWeatherNavGlyph from '@/components/DashboardWeatherNavGlyph';
import { navigateBack } from '@/lib/navigateBack';

export default function NavBar() {
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const { t } = useTranslation();
  const pathname = usePathname();
  const router = useRouter();
  /** 대시보드 메인·/dashboard/images 등 하위 경로에서 동일 네비 레이아웃(날씨 글리프·프로모 문구) 유지 */
  const isDashboardRoute = pathname === '/dashboard' || (pathname?.startsWith('/dashboard/') ?? false);
  const isAuthPage = pathname === '/login' || pathname === '/signup';

  useEffect(() => {
    setIsLoggedIn(!!localStorage.getItem('token'));
    setIsAdmin(!!localStorage.getItem('adminToken'));
  }, [pathname]);

  useEffect(() => {
    const refreshAuth = () => {
      setIsLoggedIn(!!localStorage.getItem('token'));
      setIsAdmin(!!localStorage.getItem('adminToken'));
    };
    window.addEventListener('token-stored', refreshAuth);
    window.addEventListener('admin-token-stored', refreshAuth);
    window.addEventListener('storage', refreshAuth);
    return () => {
      window.removeEventListener('token-stored', refreshAuth);
      window.removeEventListener('admin-token-stored', refreshAuth);
      window.removeEventListener('storage', refreshAuth);
    };
  }, []);

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('refresh_token');
    setIsLoggedIn(false);
    window.dispatchEvent(new CustomEvent('token-stored'));
    router.replace('/dashboard');
  };

  const showNavLogout = isLoggedIn && !isAuthPage;

  // 메인(랜딩) 페이지에서는 로그인 전에도 사용자가 빠르게 언어를 전환할 수 있도록
  // 한국어/영어 토글을 네비게이션 맨 왼쪽에 단독 노출한다.
  // (LanguageToggle 은 setUserLanguage → i18n.changeLanguage 를 호출 →
  //  useTranslation 을 쓰는 모든 페이지/컴포넌트가 즉시 재렌더링된다.)
  const isLandingPage = pathname === '/';
  /** 아이폰 앱에는 시스템 뒤로가기 버튼이 없다. 홈이 아닌 화면 상단 왼쪽에 하나만 둔다. */
  const showBack = !!pathname && pathname !== '/' && pathname !== '/dashboard' && pathname !== '/mypage';
  /** 메인·로그인·회원가입·관리자·구석구석 — 순백 네비(다크 바디 위에서 동일 이슈 방지) */
  const useSolidWhiteNav =
    isLandingPage ||
    pathname === '/login' ||
    pathname === '/signup' ||
    pathname === '/admin' ||
    (pathname?.startsWith('/admin/') ?? false) ||
    pathname === '/korea-corners' ||
    (pathname?.startsWith('/korea-corners/') ?? false) ||
    pathname === '/safe-tourism' ||
    (pathname?.startsWith('/safe-tourism/') ?? false) ||
    pathname === '/trekking' ||
    (pathname?.startsWith('/trekking/') ?? false);

  const navClass =
    'app-nav' +
    (isDashboardRoute ? ' app-nav--dashboard' : '') +
    (useSolidWhiteNav ? ' app-nav--landing-light' : '') +
    (isLandingPage ? ' app-nav--landing' : '');

  return (
    <nav className={navClass}>
      <div className={`app-nav-inner${isDashboardRoute ? ' app-nav-inner--dashboard' : ''}`}>
        {(isLandingPage || showNavLogout || showBack) && (
          <div className="app-nav-leftmost">
            {showBack && <NavBackButton />}
            {showNavLogout && <NavLogoutButton onLogout={handleLogout} />}
            {isLandingPage && <LanguageToggle />}
          </div>
        )}
        {isDashboardRoute && (
          <>
            <span className="app-nav-dashboard-promo app-nav-dashboard-promo--left">
              {t('nav.dashboardPromoDvd')}
            </span>
            <span className="app-nav-dashboard-promo app-nav-dashboard-promo--right">
              {t('nav.dashboardPromoMovie')}
            </span>
          </>
        )}
        <BrandLink isDashboard={isDashboardRoute} isLoggedIn={isLoggedIn} />
        <AuthActions
          isLoggedIn={isLoggedIn}
          isAdmin={isAdmin}
          isAuthPage={isAuthPage}
          pathname={pathname}
          isDashboardRoute={isDashboardRoute}
        />
        {isDashboardRoute && (
          <span className="app-nav-dashboard-promo app-nav-dashboard-promo--combined">
            {t('nav.dashboardPromoCombined')}
          </span>
        )}
      </div>
    </nav>
  );
}

function BrandLink({ isDashboard, isLoggedIn }) {
  const router = useRouter();
  const { t } = useTranslation();

  const homeHref = isLoggedIn ? '/mypage' : '/';

  const handleClick = (e) => {
    if (isDashboard && isLoggedIn) {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <Link className="app-brand" href={homeHref} onClick={handleClick}>
      <img src="https://img.icons8.com/color/48/film-reel.png" alt="Home" className="app-brand-film" />
      <img src="/icons8-dvd-logo-100.png" alt="DVD Logo" className="app-brand-dvd" />
      <span className="app-brand-text">Holic</span>
      <img src="/snake-icon-black.webp" alt="Snake Icon" className="app-brand-snake" />
    </Link>
  );
}

function NavBackButton() {
  const router = useRouter();
  const { t } = useTranslation();
  const label = t('common.back', '뒤로');
  return (
    <button
      type="button"
      className="app-nav-back"
      onClick={() => navigateBack(router, '/dashboard')}
      aria-label={label}
      title={label}
    >
      <ChevronLeft size={22} strokeWidth={2.5} />
    </button>
  );
}

function NavLogoutButton({ onLogout }) {
  const { t } = useTranslation();
  const label = t('nav.logout', '로그아웃');
  return (
    <button
      type="button"
      className="app-nav-logout"
      onClick={onLogout}
      aria-label={label}
      title={label}
    >
      <LogOut size={18} strokeWidth={2.5} />
    </button>
  );
}

function LanguageToggle() {
  const { i18n } = useTranslation();
  const current = (i18n.language || 'ko').slice(0, 2);
  const langs = [
    { code: 'ko', label: 'KO' },
    { code: 'en', label: 'EN' },
    { code: 'ja', label: '日本語' },
    { code: 'zh', label: '中文' },
    { code: 'ne', label: 'नेपाली' },
    { code: 'pt', label: 'PT' },
  ];
  return (
    <div
      className="app-lang-switch"
      role="group"
      aria-label="Language"
      style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
    >
      <Globe size={14} aria-hidden="true" />
      {langs.map(({ code, label }) => (
        <button
          key={code}
          type="button"
          className={`app-chip ${current === code ? 'app-chip-primary' : 'app-chip-secondary'}`}
          aria-pressed={current === code}
          onClick={() => setUserLanguage(code)}
          style={{ minWidth: 'auto', padding: '4px 8px', fontSize: '12px', lineHeight: 1 }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function AuthActions({ isLoggedIn, isAdmin, isAuthPage, pathname, isDashboardRoute }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const { t } = useTranslation();
  const menuRef = useRef(null);
  const hamburgerRef = useRef(null);
  const closeMenu = () => setMenuOpen(false);

  useEffect(() => {
    if (!menuOpen) return;
    const handleClickOutside = (e) => {
      if (
        menuRef.current && !menuRef.current.contains(e.target) &&
        hamburgerRef.current && !hamburgerRef.current.contains(e.target)
      ) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handleClickOutside);
    return () => document.removeEventListener("pointerdown", handleClickOutside);
  }, [menuOpen]);

  const navItems = [];

  if (pathname !== '/dvd-stores') {
    navItems.push(
      <li key="dvd-stores">
        <Link href="/dvd-stores?nearby=true" className="app-chip app-chip-secondary" onClick={closeMenu}>{t('nav.dvdStores')}</Link>
      </li>
    );
  }
  if (pathname !== '/cine-trip') {
    navItems.push(
      <li key="cine-trip">
        <Link href="/cine-trip" className="app-chip app-chip-secondary" onClick={closeMenu}>{t('nav.cineTrip', 'CineTrip')}</Link>
      </li>
    );
  }
  if (pathname !== '/film-scenic') {
    navItems.push(
      <li key="film-scenic">
        <Link href="/film-scenic" className="app-chip app-chip-secondary" onClick={closeMenu}>{t('nav.filmScenic', '풍경 릴')}</Link>
      </li>
    );
  }
  if (pathname !== '/pet-travel') {
    navItems.push(
      <li key="pet-travel">
        <Link href="/pet-travel" className="app-chip app-chip-secondary" onClick={closeMenu}>{t('nav.petTravel', '반려동물')}</Link>
      </li>
    );
  }
  if (pathname !== '/camping') {
    // "내 주변 야영장" — 진입 시 자동으로 위치 권한 요청 (?nearby=true)
    navItems.push(
      <li key="camping">
        <Link href="/camping?nearby=true" className="app-chip app-chip-secondary" onClick={closeMenu}>
          {t('nav.nearbyCamping', '내 주변 야영장')}
        </Link>
      </li>
    );
  }
  if (pathname !== '/wellness') {
    // "내 주변 힐링 스팟" — 웰니스관광 API 기반, 진입 시 자동 위치 권한 요청
    navItems.push(
      <li key="wellness">
        <Link href="/wellness?nearby=true" className="app-chip app-chip-secondary" onClick={closeMenu}>
          {t('nav.nearbyWellness', '내 주변 힐링 스팟')}
        </Link>
      </li>
    );
  }
  if (pathname !== '/medical-tourism') {
    // "내 주변 의료관광" — K-의료관광 API(MdclTursmService) 기반. ko/en 다국어 자동 전환.
    navItems.push(
      <li key="medical-tourism">
        <Link href="/medical-tourism?nearby=true" className="app-chip app-chip-secondary" onClick={closeMenu}>
          {t('nav.nearbyMedicalTourism', '내 주변 의료관광')}
        </Link>
      </li>
    );
  }
  if (pathname !== '/audio-guide') {
    // "내 주변 오디오 가이드" — 한국관광공사 Odii API 기반. 관광지 해설/이야기 오디오 재생.
    navItems.push(
      <li key="audio-guide">
        <Link href="/audio-guide?nearby=true" className="app-chip app-chip-secondary" onClick={closeMenu}>
          {t('nav.nearbyAudioGuide', '내 주변 오디오 가이드')}
        </Link>
      </li>
    );
  }
  if (pathname !== '/support') {
    navItems.push(
      <li key="support">
        <Link href="/support" className="app-chip app-chip-secondary" onClick={closeMenu}>{t('nav.support')}</Link>
      </li>
    );
  }

  if (!isLoggedIn || isAuthPage) {
    if (pathname !== '/login') {
      navItems.push(
        <li key="login"><Link href="/login" className="app-chip app-chip-secondary" onClick={closeMenu}>{t('nav.login')}</Link></li>
      );
    }
    if (pathname !== '/signup') {
      navItems.push(
        <li key="signup"><Link href="/signup" className="app-chip app-chip-primary" onClick={closeMenu}>{t('nav.signup')}</Link></li>
      );
    }
  } else {
    navItems.push(
      <li key="account"><Link href="/account" className="app-chip app-chip-secondary" onClick={closeMenu}>{t('nav.accountSettings')}</Link></li>
    );
  }

  // 사장님 링크는 adminToken이 존재할 때만 노출 (admin/3819 로그인 후)
  if (isAdmin) {
    navItems.unshift(
      <li key="owner"><Link href="/admin" className="app-chip app-chip-owner" onClick={closeMenu}>{t('nav.owner')}</Link></li>
    );
  }

  if (pathname === '/') {
    return (
      <div className="app-nav-actions app-nav-actions--landing">
        <Link
          href="/admin"
          className="app-chip app-chip-landing-owner"
          aria-label={t('nav.owner')}
        >
          <Crown size={14} strokeWidth={2.5} />
          <span>{t('nav.owner')}</span>
        </Link>
      </div>
    );
  }

  return (
    <div className="app-nav-actions">
      {isDashboardRoute ? <DashboardWeatherNavGlyph /> : null}
      <button
        ref={hamburgerRef}
        className="app-hamburger"
        onClick={() => setMenuOpen(!menuOpen)}
        aria-expanded={menuOpen}
        aria-label={t('nav.menu')}
      >
        <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 12L20 12" className={`app-hamburger-svg-top ${menuOpen ? 'open' : ''}`} />
          <path d="M4 12H20" className={`app-hamburger-svg-mid ${menuOpen ? 'open' : ''}`} />
          <path d="M4 12H20" className={`app-hamburger-svg-bot ${menuOpen ? 'open' : ''}`} />
        </svg>
      </button>
      {menuOpen && (
        <>
          <div className="app-menu-overlay" onClick={closeMenu} />
          <div ref={menuRef} className="app-nav-mobile-panel">
            <ul className="app-nav-list app-nav-mobile">
              {navItems}
              <li key="lang"><LanguageToggle /></li>
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
