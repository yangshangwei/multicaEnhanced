import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import { createAuthStore, registerAuthStore } from "@multica/core/auth";
import { ApiClient, ApiError, setApiInstance } from "@multica/core/api";
import { configStore } from "@multica/core/config";
import type { User } from "@multica/core/types";
const EMPTY_USER = {onboarded_at:null} as User;
import en from "../locales/en/auth.json";
import zh from "../locales/zh-Hans/auth.json";
import type { LoginCredentialAdapter, LoginCredentialLoadResult } from "./login-credential-adapter";
import { PasswordForm } from "./password-form";

afterEach(() => {
  configStore.setState(configStore.getInitialState());
});

describe('password form', () => {
  it('keeps the restricted session and displays a failed sign-out without an unhandled rejection', async () => {
    const api = new ApiClient('http://localhost');
    const logout = vi.spyOn(api, 'logout').mockRejectedValueOnce(new Error('private network detail')).mockResolvedValueOnce(undefined);
    const onLogout = vi.fn();
    const store = createAuthStore({ api, cookieAuth: true, onLogout, storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } });
    store.setState({ user: { ...EMPTY_USER, id: 'u1', name: 'Alice' }, status: 'password_change_required', isLoading: false });
    setApiInstance(api); registerAuthStore(store);
    render(<I18nProvider locale="en" resources={{ en: { auth: en } }}><QueryClientProvider client={new QueryClient()}><PasswordForm mode="change" onSuccess={vi.fn()} /></QueryClientProvider></I18nProvider>);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByText(en.password.request_failed);
    expect(store.getState().status).toBe('password_change_required');
    expect(onLogout).not.toHaveBeenCalled();
    expect(screen.queryByText('private network detail')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(onLogout).toHaveBeenCalledOnce());
    expect(logout).toHaveBeenCalledTimes(2);
    expect(store.getState().status).toBe('unauthenticated');
  });

  it('keeps deployment context separate from the sign-in action and creation guidance', async () => {
    const api = new ApiClient('http://localhost');
    const login = vi.spyOn(api, 'passwordLogin').mockResolvedValue({token: 'session', user: {...EMPTY_USER, id: 'u1'}});
    vi.spyOn(api, 'listWorkspaces').mockResolvedValue([]);
    setApiInstance(api);
    registerAuthStore(createAuthStore({api, storage: {getItem: () => null, setItem: vi.fn(), removeItem: vi.fn()}}));
    configStore.getState().setAuthConfig({allowSignup: true, passwordSignupAvailable: true});
    const done = vi.fn();
    render(<I18nProvider locale="zh-Hans" resources={{'zh-Hans': {auth: zh}}}><QueryClientProvider client={new QueryClient()}><PasswordForm title="登录 intranet.example.com" description="使用你在该部署上的账号登录。" onSuccess={done}/></QueryClientProvider></I18nProvider>);
    const user = userEvent.setup();

    expect(screen.getByRole('heading', {level: 1, name: '登录 intranet.example.com'})).toBeInTheDocument();
    expect(screen.getByText('使用你在该部署上的账号登录。')).toBeInTheDocument();
    expect(screen.getByLabelText('用户名')).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(zh.password.username_help)).not.toBeInTheDocument();
    expect(screen.getByRole('button', {name: '登录'})).toBeInTheDocument();

    await user.click(screen.getByRole('button', {name: '创建账号'}));
    expect(screen.getByRole('heading', {level: 1, name: '创建账号'})).toBeInTheDocument();
    expect(screen.getByLabelText('用户名')).toHaveAccessibleDescription(zh.password.username_help);
    expect(screen.queryByText('使用你在该部署上的账号登录。')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: '已有账号，返回登录'}));
    expect(screen.getByRole('heading', {level: 1, name: '登录 intranet.example.com'})).toBeInTheDocument();
    expect(screen.queryByText(zh.password.username_help)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('用户名'), '0011052');
    await user.type(screen.getByLabelText('密码'), 'secret123{Enter}');
    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(login).toHaveBeenCalledExactlyOnceWith('0011052', 'secret123');
  });

  it('registers with matching passwords, supports visibility, and preserves onboarding', async () => {
    const api = new ApiClient('http://localhost');
    const register = vi.spyOn(api,'registerPassword').mockResolvedValue({token:'session',user:{...EMPTY_USER,id:'u1'}});
    vi.spyOn(api,'listWorkspaces').mockResolvedValue([]);
    setApiInstance(api);
    const store = createAuthStore({api,storage:{getItem:()=>null,setItem:vi.fn(),removeItem:vi.fn()}});
    registerAuthStore(store);
    configStore.getState().setAuthConfig({allowSignup:true,passwordSignupAvailable:true});
    const done = vi.fn();
    render(<I18nProvider locale="en" resources={{en:{auth:en}}}><QueryClientProvider client={new QueryClient()}><PasswordForm onSuccess={done}/></QueryClientProvider></I18nProvider>);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button',{name:'Create account'}));
    expect(screen.getByLabelText('Username')).toHaveAccessibleDescription(/employee ID.*numbers only/i);
    await user.type(screen.getByLabelText('Username'),'0011052');
    await user.type(screen.getByLabelText('Name'),'Alice');
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription('Use 6–128 characters. Spaces and pasting are supported.');
    await user.type(screen.getByLabelText('Password'),' abc123 ');
    await user.type(screen.getByLabelText('Confirm password'),' abc123 ');
    expect(screen.getByLabelText('Password').getAttribute('autocomplete')).toBe('new-password');
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute('type', 'password');
    const passwordToggle = screen.getByRole('button', {name: 'Show password', description: 'Password'});
    const confirmationToggle = screen.getByRole('button', {name: 'Show password', description: 'Confirm password'});
    expect(passwordToggle).toHaveAttribute('aria-controls', 'password-value');
    expect(confirmationToggle).toHaveAttribute('aria-controls', 'password-confirm');
    await user.click(passwordToggle);
    expect(screen.getByLabelText('Password').getAttribute('type')).toBe('text');
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute('type', 'password');
    await user.click(screen.getByLabelText('Confirm password'));
    await user.tab();
    expect(confirmationToggle).toHaveFocus();
    await user.keyboard(' ');
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute('type', 'text');
    expect(confirmationToggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', {name: 'Hide password', description: 'Password'}));
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute('type', 'text');
    await user.click(screen.getByRole('button', {name: 'Hide password', description: 'Confirm password'}));
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute('type', 'password');
    expect(register).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button',{name:'Register and get started'}));
    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(register).toHaveBeenCalledExactlyOnceWith('0011052',' abc123 ','Alice');
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByLabelText('Confirm password')).toHaveValue('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(store.getState().user?.onboarded_at).toBeNull();
  });

  it('requires password confirmation before registering', async () => {
    const api = new ApiClient('http://localhost');
    const register = vi.spyOn(api, 'registerPassword').mockResolvedValue({token: 'session', user: {...EMPTY_USER, id: 'u1'}});
    setApiInstance(api);
    registerAuthStore(createAuthStore({api, storage: {getItem: () => null, setItem: vi.fn(), removeItem: vi.fn()}}));
    configStore.getState().setAuthConfig({allowSignup: true, passwordSignupAvailable: true});
    const done = vi.fn();
    render(<I18nProvider locale="en" resources={{en: {auth: en}}}><QueryClientProvider client={new QueryClient()}><PasswordForm onSuccess={done}/></QueryClientProvider></I18nProvider>);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: 'Create account'}));
    await user.type(screen.getByLabelText('Username'), '11052');
    await user.type(screen.getByLabelText('Name'), 'Alice');
    await user.type(screen.getByLabelText('Password'), 'abc123');
    expect(screen.getByLabelText('Confirm password')).toBeRequired();
    await user.click(screen.getByRole('button', {name: 'Register and get started'}));
    expect(screen.getByLabelText('Confirm password')).toBeInvalid();
    expect(register).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
  });

  it('blocks mismatches, rechecks either password, and clears the Chinese error when corrected', async () => {
    const api = new ApiClient('http://localhost');
    const register = vi.spyOn(api, 'registerPassword').mockResolvedValue({token: 'session', user: {...EMPTY_USER, id: 'u1'}});
    vi.spyOn(api, 'listWorkspaces').mockResolvedValue([]);
    setApiInstance(api);
    registerAuthStore(createAuthStore({api, storage: {getItem: () => null, setItem: vi.fn(), removeItem: vi.fn()}}));
    configStore.getState().setAuthConfig({allowSignup: true, passwordSignupAvailable: true});
    const done = vi.fn();
    render(<I18nProvider locale="zh-Hans" resources={{'zh-Hans': {auth: zh}}}><QueryClientProvider client={new QueryClient()}><PasswordForm onSuccess={done}/></QueryClientProvider></I18nProvider>);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: '创建账号'}));
    await user.type(screen.getByLabelText('用户名'), '11052');
    await user.type(screen.getByLabelText('姓名'), 'Test User');
    await user.type(screen.getByLabelText('密码'), ' abc123 ');
    const confirmation = screen.getByLabelText('确认密码');
    await user.type(confirmation, 'abc123');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(confirmation).not.toHaveAccessibleDescription();
    expect(confirmation).not.toHaveAttribute('aria-invalid', 'true');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('两次输入的密码不一致，请重新输入。');
    expect(confirmation).toHaveAccessibleDescription('两次输入的密码不一致，请重新输入。');
    expect(confirmation).toHaveAttribute('aria-invalid', 'true');
    expect(confirmation).toHaveFocus();
    expect(register).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();

    await user.clear(confirmation);
    await user.type(confirmation, ' abc123 ');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(confirmation).not.toHaveAccessibleDescription();
    expect(confirmation).not.toHaveAttribute('aria-invalid', 'true');
    await user.type(screen.getByLabelText('密码'), '4');
    expect(screen.getByRole('alert')).toHaveTextContent('两次输入的密码不一致，请重新输入。');
    await user.click(screen.getByRole('button', {name: '注册并开始使用'}));
    expect(register).not.toHaveBeenCalled();
    expect(confirmation).toHaveFocus();
    await user.type(confirmation, '4');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: '注册并开始使用'}));
    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(register).toHaveBeenCalledExactlyOnceWith('11052', ' abc123 4', 'Test User');
  });

  it('clears confirmation and blur validation when switching back to registration', async () => {
    const api = new ApiClient('http://localhost');
    setApiInstance(api);
    registerAuthStore(createAuthStore({api, storage: {getItem: () => null, setItem: vi.fn(), removeItem: vi.fn()}}));
    configStore.getState().setAuthConfig({allowSignup: true, passwordSignupAvailable: true});
    render(<I18nProvider locale="en" resources={{en: {auth: en}}}><QueryClientProvider client={new QueryClient()}><PasswordForm onSuccess={vi.fn()}/></QueryClientProvider></I18nProvider>);
    const user = userEvent.setup();
    expect(screen.queryByLabelText('Confirm password')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Create account'}));
    await user.type(screen.getByLabelText('Password'), 'abc123');
    await user.type(screen.getByLabelText('Confirm password'), 'different');
    await user.tab();
    expect(screen.getByRole('alert')).toHaveTextContent('Passwords do not match. Please try again.');
    await user.click(screen.getByRole('button', {name: 'Show password', description: 'Password'}));
    await user.click(screen.getByRole('button', {name: 'Already have an account? Sign in'}));
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    expect(screen.queryByLabelText('Confirm password')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Create account'}));
    expect(screen.getByLabelText('Confirm password')).toHaveValue('');
    await user.type(screen.getByLabelText('Password'), 'abc123');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('toggles current and new passwords independently when changing a password', async () => {
    const api = new ApiClient('http://localhost');
    setApiInstance(api);
    registerAuthStore(createAuthStore({api, storage: {getItem: () => null, setItem: vi.fn(), removeItem: vi.fn()}}));
    render(<I18nProvider locale="en" resources={{en: {auth: en}}}><QueryClientProvider client={new QueryClient()}><PasswordForm mode="change" onSuccess={vi.fn()}/></QueryClientProvider></I18nProvider>);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Current password'), 'old123');
    await user.type(screen.getByLabelText('New password'), 'new123');
    await user.click(screen.getByRole('button', {name: 'Show password', description: 'Current password'}));
    expect(screen.getByLabelText('Current password')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('New password')).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', {name: 'Show password', description: 'New password'}));
    expect(screen.getByLabelText('New password')).toHaveAttribute('type', 'text');
    await user.click(screen.getByRole('button', {name: 'Hide password', description: 'Current password'}));
    expect(screen.getByLabelText('Current password')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('New password')).toHaveValue('new123');
  });

  it('preserves the restricted session and inputs when the temporary password is reused', async () => {
    const api = new ApiClient('http://localhost');
    const change = vi.spyOn(api, 'changePassword').mockRejectedValue(new ApiError('Choose a different password', 400, 'Bad Request', {code: 'password_unchanged'}));
    const list = vi.spyOn(api, 'listWorkspaces').mockResolvedValue([]);
    const issueToken = vi.spyOn(api, 'issueCliToken').mockResolvedValue({token: 'must not be issued'});
    const storage = {getItem: () => 'restricted-session', setItem: vi.fn(), removeItem: vi.fn()};
    api.setToken('restricted-session');
    setApiInstance(api);
    const store = createAuthStore({api, storage});
    const restrictedUser = {...EMPTY_USER, id: 'admin', requires_password_change: true};
    store.getState().setUser(restrictedUser);
    registerAuthStore(store);
    const done = vi.fn();
    const tokenObtained = vi.fn();
    render(<I18nProvider locale="zh-Hans" resources={{'zh-Hans': {auth: zh}}}><QueryClientProvider client={new QueryClient()}><PasswordForm mode="change" onSuccess={done} onTokenObtained={tokenObtained} cliCallback={{url: 'http://localhost/callback', state: 'pending'}}/></QueryClientProvider></I18nProvider>);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('当前密码'), ' temporary123 ');
    await user.type(screen.getByLabelText('新密码'), ' temporary123 ');
    await user.click(screen.getByRole('button', {name: '设置新密码'}));

    expect(await screen.findByRole('alert')).toHaveTextContent('请设置与临时密码不同的新密码。');
    expect(change).toHaveBeenCalledExactlyOnceWith(' temporary123 ', ' temporary123 ');
    expect(screen.getByLabelText('当前密码')).toHaveValue(' temporary123 ');
    expect(screen.getByLabelText('新密码')).toHaveValue(' temporary123 ');
    expect(store.getState()).toMatchObject({user: restrictedUser, status: 'password_change_required', expired: false});
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
    expect(tokenObtained).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    expect(issueToken).not.toHaveBeenCalled();
  });

  it('completes admin login without requesting workspaces', async () => {
    const api = new ApiClient('http://localhost');
    vi.spyOn(api, 'passwordLogin').mockResolvedValue({token: 'session', user: {...EMPTY_USER, id: 'admin'}});
    const list = vi.spyOn(api, 'listWorkspaces').mockRejectedValue(new Error('Workspace service unavailable'));
    setApiInstance(api);
    registerAuthStore(createAuthStore({api, storage: {getItem: () => null, setItem: vi.fn(), removeItem: vi.fn()}}));
    configStore.getState().setAuthConfig({allowSignup: false, passwordSignupAvailable: false});
    const done = vi.fn();
    render(<I18nProvider locale="en" resources={{en: {auth: en}}}><QueryClientProvider client={new QueryClient()}><PasswordForm skipWorkspaceBootstrap onSuccess={done}/></QueryClientProvider></I18nProvider>);
    const user = userEvent.setup();
    expect(screen.queryByLabelText('Confirm password')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Username'), 'admin');
    await user.type(screen.getByLabelText('Password'), 'secret123');
    await user.click(screen.getByRole('button', {name: 'Sign in'}));
    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(list).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid_username', 'username must contain 3–32 ASCII characters', '用户名需为 3–32 位英文字母、数字或下划线，支持纯数字。'],
    ['invalid_name', 'name must contain 1–80 characters', '姓名需为 1–80 个字符。'],
    ['invalid_password', 'password must contain 6–128 characters and at most 512 bytes', '密码需为 6–128 个字符，支持空格和粘贴。'],
    ['invalid_request', 'username must start with a letter and contain only letters, numbers or underscores', '此服务器仍使用旧的用户名规则，暂不支持数字或下划线开头。请联系部署维护人员更新服务器。'],
    ['signup_disabled', 'Registration is disabled', '此服务器暂未开放注册，请联系部署维护人员。'],
    ['auth_unavailable', 'Authentication service unavailable', '账号服务暂时不可用，请稍后再试。'],
    ['unknown_code', 'Internal server error', '暂时无法完成操作，请稍后重试。'],
  ])('localizes registration error %s in Chinese', async (code, message, expected) => {
    const api = new ApiClient('http://localhost');
    vi.spyOn(api, 'registerPassword').mockRejectedValue(new ApiError(message, 400, 'Bad Request', {code, error: message}));
    setApiInstance(api);
    registerAuthStore(createAuthStore({api, storage: {getItem: () => null, setItem: vi.fn(), removeItem: vi.fn()}}));
    configStore.getState().setAuthConfig({allowSignup: true, passwordSignupAvailable: true});
    const done = vi.fn();
    render(<I18nProvider locale="zh-Hans" resources={{'zh-Hans': {auth: zh}}}><QueryClientProvider client={new QueryClient()}><PasswordForm onSuccess={done}/></QueryClientProvider></I18nProvider>);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: '创建账号'}));
    await user.type(screen.getByLabelText('用户名'), '11052');
    await user.type(screen.getByLabelText('姓名'), 'Test User');
    await user.type(screen.getByLabelText('密码'), 'a long password');
    await user.type(screen.getByLabelText('确认密码'), 'a long password');
    await user.click(screen.getByRole('button', {name: '注册并开始使用'}));
    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.getByRole('alert')).not.toHaveTextContent(message);
    expect(done).not.toHaveBeenCalled();
  });

  // The detailed error matrix belongs in password-error.test.ts; keep DOM wiring here.
  it('shows the required and actual password lengths for an older backend response', async () => {
    const api = new ApiClient('http://localhost');
    const message = 'password must contain 12–128 characters and at most 512 bytes';
    vi.spyOn(api, 'registerPassword').mockRejectedValue(new ApiError(message, 400, 'Bad Request', {code: 'invalid_request', error: message}));
    setApiInstance(api);
    registerAuthStore(createAuthStore({api, storage: {getItem: () => null, setItem: vi.fn(), removeItem: vi.fn()}}));
    configStore.getState().setAuthConfig({allowSignup: true, passwordSignupAvailable: true});
    render(<I18nProvider locale="zh-Hans" resources={{'zh-Hans': {auth: zh}}}><QueryClientProvider client={new QueryClient()}><PasswordForm onSuccess={vi.fn()}/></QueryClientProvider></I18nProvider>);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: '创建账号'}));
    await user.type(screen.getByLabelText('用户名'), '11052');
    await user.type(screen.getByLabelText('姓名'), 'Test User');
    expect(screen.getByLabelText('密码')).toHaveAccessibleDescription('使用 6–128 个字符，支持空格和粘贴。');
    await user.type(screen.getByLabelText('密码'), 'short');
    await user.type(screen.getByLabelText('确认密码'), 'short');
    await user.click(screen.getByRole('button', {name: '注册并开始使用'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('密码至少需要 6 个字符，当前为 5 个。');
    expect(screen.getByLabelText('密码')).toHaveValue('short');
  });

  describe('remember credentials and session persistence', () => {
    function setupAuth(options?: { rememberMeSupported?: boolean }) {
      const api = new ApiClient('http://localhost');
      const login = vi
        .spyOn(api, 'passwordLogin')
        .mockResolvedValue({ token: 'session', user: { ...EMPTY_USER, id: 'u1', username: 'alice' } });
      const change = vi
        .spyOn(api, 'changePassword')
        .mockResolvedValue({ token: 'session-2', user: { ...EMPTY_USER, id: 'u1', username: 'alice' } });
      vi.spyOn(api, 'listWorkspaces').mockResolvedValue([]);
      setApiInstance(api);
      const store = createAuthStore({
        api,
        storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() },
      });
      registerAuthStore(store);
      configStore.getState().setAuthConfig({
        allowSignup: true,
        authMode: 'password',
        passwordAuthAvailable: true,
        passwordSignupAvailable: true,
        passwordRememberMeSupported: options?.rememberMeSupported ?? true,
      });
      return { api, login, change, store };
    }

    it('prefills desktop saved credentials with sentinel, locks visibility toggle, and resolves password only on submit', async () => {
      const { login } = setupAuth({ rememberMeSupported: true });
      const resolveSavedPassword = vi.fn().mockResolvedValue('decrypted-secret');
      const saveOnLogin = vi.fn().mockResolvedValue(undefined);
      const adapter: LoginCredentialAdapter = {
        kind: 'desktop_password',
        load: vi.fn().mockResolvedValue({
          canRememberPassword: true,
          saved: { username: 'alice', hasSavedPassword: true, remembered: true },
        }),
        resolveSavedPassword,
        saveOnLogin,
        clear: vi.fn().mockResolvedValue(undefined),
      };
      const done = vi.fn();
      const onTokenObtained = vi.fn();
      render(
        <I18nProvider locale="en" resources={{ en: { auth: en } }}>
          <QueryClientProvider client={new QueryClient()}>
            <PasswordForm onSuccess={done} onTokenObtained={onTokenObtained} credentialAdapter={adapter} />
          </QueryClientProvider>
        </I18nProvider>,
      );

      await waitFor(() => expect(screen.getByLabelText('Username')).toHaveValue('alice'));
      const passwordInput = screen.getByLabelText('Password') as HTMLInputElement;
      expect(passwordInput.value).toBe('\u2022'.repeat(12));
      expect(passwordInput.value).not.toContain('decrypted-secret');
      expect(resolveSavedPassword).not.toHaveBeenCalled();
      expect(screen.getByText(en.password.saved_badge)).toBeInTheDocument();
      const eyeToggle = screen.getByRole('button', { name: en.password.saved_password_hidden });
      expect(eyeToggle).toBeDisabled();
      expect(screen.getByRole('checkbox', { name: en.password.remember_password })).toBeChecked();

      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: en.password.login }));

      await waitFor(() => expect(done).toHaveBeenCalledOnce());
      expect(resolveSavedPassword).toHaveBeenCalledExactlyOnceWith('alice');
      expect(login).toHaveBeenCalledExactlyOnceWith('alice', 'decrypted-secret', { rememberMe: true });
      expect(saveOnLogin).toHaveBeenCalledExactlyOnceWith({
        username: 'alice',
        password: 'decrypted-secret',
        remember: true,
      });
      expect(onTokenObtained).toHaveBeenCalledExactlyOnceWith({ rememberMe: true });
    });

    it('omits rememberMe option when the connected server does not advertise password_remember_me_supported', async () => {
      const { login } = setupAuth({ rememberMeSupported: false });
      const adapter: LoginCredentialAdapter = {
        kind: 'web_session',
        load: vi.fn().mockResolvedValue({ canRememberPassword: false, saved: null }),
        saveOnLogin: vi.fn().mockResolvedValue(undefined),
        clear: vi.fn().mockResolvedValue(undefined),
      };
      const done = vi.fn();
      render(
        <I18nProvider locale="en" resources={{ en: { auth: en } }}>
          <QueryClientProvider client={new QueryClient()}>
            <PasswordForm onSuccess={done} credentialAdapter={adapter} />
          </QueryClientProvider>
        </I18nProvider>,
      );

      const user = userEvent.setup();
      await user.type(screen.getByLabelText('Username'), 'alice');
      await user.type(screen.getByLabelText('Password'), 'secret123');
      await user.click(screen.getByRole('button', { name: en.password.login }));

      await waitFor(() => expect(done).toHaveBeenCalledOnce());
      expect(login).toHaveBeenCalledExactlyOnceWith('alice', 'secret123');
      expect(login.mock.calls[0]).toHaveLength(2);
    });

    it('exits sentinel mode and unlocks eye toggle when password is edited or username changes', async () => {
      const { login } = setupAuth({ rememberMeSupported: true });
      const resolveSavedPassword = vi.fn().mockResolvedValue('old-secret');
      const adapter: LoginCredentialAdapter = {
        kind: 'desktop_password',
        load: vi.fn().mockResolvedValue({
          canRememberPassword: true,
          saved: { username: 'alice', hasSavedPassword: true, remembered: true },
        }),
        resolveSavedPassword,
        saveOnLogin: vi.fn().mockResolvedValue(undefined),
        clear: vi.fn().mockResolvedValue(undefined),
      };
      const done = vi.fn();
      render(
        <I18nProvider locale="en" resources={{ en: { auth: en } }}>
          <QueryClientProvider client={new QueryClient()}>
            <PasswordForm onSuccess={done} credentialAdapter={adapter} />
          </QueryClientProvider>
        </I18nProvider>,
      );

      await waitFor(() => expect(screen.getByText(en.password.saved_badge)).toBeInTheDocument());
      const user = userEvent.setup();

      // Changing username clears the sentinel password so credentials cannot mix across accounts.
      await user.type(screen.getByLabelText('Username'), '2');
      expect(screen.queryByText(en.password.saved_badge)).not.toBeInTheDocument();
      expect(screen.getByLabelText('Password')).toHaveValue('');
      const unlockedEye = screen.getByRole('button', { name: en.password.show, description: 'Password' });
      expect(unlockedEye).toBeEnabled();

      await user.type(screen.getByLabelText('Password'), 'manual999');
      await user.click(unlockedEye);
      expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
      await user.click(screen.getByRole('button', { name: en.password.login }));

      await waitFor(() => expect(done).toHaveBeenCalledOnce());
      expect(resolveSavedPassword).not.toHaveBeenCalled();
      expect(login).toHaveBeenCalledExactlyOnceWith('alice2', 'manual999', { rememberMe: true });
    });

    it('exits sentinel mode and strips bullets when the password field is edited directly, and never overwrites early typing', async () => {
      const { login } = setupAuth({ rememberMeSupported: true });
      let resolveLoad!: (value: LoginCredentialLoadResult) => void;
      const adapter: LoginCredentialAdapter = {
        kind: 'desktop_password',
        load: vi.fn(() => new Promise<LoginCredentialLoadResult>((resolve) => { resolveLoad = resolve; })),
        resolveSavedPassword: vi.fn().mockResolvedValue('should-not-resolve'),
        saveOnLogin: vi.fn().mockResolvedValue(undefined),
        clear: vi.fn().mockResolvedValue(undefined),
      };
      const done = vi.fn();
      render(
        <I18nProvider locale="en" resources={{ en: { auth: en } }}>
          <QueryClientProvider client={new QueryClient()}>
            <PasswordForm onSuccess={done} credentialAdapter={adapter} />
          </QueryClientProvider>
        </I18nProvider>,
      );

      const user = userEvent.setup();
      await user.type(screen.getByLabelText('Username'), 'typed_first');
      resolveLoad({
        canRememberPassword: true,
        saved: { username: 'saved_late', hasSavedPassword: true, remembered: true },
      });
      await waitFor(() =>
        expect(screen.getByRole('button', { name: en.password.clear_saved })).toBeInTheDocument(),
      );
      expect(screen.getByLabelText('Username')).toHaveValue('typed_first');
      expect(screen.getByLabelText('Password')).toHaveValue('');
      expect(screen.queryByText(en.password.saved_badge)).not.toBeInTheDocument();

      await user.type(screen.getByLabelText('Password'), 'fresh_pw');
      await user.click(screen.getByRole('button', { name: en.password.login }));
      await waitFor(() => expect(done).toHaveBeenCalledOnce());
      expect(login).toHaveBeenCalledExactlyOnceWith('typed_first', 'fresh_pw', { rememberMe: true });
    });

    it('clears saved credentials via Clear saved button and handles unchecking Remember password', async () => {
      const { login } = setupAuth({ rememberMeSupported: true });
      const clear = vi.fn().mockResolvedValue(undefined);
      const saveOnLogin = vi.fn().mockResolvedValue(undefined);
      const adapter: LoginCredentialAdapter = {
        kind: 'desktop_password',
        load: vi.fn().mockResolvedValue({
          canRememberPassword: true,
          saved: { username: 'alice', hasSavedPassword: true, remembered: true },
        }),
        resolveSavedPassword: vi.fn().mockResolvedValue('saved-secret'),
        saveOnLogin,
        clear,
      };
      const done = vi.fn();
      render(
        <I18nProvider locale="en" resources={{ en: { auth: en } }}>
          <QueryClientProvider client={new QueryClient()}>
            <PasswordForm onSuccess={done} credentialAdapter={adapter} />
          </QueryClientProvider>
        </I18nProvider>,
      );

      await waitFor(() => expect(screen.getByText(en.password.saved_badge)).toBeInTheDocument());
      const user = userEvent.setup();

      // Unchecking first displays the clear-on-login hint.
      const checkbox = screen.getByRole('checkbox', { name: en.password.remember_password });
      await user.click(checkbox);
      expect(checkbox).not.toBeChecked();
      expect(screen.getByText(en.password.clear_on_login_hint)).toBeInTheDocument();

      // Clicking Clear saved removes persisted credentials immediately.
      await user.click(screen.getByRole('button', { name: en.password.clear_saved }));
      await waitFor(() => expect(clear).toHaveBeenCalledOnce());
      expect(screen.getByRole('status')).toHaveTextContent(en.password.saved_cleared);
      expect(screen.getByLabelText('Password')).toHaveValue('');
      expect(screen.queryByRole('button', { name: en.password.clear_saved })).not.toBeInTheDocument();

      await user.type(screen.getByLabelText('Password'), 'fresh123');
      await user.click(screen.getByRole('button', { name: en.password.login }));
      await waitFor(() => expect(done).toHaveBeenCalledOnce());
      expect(login).toHaveBeenCalledExactlyOnceWith('alice', 'fresh123', { rememberMe: false });
      expect(saveOnLogin).toHaveBeenCalledExactlyOnceWith({
        username: 'alice',
        password: 'fresh123',
        remember: false,
      });
    });

    it('falls back to Remember username with warning when safeStorage is unavailable', async () => {
      setupAuth({ rememberMeSupported: true });
      const adapter: LoginCredentialAdapter = {
        kind: 'desktop_password',
        load: vi.fn().mockResolvedValue({
          canRememberPassword: false,
          saved: { username: 'alice', hasSavedPassword: false, remembered: true },
        }),
        saveOnLogin: vi.fn().mockResolvedValue(undefined),
        clear: vi.fn().mockResolvedValue(undefined),
      };
      render(
        <I18nProvider locale="en" resources={{ en: { auth: en } }}>
          <QueryClientProvider client={new QueryClient()}>
            <PasswordForm onSuccess={vi.fn()} credentialAdapter={adapter} />
          </QueryClientProvider>
        </I18nProvider>,
      );

      await waitFor(() =>
        expect(screen.getByRole('checkbox', { name: en.password.remember_username })).toBeChecked(),
      );
      expect(screen.getByText(en.password.safe_storage_unavailable_hint)).toBeInTheDocument();
      expect(screen.getByLabelText('Username')).toHaveValue('alice');
      expect(screen.getByLabelText('Password')).toHaveValue('');
      expect(screen.queryByText(en.password.saved_badge)).not.toBeInTheDocument();
    });

    it('recovers cleanly when resolveSavedPassword returns null at submit time', async () => {
      const { login } = setupAuth({ rememberMeSupported: true });
      const adapter: LoginCredentialAdapter = {
        kind: 'desktop_password',
        load: vi.fn().mockResolvedValue({
          canRememberPassword: true,
          saved: { username: 'alice', hasSavedPassword: true, remembered: true },
        }),
        resolveSavedPassword: vi.fn().mockResolvedValue(null),
        saveOnLogin: vi.fn().mockResolvedValue(undefined),
        clear: vi.fn().mockResolvedValue(undefined),
      };
      render(
        <I18nProvider locale="en" resources={{ en: { auth: en } }}>
          <QueryClientProvider client={new QueryClient()}>
            <PasswordForm onSuccess={vi.fn()} credentialAdapter={adapter} />
          </QueryClientProvider>
        </I18nProvider>,
      );

      await waitFor(() => expect(screen.getByText(en.password.saved_badge)).toBeInTheDocument());
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: en.password.login }));

      expect(await screen.findByRole('alert')).toHaveTextContent(en.password.saved_password_unavailable);
      expect(screen.getByLabelText('Password')).toHaveValue('');
      expect(screen.queryByText(en.password.saved_badge)).not.toBeInTheDocument();
      expect(login).not.toHaveBeenCalled();
    });

    it('resets and reloads credentials when the adapter identity changes (server switch)', async () => {
      setupAuth({ rememberMeSupported: true });
      const adapterA: LoginCredentialAdapter = {
        kind: 'desktop_password',
        load: vi.fn().mockResolvedValue({
          canRememberPassword: true,
          saved: { username: 'alice_a', hasSavedPassword: true, remembered: true },
        }),
        resolveSavedPassword: vi.fn().mockResolvedValue('secret-a'),
        saveOnLogin: vi.fn().mockResolvedValue(undefined),
        clear: vi.fn().mockResolvedValue(undefined),
      };
      const adapterB: LoginCredentialAdapter = {
        kind: 'desktop_password',
        load: vi.fn().mockResolvedValue({
          canRememberPassword: true,
          saved: null,
        }),
        resolveSavedPassword: vi.fn().mockResolvedValue(null),
        saveOnLogin: vi.fn().mockResolvedValue(undefined),
        clear: vi.fn().mockResolvedValue(undefined),
      };

      const qc = new QueryClient();
      const { rerender } = render(
        <I18nProvider locale="en" resources={{ en: { auth: en } }}>
          <QueryClientProvider client={qc}>
            <PasswordForm onSuccess={vi.fn()} credentialAdapter={adapterA} />
          </QueryClientProvider>
        </I18nProvider>,
      );

      await waitFor(() => expect(screen.getByLabelText('Username')).toHaveValue('alice_a'));
      expect(screen.getByText(en.password.saved_badge)).toBeInTheDocument();

      rerender(
        <I18nProvider locale="en" resources={{ en: { auth: en } }}>
          <QueryClientProvider client={qc}>
            <PasswordForm onSuccess={vi.fn()} credentialAdapter={adapterB} />
          </QueryClientProvider>
        </I18nProvider>,
      );

      await waitFor(() => expect(adapterB.load).toHaveBeenCalledOnce());
      expect(screen.getByLabelText('Username')).toHaveValue('');
      expect(screen.getByLabelText('Password')).toHaveValue('');
      expect(screen.queryByText(en.password.saved_badge)).not.toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: en.password.remember_password })).not.toBeChecked();
    });

    it('renders Keep signed in on Web, defaults checked, and sends rememberMe: false when unchecked', async () => {
      const { login } = setupAuth({ rememberMeSupported: true });
      const saveOnLogin = vi.fn().mockResolvedValue(undefined);
      const onTokenObtained = vi.fn();
      const adapter: LoginCredentialAdapter = {
        kind: 'web_session',
        load: vi.fn().mockResolvedValue({ canRememberPassword: false, saved: null }),
        saveOnLogin,
        clear: vi.fn().mockResolvedValue(undefined),
      };
      const done = vi.fn();
      render(
        <I18nProvider locale="en" resources={{ en: { auth: en } }}>
          <QueryClientProvider client={new QueryClient()}>
            <PasswordForm onSuccess={done} onTokenObtained={onTokenObtained} credentialAdapter={adapter} />
          </QueryClientProvider>
        </I18nProvider>,
      );

      const checkbox = screen.getByRole('checkbox', { name: en.password.keep_signed_in });
      expect(checkbox).toBeChecked();
      expect(screen.getByText(en.password.web_remember_hint)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: en.password.clear_saved })).not.toBeInTheDocument();

      const user = userEvent.setup();
      await user.click(checkbox);
      expect(checkbox).not.toBeChecked();
      await user.type(screen.getByLabelText('Username'), 'alice');
      await user.type(screen.getByLabelText('Password'), 'secret123');
      await user.click(screen.getByRole('button', { name: en.password.login }));

      await waitFor(() => expect(done).toHaveBeenCalledOnce());
      expect(login).toHaveBeenCalledExactlyOnceWith('alice', 'secret123', { rememberMe: false });
      expect(saveOnLogin).toHaveBeenCalledExactlyOnceWith({
        username: 'alice',
        password: 'secret123',
        remember: false,
      });
      expect(onTokenObtained).toHaveBeenCalledExactlyOnceWith({ rememberMe: false });
    });

    it('hides the remember row in register, setup, and change modes, and syncs updated password on change', async () => {
      const { change, store } = setupAuth({ rememberMeSupported: true });
      const syncPasswordIfSaved = vi.fn().mockResolvedValue(undefined);
      const adapter: LoginCredentialAdapter = {
        kind: 'desktop_password',
        load: vi.fn().mockResolvedValue({ canRememberPassword: true, saved: null }),
        saveOnLogin: vi.fn().mockResolvedValue(undefined),
        clear: vi.fn().mockResolvedValue(undefined),
        syncPasswordIfSaved,
      };
      const user = userEvent.setup();

      const qc = new QueryClient();
      const { rerender } = render(
        <I18nProvider locale="en" resources={{ en: { auth: en } }}>
          <QueryClientProvider client={qc}>
            <PasswordForm onSuccess={vi.fn()} credentialAdapter={adapter} />
          </QueryClientProvider>
        </I18nProvider>,
      );
      await waitFor(() => expect(adapter.load).toHaveBeenCalledOnce());
      expect(screen.getByRole('checkbox', { name: en.password.remember_password })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: en.password.register_title }));
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

      rerender(
        <I18nProvider locale="en" resources={{ en: { auth: en } }}>
          <QueryClientProvider client={qc}>
            <PasswordForm mode="setup" onSuccess={vi.fn()} credentialAdapter={adapter} />
          </QueryClientProvider>
        </I18nProvider>,
      );
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

      store.setState({ user: { ...EMPTY_USER, id: 'u1', username: 'alice', requires_password_change: true }, status: 'password_change_required' });
      const changeDone = vi.fn();
      rerender(
        <I18nProvider locale="en" resources={{ en: { auth: en } }}>
          <QueryClientProvider client={qc}>
            <PasswordForm mode="change" onSuccess={changeDone} credentialAdapter={adapter} />
          </QueryClientProvider>
        </I18nProvider>,
      );
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      await user.type(screen.getByLabelText(en.password.current), 'temp123');
      await user.type(screen.getByLabelText(en.password.new_password), 'newpass456');
      await user.click(screen.getByRole('button', { name: en.password.change_title }));

      await waitFor(() => expect(changeDone).toHaveBeenCalledOnce());
      expect(change).toHaveBeenCalledExactlyOnceWith('temp123', 'newpass456');
      expect(syncPasswordIfSaved).toHaveBeenCalledExactlyOnceWith({
        username: 'alice',
        password: 'newpass456',
      });
    });

    it('strips sentinel bullets when editing password directly and never blocks login when saveOnLogin fails', async () => {
      const { login } = setupAuth({ rememberMeSupported: true });
      const resolveSavedPassword = vi.fn().mockResolvedValue('should-not-be-used');
      const saveOnLogin = vi.fn().mockRejectedValue(new Error('keychain locked'));
      const adapter: LoginCredentialAdapter = {
        kind: 'desktop_password',
        load: vi.fn().mockResolvedValue({
          canRememberPassword: true,
          saved: { username: 'alice', hasSavedPassword: true, remembered: true },
        }),
        resolveSavedPassword,
        saveOnLogin,
        clear: vi.fn().mockResolvedValue(undefined),
      };
      const done = vi.fn();
      render(
        <I18nProvider locale="en" resources={{ en: { auth: en } }}>
          <QueryClientProvider client={new QueryClient()}>
            <PasswordForm onSuccess={done} credentialAdapter={adapter} />
          </QueryClientProvider>
        </I18nProvider>,
      );

      await waitFor(() => expect(screen.getByText(en.password.saved_badge)).toBeInTheDocument());
      const user = userEvent.setup();
      const passwordInput = screen.getByLabelText('Password');

      // Typing directly into the sentinel exits sentinel mode and strips sentinel bullets.
      await user.type(passwordInput, 'new-secret');
      expect(screen.queryByText(en.password.saved_badge)).not.toBeInTheDocument();
      expect(passwordInput).toHaveValue('new-secret');
      const eye = screen.getByRole('button', { name: en.password.show, description: 'Password' });
      expect(eye).toBeEnabled();

      await user.click(screen.getByRole('button', { name: en.password.login }));
      await waitFor(() => expect(done).toHaveBeenCalledOnce());
      expect(resolveSavedPassword).not.toHaveBeenCalled();
      expect(login).toHaveBeenCalledExactlyOnceWith('alice', 'new-secret', { rememberMe: true });
      expect(saveOnLogin).toHaveBeenCalledOnce();
    });
  });
});
