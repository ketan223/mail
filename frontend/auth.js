const layout = document.querySelector('.workspace-auth');
const form = document.getElementById('authForm');
const title = document.getElementById('authTitle');
const description = document.getElementById('authDescription');
const email = document.getElementById('authEmail');
const password = document.getElementById('authPassword');
const confirmation = document.getElementById('authConfirmation');
const confirmationRow = document.getElementById('authConfirmationRow');
const error = document.getElementById('authError');
const submit = document.getElementById('authSubmit');
let signup = false;

try {
  layout.dataset.theme = localStorage.getItem('resumeBlasterTheme') || 'cobalt';
} catch {
  layout.dataset.theme = 'cobalt';
}

async function loadAuthMode() {
  try {
    const response = await fetch('/api/auth/session', { cache: 'no-store' });
    if (!response.ok) throw new Error('Session check failed.');
    const session = await response.json();
    if (session.email) {
      location.replace('/');
      return;
    }
    signup = session.needsSignup;
    title.textContent = signup ? 'Create your account' : 'Sign in';
    description.textContent = signup
      ? 'Set up your workspace owner account. Use a password of at least 15 characters.'
      : 'Sign in to open your workspace.';
    password.autocomplete = signup ? 'new-password' : 'current-password';
    password.minLength = signup ? 15 : 1;
    confirmation.required = signup;
    confirmationRow.hidden = !signup;
    submit.textContent = signup ? 'Create account' : 'Sign in';
    submit.disabled = false;
  } catch {
    description.textContent = 'Could not check the workspace. Reload this page to try again.';
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  if (signup && password.value !== confirmation.value) {
    error.textContent = 'Passwords do not match.';
    confirmation.focus();
    return;
  }
  submit.disabled = true;
  error.textContent = '';
  let redirecting = false;
  try {
    const response = await fetch('/api/auth/' + (signup ? 'signup' : 'login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.value, password: password.value })
    });
    if (response.ok) {
      redirecting = true;
      location.replace('/');
      return;
    }
    const result = await response.json();
    error.textContent = result.error || 'Could not continue. Try again.';
    if (response.status === 409) await loadAuthMode();
  } catch {
    error.textContent = 'Could not reach the workspace. Try again.';
  } finally {
    if (!redirecting) submit.disabled = false;
  }
});

loadAuthMode();
