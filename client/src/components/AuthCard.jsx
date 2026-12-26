import { Logo } from './ui.jsx';

/** The card of the pages outside the system: sign in, invite, change password. */
export function AuthCard({ title, logoSize = 150, onSubmit, children }) {
  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={onSubmit} noValidate>
        <div className="auth-card__brand">
          <Logo size={logoSize} />
        </div>
        <h1 className="auth-card__title">{title}</h1>
        {children}
      </form>
    </div>
  );
}
