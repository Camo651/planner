import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from './auth';

export function LoginPage() {
  const [params] = useSearchParams();
  const error = params.get('error');

  return (
    <div className="page center">
      <div className="card">
        <h1>Planner</h1>
        <p className="muted">Sync Linear, Microsoft To Do, and Google Calendar intelligently.</p>
        {error ? <p className="error">{decodeURIComponent(error.replace(/_/g, ' '))}</p> : null}
        <a className="button google-signin" href="/api/auth/google">
          Continue with Google
        </a>
        <p className="muted small">Accounts are created with your Google sign-in.</p>
      </div>
    </div>
  );
}

export function DashboardPage() {
  const { user, logout } = useAuth();
  return (
    <div className="page">
      <header className="header">
        <div>
          <h1>Planner</h1>
          <p className="muted">{user?.email}</p>
        </div>
        <nav>
          <Link to="/connections">Connections</Link>
          <Link to="/audit">Audit log</Link>
          <button type="button" onClick={logout}>
            Sign out
          </button>
        </nav>
      </header>
      <main className="card">
        <h2>Welcome</h2>
        <p>
          Connect your apps and Planner will keep tasks and calendar blocks in sync automatically.
        </p>
        <Link className="button" to="/connections">
          Manage connections
        </Link>
      </main>
    </div>
  );
}
