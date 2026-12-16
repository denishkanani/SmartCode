import { useState, type FormEvent } from 'react';
import { ShieldCheck, Database, Terminal, FolderGit2 } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api';
import type { SmartCodeUser } from '../types/smartcode';

interface AuthScreenProps {
  hasUsers: boolean;
  onAuthenticated: (user: SmartCodeUser, token: string) => void;
}

export function AuthScreen({ hasUsers, onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'register' | 'login'>(hasUsers ? 'login' : 'register');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const endpoint = mode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const payload =
        mode === 'register'
          ? { name: name.trim(), email: email.trim(), password }
          : { email: email.trim(), password };
      const res = await apiRequest<{ user: SmartCodeUser; token: string }>(endpoint, {
        method: 'POST',
        body: payload,
      });
      setAuthToken(res.token);
      onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0F17] text-[#E6EDF7] flex items-center justify-center p-6">
      <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 border border-slate-800/80 bg-[#111827] rounded-xl overflow-hidden">
        {/* Left architectural overview */}
        <div className="lg:col-span-6 p-8 lg:p-10 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-slate-800/80 bg-[#0E1420]">
          <div>
            <div className="text-sm font-semibold tracking-tight text-[#3B82F6]">
              SmartCode Desktop Platform
            </div>
            <h1 className="mt-4 text-3xl font-bold tracking-tight text-white [text-wrap:balance]">
              Autonomous software development, grounded in your local workspace.
            </h1>
            <p className="mt-4 text-sm leading-relaxed text-slate-400">
              SmartCode keeps all project source code on your local computer while maintaining
              persistent SQLite project memory, automated pre-change backups, VS Code extension
              synchronization, and approval-gated terminal and GitHub workflows.
            </p>
          </div>

          <div className="mt-8 space-y-4 border-t border-slate-800/80 pt-6 text-sm">
            <div className="flex items-start gap-3">
              <Database className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
              <div>
                <div className="font-medium text-slate-200">Isolated SQLite Project Memory</div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Stored outside your project directory so repositories stay strictly clean.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <ShieldCheck className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
              <div>
                <div className="font-medium text-slate-200">Zero-API Local-First Security</div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Runs local specialized agents with zero external AI APIs, optional Manual ChatGPT Free copy/paste, GitHub OAuth 2.0, and local VS Code IPC.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Terminal className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
              <div>
                <div className="font-medium text-slate-200">Verified Execution & Recovery</div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Tasks stay unverified until real tests pass; destructive commands require explicit
                  approval.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <FolderGit2 className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
              <div>
                <div className="font-medium text-slate-200">Windows 10 & 11 Ready</div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Includes Electron desktop shell, PowerShell terminal adapter, and VS Code
                  extension.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Right authentication form */}
        <div className="lg:col-span-6 p-8 lg:p-10 flex flex-col justify-center">
          <div className="inline-flex self-start items-center gap-1 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg mb-5">
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                mode === 'register'
                  ? 'bg-[#1E293B] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Create Account
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                mode === 'login'
                  ? 'bg-[#1E293B] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Sign In
            </button>
          </div>

          <h2 className="text-xl font-semibold text-white tracking-tight">
            {mode === 'register' ? 'Create SmartCode Account' : 'Sign In to SmartCode'}
          </h2>

          <p className="mt-2 text-xs text-slate-400">
            {mode === 'register'
              ? 'Your account is stored locally in SmartCode SQLite with scrypt password hashing.'
              : 'Authenticate to unlock your local workspaces, SQLite project memory, and terminal agent.'}
          </p>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            {mode === 'register' && (
              <div>
                <label htmlFor="auth-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Full Name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="w-full px-3.5 py-2.5 text-sm bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300 mb-1.5">
                Email Address
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="developer@company.com"
                className="w-full px-3.5 py-2.5 text-sm bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300 mb-1.5">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="w-full px-3.5 py-2.5 text-sm bg-[#0B0F17] border border-slate-700/80 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#3B82F6]"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="p-3 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded-lg"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
            >
              {submitting
                ? mode === 'register'
                  ? 'Creating Account...'
                  : 'Signing In...'
                : mode === 'register'
                  ? 'Create SmartCode Account'
                  : 'Sign In to Workspace'}
            </button>
          </form>

          <p className="mt-6 text-xs text-slate-500 leading-relaxed">
            Session tokens are kept strictly in application memory and verified server-side.
            GitHub OAuth, VS Code bridge, and Multi-Agent Studio tools are configured inside the
            workspace after sign-in with zero paid AI API dependencies.
          </p>
        </div>
      </div>
    </div>
  );
}
