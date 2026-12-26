import { useState } from 'react';

export const call = async (url, method = 'GET', body, { signal, timeoutMs=8000 } = {}) => {
  const timeout = AbortSignal.timeout(timeoutMs);
  const r = await fetch(url, { method, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(Error(data?.error ?? r.status), { status: r.status });
  return data;
};
const values = e => { e.preventDefault(); return Object.fromEntries(new FormData(e.target)); };

export function Login({ onLogin }) {
  const [error, setError] = useState('');
  const submit = e => call('/api/auth/login', 'POST', values(e)).then(onLogin)
    .catch(x => setError(x.status === 429 ? 'Thử sai quá nhiều, đợi 15 phút' : x.status === 401 || x.status === 400 ? 'Sai tài khoản hoặc mật khẩu' : 'Không kết nối được máy chủ'));
  return (
    <main>
      <h1>Đăng nhập</h1>
      <form onSubmit={submit}>
        <input name="username" placeholder="Tài khoản" autoComplete="username" required />
        <input name="password" type="password" placeholder="Mật khẩu" autoComplete="current-password" required />
        <button>Đăng nhập</button>
      </form>
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
