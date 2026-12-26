import { createRoot } from 'react-dom/client';
import { useCallback, useEffect, useState } from 'react';
import { Login, call } from './auth.jsx';
import { App } from './dashboard.jsx';
import './style.css';

function Root() {
  const [me, setMe] = useState();
  const logout = useCallback(() => setMe(null), []);
  useEffect(() => {
    const controller = new AbortController();
    call('/api/auth/me', 'GET', undefined, { signal: controller.signal }).then(setMe)
      .catch(() => { if (!controller.signal.aborted) setMe(null); });
    return () => controller.abort();
  }, []);
  if (me === undefined) return <main><p>Đang tải…</p></main>;
  return me ? <App me={me} onLogout={logout} /> : <Login onLogin={setMe} />;
}
createRoot(document.getElementById('root')).render(<Root />);
