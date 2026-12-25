import { useCallback, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthContext.jsx';
import { DemoBanner, Logo } from '../components/ui.jsx';
import { useAsync } from '../hooks/useAsync.js';
import { api } from '../services/api.js';
import { usePushMessages } from '../features/push/push.js';
import { PushStrip } from '../features/push/PushCard.jsx';
import { StopCards } from '../features/push/StopCard.jsx';
import { RateCustomerModal, RatingReminder } from '../features/ratings/CourierRating.jsx';

export function CourierLayout() {
  const { user, logout, mockMode } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // Refresh the unread counter whenever the courier navigates.
  const { data, reload } = useAsync(() => api.get('/auth/notifications'), [location.pathname]);
  const unread = data?.unread || 0;
  const refresh = useCallback(() => reload({ silent: true }), [reload]);
  usePushMessages(navigate, refresh);
  // Feature 3: the customer he still has to rate, and a piece of advice for the orders page.
  const rating = useAsync(() => api.get('/courier/rating'), [location.pathname]);
  const pending = rating.data?.pending || null;
  const [rateOpen, setRateOpen] = useState(false);
  // A page calls this right after a report: the rating opens by itself if one is due.
  const askRating = async () => {
    const res = await rating.reload({ silent: true });
    if (res?.pending) setRateOpen(true);
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="courier-shell">
      <header className="courier-header">
        <Logo size={60} />
        <div className="courier-header__who">
          <strong>{user?.name}</strong>
          <span className="muted">مندوب توصيل</span>
        </div>
        <button type="button" className="btn btn--ghost btn--sm" onClick={handleLogout}>
          خروج
        </button>
      </header>
      {location.pathname !== '/courier/notifications' && <PushStrip user={user} to="/courier/notifications" />}
      {mockMode && <DemoBanner />}
      <main className="courier-content" id="main">
        <StopCards stops={(data?.must || []).filter((n) => n.type === 'courier_stop')} onSeen={refresh} />
        {/* Phase 4: the orders page and the order itself show the edit with its button. */}
        {!/^\/courier(\/orders\/.*)?\/?$/.test(location.pathname) && (data?.must || []).filter((n) => n.type === 'courier_edit').map((n) => (
          <section key={n._id} className="edit-card" role="alert"><h2>{n.message}</h2><Link className="btn btn--primary btn--block" to={n.url || '/courier'}>شوف التعديل</Link></section>
        ))}
        <RatingReminder pending={pending} onOpen={() => setRateOpen(true)} />
        <Outlet context={{ askRating, tip: rating.data?.tip || null, refreshNotices: refresh }} />
      </main>
      {rateOpen && pending && (
        <RateCustomerModal
          key={pending.id}
          pending={pending}
          onClose={() => setRateOpen(false)}
          onSaved={() => { setRateOpen(false); rating.reload({ silent: true }); }}
        />
      )}
      <nav className="courier-nav" aria-label="قائمة المندوب">
        <NavLink to="/courier" end className={({ isActive }) => `courier-nav__link ${isActive ? 'is-active' : ''}`}>
          طلباتي
        </NavLink>
        <NavLink to="/courier/scan" className={({ isActive }) => `courier-nav__link ${isActive ? 'is-active' : ''}`}>
          استلام الطرود
        </NavLink>
        <NavLink to="/courier/cash" className={({ isActive }) => `courier-nav__link ${isActive ? 'is-active' : ''}`}>
          النقدية
        </NavLink>
        <NavLink to="/courier/notifications" className={({ isActive }) => `courier-nav__link ${isActive ? 'is-active' : ''}`}>
          الإشعارات
          {unread > 0 && <span className="courier-nav__count">{unread}</span>}
        </NavLink>
      </nav>
    </div>
  );
}
