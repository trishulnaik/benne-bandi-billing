import { resetPassword, signIn, signUp } from '../cloud';
import { $, $in } from '../util';

// Account creation is only offered at …/#setup so customers can't stumble on it.
const setupMode = () => location.hash === '#setup';

function authError(e: unknown): string {
  const code = (e as { code?: string }).code ?? '';
  const map: Record<string, string> = {
    'auth/invalid-credential': 'Wrong email or password.',
    'auth/wrong-password': 'Wrong email or password.',
    'auth/user-not-found': 'No account with this email.',
    'auth/invalid-email': 'That email address is not valid.',
    'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
    'auth/network-request-failed': 'No internet. The first sign-in on a device needs internet.',
    'auth/email-already-in-use': 'An account with this email already exists. Sign in instead.',
    'auth/weak-password': 'Password must be at least 6 characters.',
    'auth/operation-not-allowed': 'Email sign-in is not enabled for this project yet.',
    'auth/admin-restricted-operation': 'Creating new accounts is turned off. Ask the owner.',
  };
  return map[code] ?? ((e as Error).message || 'Something went wrong');
}

export function renderAuth() {
  const setup = setupMode();
  $('#loginTitle').textContent = setup ? 'Create company account' : 'Sign in';
  $('#loginBtn').textContent = setup ? 'Create account' : 'Sign in';
  $('#pass2Wrap').hidden = !setup;
  $('#setupHint').hidden = !setup;
  $('#forgotBtn').hidden = setup;
  $in('#loginPass').autocomplete = setup ? 'new-password' : 'current-password';
}

export function bindAuth() {
  window.addEventListener('hashchange', renderAuth);
  const err = (msg: string) => { const el = $('#loginErr'); el.textContent = msg; el.hidden = !msg; };
  $('#loginForm').addEventListener('submit', async e => {
    e.preventDefault(); err('');
    const email = $in('#loginEmail').value.trim(), pass = $in('#loginPass').value;
    const btn = $<HTMLButtonElement>('#loginBtn'); btn.disabled = true;
    try {
      if (setupMode()) {
        if (pass !== $in('#loginPass2').value) { err('Passwords do not match.'); return; }
        await signUp(email, pass);
        history.replaceState(null, '', location.pathname);
      } else await signIn(email, pass);
    } catch (ex) { err(authError(ex)); }
    finally { btn.disabled = false; }
  });
  $('#forgotBtn').addEventListener('click', async () => {
    const email = $in('#loginEmail').value.trim();
    if (!email) { err('Type your email above first, then tap "Forgot password".'); return; }
    try { await resetPassword(email); err(''); alert(`Password reset link sent to ${email}. Check the inbox (and spam).`); }
    catch (ex) { err(authError(ex)); }
  });
}
