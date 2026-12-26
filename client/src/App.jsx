import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './features/auth/AuthContext.jsx';
import { RequireRole, homeFor } from './features/auth/RequireRole.jsx';
import { RequireSection } from './features/auth/RequireSection.jsx';
import { firstAllowedPage, usePermissions } from './features/auth/permissions.js';
import { LoadingState } from './components/States.jsx';
import { AdminLayout } from './layouts/AdminLayout.jsx';
import { CourierLayout } from './layouts/CourierLayout.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { ChangePasswordPage } from './pages/ChangePasswordPage.jsx';
import { NotFoundPage } from './pages/NotFoundPage.jsx';
import { OverviewPage } from './pages/admin/OverviewPage.jsx';
import { OrdersPage } from './pages/admin/OrdersPage.jsx';
import { OrderDetailPage } from './pages/admin/OrderDetailPage.jsx';
import { ReviewsPage } from './pages/admin/ReviewsPage.jsx';
import { ReviewDetailPage } from './pages/admin/ReviewDetailPage.jsx';
import { CouriersPage } from './pages/admin/CouriersPage.jsx';
import { CourierDetailPage } from './pages/admin/CourierDetailPage.jsx';
import { CashPage } from './pages/admin/CashPage.jsx';
import { RatingsPage } from './pages/admin/RatingsPage.jsx';
import { ExchangesPage } from './pages/admin/ExchangesPage.jsx';
import { ExchangeRequestPage } from './pages/admin/ExchangeRequestPage.jsx';
import { ExchangeDetailPage } from './pages/admin/ExchangeDetailPage.jsx';
import { SyncPage } from './pages/admin/SyncPage.jsx';
import { ReturnsPage } from './pages/admin/ReturnsPage.jsx';
import { CustomersPage } from './pages/admin/CustomersPage.jsx';
import { CustomerDetailPage } from './pages/admin/CustomerDetailPage.jsx';
import { ComplaintsPage } from './pages/admin/ComplaintsPage.jsx';
import { ComplaintDetailPage } from './pages/admin/ComplaintDetailPage.jsx';
import { FinancePage } from './pages/admin/FinancePage.jsx';
import { LabelsPage } from './pages/admin/LabelsPage.jsx';
import { AbandonedCartsPage } from './pages/admin/AbandonedCartsPage.jsx';
import { MissedOrdersPage } from './pages/admin/MissedOrdersPage.jsx';
import { PageTimePage } from './pages/admin/PageTimePage.jsx';
import { FoundersPage } from './pages/admin/FoundersPage.jsx';
import { CouponsPage } from './pages/admin/CouponsPage.jsx';
import { SiteSettingsPage } from './pages/admin/SiteSettingsPage.jsx';
import { SizeGuidePage } from './pages/admin/SizeGuidePage.jsx';
import { ProductEditPage } from './pages/admin/ProductEditPage.jsx';
import { ProductNewPage } from './pages/admin/ProductNewPage.jsx';
import { ProductsPage } from './pages/admin/ProductsPage.jsx';
import { StockPage } from './pages/admin/StockPage.jsx';
import { StockMovesPage } from './pages/admin/StockMovesPage.jsx';
import { DailySummaryPage } from './pages/admin/DailySummaryPage.jsx';
import { NotificationsPage } from './pages/admin/NotificationsPage.jsx';
import { SecurityPage } from './pages/admin/SecurityPage.jsx';
import { StaffPage } from './pages/admin/StaffPage.jsx';
import { StaffDetailPage } from './pages/admin/StaffDetailPage.jsx';
import { ActivityPage } from './pages/admin/ActivityPage.jsx';
import { TicketsPage } from './pages/admin/TicketsPage.jsx';
import { TicketDetailPage } from './pages/admin/TicketDetailPage.jsx';
import { TicketStoragePage } from './pages/admin/TicketStoragePage.jsx';
import { InvitePage } from './pages/InvitePage.jsx';
import { ColleaguePrompt } from './features/orders/ColleaguePrompt.jsx';
import { NewOrderPage } from './pages/admin/NewOrderPage.jsx';
import { ShippingFeesPage } from './pages/admin/ShippingFeesPage.jsx';
import { OrderTagsPage } from './pages/admin/OrderTagsPage.jsx';
import { StepUpPrompt } from './features/auth/StepUpPrompt.jsx';
import { CourierOrdersPage } from './pages/courier/CourierOrdersPage.jsx';
import { CourierOrderPage } from './pages/courier/CourierOrderPage.jsx';
import { CourierCashPage } from './pages/courier/CourierCashPage.jsx';
import { CourierNotificationsPage } from './pages/courier/CourierNotificationsPage.jsx';
import { CourierExchangePage } from './pages/courier/CourierExchangePage.jsx';
import { CourierScanPage } from './pages/courier/CourierScanPage.jsx';

