import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from './auth';

export function AuthCallbackPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { setSessionFromToken } = useAuth();

  useEffect(() => {
    const token = params.get('token');
    const error = params.get('error');

    if (error) {
      navigate(`/login?error=${encodeURIComponent(error)}`, { replace: true });
      return;
    }

    if (!token) {
      navigate('/login', { replace: true });
      return;
    }

    void setSessionFromToken(token).then(() => {
      navigate('/dashboard', { replace: true });
    }).catch(() => {
      navigate('/login?error=sign_in_failed', { replace: true });
    });
  }, [navigate, params, setSessionFromToken]);

  return <div className="page center">Signing you in...</div>;
}
