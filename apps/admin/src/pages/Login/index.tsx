import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { EyeInvisibleOutlined, EyeOutlined } from '@ant-design/icons';
import { useAuthStore } from '../../stores/auth-store';
import { getDefaultAdminRoute } from '../../config/permissions';
import './login.css';

export default function LoginPage() {
  const { login, user } = useAuthStore();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  if (user) {
    return <Navigate to={getDefaultAdminRoute(user.resolvedPermissions)} replace />;
  }

  const onFinish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    if (!email.trim()) {
      setError('请输入邮箱');
      return;
    }
    if (!password) {
      setError('请输入密码');
      return;
    }

    setLoading(true);
    try {
      const nextUser = await login(email.trim(), password);
      navigate(getDefaultAdminRoute(nextUser.resolvedPermissions), { replace: true });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="admin-auth-shell admin-auth-canvas">
      <svg className="admin-auth-kite-field" viewBox="-92 -92 184 184" aria-hidden="true">
        <defs>
          <path id="admin-auth-kite-sail" d="M0 0C10-40 58-58 80-8C50-18 16-5 0 0Z" />
          <path id="admin-auth-kite-fold" d="M0 0C8-44 28-40 38-8C22-14 8-4 0 0Z" />
        </defs>
        <g transform="rotate(45) translate(7 0)">
          <use href="#admin-auth-kite-sail" fill="#2EC6D6" />
          <use href="#admin-auth-kite-fold" fill="#1B365D" fillOpacity="0.16" />
        </g>
        <g transform="rotate(135) translate(7 0)">
          <use href="#admin-auth-kite-sail" fill="#E89B3C" />
          <use href="#admin-auth-kite-fold" fill="#1B365D" fillOpacity="0.16" />
        </g>
        <g transform="rotate(225) translate(7 0)">
          <use href="#admin-auth-kite-sail" fill="#2A9B8F" />
          <use href="#admin-auth-kite-fold" fill="#1B365D" fillOpacity="0.16" />
        </g>
        <g transform="rotate(315) translate(7 0)">
          <use href="#admin-auth-kite-sail" fill="#1B365D" />
          <use href="#admin-auth-kite-fold" fill="#F4F7F2" fillOpacity="0.18" />
        </g>
      </svg>

      <header className="admin-auth-header">
        <a href="https://istsoft.com" aria-label="STSoft">
          <img src="/stsoft-logo-full.svg" alt="STSoft" />
        </a>
      </header>

      <main className="admin-auth-scroll">
        <section className="admin-auth-panel">
          <nav className="admin-auth-tabs">
            <span className="admin-auth-tab" aria-current="page">
              登录
            </span>
          </nav>

          <div className="admin-auth-body">
            <h1>石棠 · 管理后台</h1>
            <p className="admin-auth-desc">管理员登录</p>

            {error ? (
              <div className="admin-auth-error" role="alert">
                {error}
              </div>
            ) : null}

            <form className="admin-auth-form" onSubmit={onFinish} noValidate>
              <div className="admin-auth-field">
                <label htmlFor="admin-login-email">邮箱</label>
                <input
                  id="admin-login-email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="admin@example.com"
                  autoComplete="username"
                />
              </div>

              <div className="admin-auth-field">
                <label htmlFor="admin-login-password">密码</label>
                <div className="admin-auth-password">
                  <input
                    id="admin-login-password"
                    type={passwordVisible ? 'text' : 'password'}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="输入密码"
                    autoComplete="current-password"
                  />
                  <button
                    type="button"
                    className="admin-auth-eye"
                    onClick={() => setPasswordVisible((visible) => !visible)}
                    aria-label={passwordVisible ? '隐藏密码' : '显示密码'}
                  >
                    {passwordVisible ? <EyeOutlined /> : <EyeInvisibleOutlined />}
                  </button>
                </div>
              </div>

              <button className="admin-auth-submit" type="submit" disabled={loading}>
                {loading ? '登录中…' : '登录'}
              </button>
            </form>
          </div>
        </section>
      </main>
    </div>
  );
}