function Home() {
  const { user, status } = useAuth();
  if (status === 'loading') return <LoadingState full />;
  return <Navigate to={homeFor(user)} replace />;
}

const guard = (section, page) => <RequireSection section={section}>{page}</RequireSection>;

/** The admin landing page: the dashboard, or the first page a moderator may open. */
function AdminHome() {
  const perms = usePermissions();
  if (perms.can('dashboard')) return <OverviewPage />;
  // A moderator with no section at all still has the tickets.
  return <Navigate to={firstAllowedPage(perms) || '/admin/tickets'} replace />;
}

export function App() {
  return (
    <>
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/invite" element={<InvitePage />} />
      <Route
        path="/change-password"
        element={
          <RequireRole>
            <ChangePasswordPage />
          </RequireRole>
        }
      />
      <Route
        path="/admin"
        element={
          <RequireRole role="staff">
            <AdminLayout />
          </RequireRole>
        }
      >
        <Route index element={<AdminHome />} />
        <Route path="orders" element={guard('orders', <OrdersPage />)} />
        <Route path="orders/new" element={guard('orders', <NewOrderPage />)} />
        <Route path="orders/:id" element={guard('orders', <OrderDetailPage />)} />
        <Route path="reviews" element={guard('reviews', <ReviewsPage />)} />
        <Route path="reviews/:id" element={guard('reviews', <ReviewDetailPage />)} />
        <Route path="couriers" element={guard('couriers', <CouriersPage />)} />
        <Route path="couriers/:id" element={guard('couriers', <CourierDetailPage />)} />
        <Route path="ratings" element={guard('couriers', <RatingsPage />)} />
        <Route path="cash" element={guard('cash', <CashPage />)} />
        <Route path="sync" element={guard('sync', <SyncPage />)} />
        <Route path="returns" element={guard('warehouse', <ReturnsPage />)} />
        <Route path="exchanges" element={guard('orders', <ExchangesPage />)} />
        <Route path="exchanges/requests/:id" element={guard('orders', <ExchangeRequestPage />)} />
        <Route path="exchanges/:id" element={guard(['orders', 'warehouse', 'reviews'], <ExchangeDetailPage />)} />
        <Route path="customers" element={guard('customers', <CustomersPage />)} />
        <Route path="customers/:key" element={guard('customers', <CustomerDetailPage />)} />
        <Route path="complaints" element={guard('complaints', <ComplaintsPage />)} />
        <Route path="complaints/:id" element={guard('complaints', <ComplaintDetailPage />)} />
        <Route path="finance" element={guard('finance', <FinancePage />)} />
        <Route path="labels" element={guard('warehouse', <LabelsPage />)} />
        <Route path="abandoned-carts" element={guard('storefront', <AbandonedCartsPage />)} />
        <Route path="missed-orders" element={guard('missedOrders', <MissedOrdersPage />)} />
        <Route path="page-time" element={guard('storefront', <PageTimePage />)} />
        <Route path="founders" element={guard('founders', <FoundersPage />)} />
        <Route path="coupons" element={guard('coupons', <CouponsPage />)} />
        <Route path="site-settings" element={guard('siteSettings', <SiteSettingsPage />)} />
        <Route path="size-guide" element={guard('siteSettings', <SizeGuidePage />)} />
        <Route path="tickets" element={<TicketsPage />} />
        <Route path="tickets/storage" element={<TicketStoragePage />} />
        <Route path="tickets/:id" element={<TicketDetailPage />} />
        <Route path="shipping-fees" element={<ShippingFeesPage />} />
        <Route path="order-tags" element={<OrderTagsPage />} />
        <Route path="products" element={guard('products', <ProductsPage />)} />
        <Route path="products/new" element={guard('products', <ProductNewPage />)} />
        <Route path="products/:id" element={guard('products', <ProductEditPage />)} />
        <Route path="stock" element={guard('products', <StockPage />)} />
        <Route path="stock-moves" element={guard('products', <StockMovesPage />)} />
        <Route path="summary" element={<DailySummaryPage />} />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="security" element={<SecurityPage />} />
        <Route path="staff" element={<StaffPage />} />
        <Route path="staff/:id" element={<StaffDetailPage />} />
        <Route path="activity" element={<ActivityPage />} />
      </Route>
      <Route
        path="/courier"
        element={
          <RequireRole role="courier">
            <CourierLayout />
          </RequireRole>
        }
      >
        <Route index element={<CourierOrdersPage />} />
        <Route path="orders/:id" element={<CourierOrderPage />} />
        <Route path="exchanges/:id" element={<CourierExchangePage />} />
        <Route path="scan" element={<CourierScanPage />} />
        <Route path="cash" element={<CourierCashPage />} />
        <Route path="notifications" element={<CourierNotificationsPage />} />
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
    <ColleaguePrompt />
    <StepUpPrompt />
    </>
  );
}
