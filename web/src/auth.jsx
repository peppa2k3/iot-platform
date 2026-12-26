import { useEffect, useState } from 'react';

export const call = async (url, method = 'GET', body, { signal } = {}) => {
  const timeout = AbortSignal.timeout(8000);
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

export function Users({ me }) {
  const [users, setUsers] = useState([]);
  const [error, setError] = useState('');
  const load = () => call('/api/users').then(setUsers).catch(e => setError(e.message));
  useEffect(() => { load(); }, []);
  const run = p => p.then(() => { setError(''); load(); }).catch(e => setError(e.message));
  const roles = ['viewer', 'operator', 'admin'].map(r => <option key={r}>{r}</option>);
  return (
    <details>
      <summary>Quản lý người dùng</summary>
      <ul>{users.map(u => (
        <li key={u.username}>{u.username}{' '}
          <select value={u.role} disabled={u.username === me.username} onChange={e => run(call(`/api/users/${u.username}`, 'PATCH', { role: e.target.value }))}>{roles}</select>
          <button disabled={u.username === me.username} onClick={() => run(call(`/api/users/${u.username}`, 'PATCH', { active: !u.active }))}>{u.active ? 'Khóa' : 'Mở khóa'}</button>
        </li>
      ))}</ul>
      <form onSubmit={e => { const f = e.target; run(call('/api/users', 'POST', values(e)).then(() => f.reset())); }}>
        <input name="username" placeholder="Tài khoản mới" required />
        <input name="password" type="password" placeholder="Mật khẩu (từ 10 ký tự)" minLength="10" autoComplete="new-password" required />
        <select name="role">{roles}</select>
        <button>Thêm người dùng</button>
      </form>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
