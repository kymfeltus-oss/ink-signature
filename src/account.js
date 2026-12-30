import { getSession, onSessionChange, request, requestReset, resetPassword, signIn, signOut, signUp } from './api.js';

// The account button and dialog: signing in, credits left and buying more.

const $ = (id) => document.getElementById(id);

// What the form is for: its title and button.
const FORMS = {
  'sign-in': ['Sign in', 'Sign in'],
  create: ['Create an account', 'Create account'],
  forgot: ['Forgot your password?', 'Email me a link'],
  reset: ['Choose a new password', 'Save new password'],
};

export function setUpAccount({ showMessage }) {
  const dialog = $('account-dialog');
  let wallet = null; // null while unknown
  let form = 'sign-in'; // a key of FORMS
  let resetToken = null; // from the link in a password reset email
  let creditsBefore = null; // set while a payment page is open

  // ---------- What's shown ----------

  function plan() {
    if (!wallet) return 'Account';
    if (!wallet.free_export_used) return wallet.paid_credits ? `1 free + ${credits(wallet.paid_credits)}` : '1 free export';
    return credits(wallet.paid_credits);
  }

  function show() {
    const session = getSession();
    $('account-open').textContent = session ? plan() : 'Sign in';
    // Someone who opened a reset link gets the reset forms even if this browser is signed in.
    const showForm = !session || form === 'reset' || form === 'forgot';
    const [title, button] = FORMS[form];
    const newPassword = form === 'create' || form === 'reset';
    $('account-form').hidden = !showForm;
    $('account-info').hidden = showForm;
    $('account-title').textContent = showForm ? title : 'Your account';
    $('account-email').textContent = session?.email ?? '';
    $('account-plan').textContent = wallet ? plan() : 'Loading…';
    $('account-submit').textContent = button;
    $('account-tabs').hidden = form === 'forgot' || form === 'reset';
    for (const radio of $('account-tabs').querySelectorAll('input')) radio.checked = radio.value === form;
    // A disabled field is left out of the form's own checks.
    $('account-address').disabled = $('account-address').parentElement.hidden = form === 'reset';
    $('account-password').disabled = $('account-password').parentElement.hidden = form === 'forgot';
    $('account-password').autocomplete = newPassword ? 'new-password' : 'current-password';
    $('account-password').minLength = newPassword ? 12 : 1;
    $('account-rule').hidden = !newPassword;
    $('account-forgot').hidden = form !== 'sign-in';
    $('account-back').hidden = form !== 'forgot' && form !== 'reset';
    $('buy-waiting').hidden = creditsBefore === null;
  }

  function note(text, kind = 'error') {
    $('account-note').textContent = text;
    $('account-note').className = kind;
    $('account-note').hidden = !text;
  }

  async function refresh() {
    const token = getSession()?.token;
    if (!token) return;
    const result = await request('GET', '/api/signature/wallet');
    if (getSession()?.token !== token) return; // signed out, or someone else, meanwhile
    wallet = result.wallet;
    show();
  }

  onSessionChange(() => {
    wallet = creditsBefore = null;
    show();
    refresh().catch((error) => console.error(error));
  });

  /** Opens the dialog. Resolves when it closes. */
  function open(text = '') {
    note(text, 'info');
    show();
    refresh().catch((error) => note(error.message));
    dialog.showModal();
    return new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  }

  $('account-open').addEventListener('click', () => open());
  $('account-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    creditsBefore = null;
    form = 'sign-in';
    $('account-password').value = '';
  });

  // ---------- Signing in ----------

  function switchForm(next, text = '') {
    form = next;
    note(text, 'info');
    show();
  }

  $('account-tabs').addEventListener('change', (event) => switchForm(event.target.value));
  $('account-forgot').addEventListener('click', () => switchForm('forgot'));
  $('account-back').addEventListener('click', () => switchForm('sign-in'));

  $('account-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = $('account-address').value.trim();
    const password = $('account-password').value;
    note('');
    $('account-submit').disabled = true;
    try {
      if (form === 'create') {
        await signUp(email, password);
        switchForm('sign-in', 'Almost done: open the link we sent to your email, then come back and sign in.');
      } else if (form === 'forgot') {
        await requestReset(email);
        switchForm('sign-in', 'If that email has an account, a link to choose a new password is on its way. It works for 20 minutes.');
      } else if (form === 'reset') {
        await resetPassword(resetToken, password);
        $('account-password').value = '';
        switchForm('sign-in', 'Your password is changed. Sign in with the new one.');
      } else {
        await signIn(email, password);
        dialog.close();
      }
    } catch (error) {
      if (error.code === 'AUTH_TOKEN_INVALID') {
        switchForm('forgot');
        note('This link has expired or was already used. Enter your email to get a new one.');
      } else note(error.message);
    } finally {
      $('account-submit').disabled = false;
    }
  });

  $('account-sign-out').addEventListener('click', async () => {
    try {
      await signOut();
      dialog.close();
    } catch (error) {
      note(error.message);
    }
  });

  // ---------- Buying credits ----------

  $('buy').addEventListener('click', (event) => {
    const choice = event.target.closest('button')?.value;
    if (choice) buy(choice);
  });

  async function buy(choice) {
    // Payment opens in its own tab, so the document and its ink stay open here.
    // The tab has to open during the click, or the browser blocks it.
    const tab = window.open('', '_blank');
    if (!tab) return note('Your browser blocked the payment page. Allow pop-ups for this site and try again.');
    tab.opener = null;
    note('');
    try {
      await refresh();
      const { url } = await request('POST', '/api/signature/checkout', { package: choice });
      creditsBefore = wallet.paid_credits;
      show();
      tab.location.href = url;
      watchForPayment();
    } catch (error) {
      tab.close();
      note(error.status === 503 ? 'Buying credits is not available right now.' : error.message);
    }
  }

  let watching = false;
  async function watchForPayment() {
    if (watching) return;
    watching = true;
    while (creditsBefore !== null) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      if (creditsBefore === null) break;
      await refresh().catch(() => {}); // the next round tries again
      if (creditsBefore !== null && wallet?.paid_credits > creditsBefore) {
        showMessage(`Payment received. You now have ${credits(wallet.paid_credits)}.`, 'info');
        dialog.close();
      }
    }
    watching = false;
  }

  show();
  resetToken = /^#reset=([\w-]{43})$/.exec(location.hash)?.[1] ?? null;
  if (resetToken) {
    // Kept out of the address bar and history.
    history.replaceState(null, '', location.pathname + location.search);
    form = 'reset';
    open();
  } else refresh().catch((error) => console.error(error));

  return {
    /** Offers a new account, or shows the one already signed in. */
    create() {
      if (!getSession()) form = 'create';
      open();
    },

    /** Buys 'single' or 'pack5' from the pricing page, signing in first if needed. */
    async buy(choice) {
      if (getSession()) {
        open();
        buy(choice);
        return;
      }
      await open('Sign in or create an account to buy credits.');
      // The payment tab can only open from a click, so the choice is offered again here.
      if (getSession()) open('You’re signed in. Choose how many credits to buy.');
    },

    /** Makes sure someone is signed in, asking if needed. */
    async signedIn() {
      if (!getSession()) await open('Sign in to download. Your first signed PDF is free.');
      return Boolean(getSession());
    },

    /** Uses an export for this file, offering credits if there are none. Returns the reason, or null. */
    async payForExport(fileHash) {
      const ask = () => request('POST', '/api/signature/exports', { file_hash: fileHash });
      let decision = await ask();
      if (!decision.allowed) {
        await refresh();
        await open('You have no exports left. Buy credits to download this PDF; your ink stays here.');
        if (!getSession() || !wallet?.paid_credits) return null;
        decision = await ask();
      }
      refresh().catch((error) => console.error(error));
      return decision.allowed ? decision : null;
    },
  };
}

export const credits = (count) => `${count} credit${count === 1 ? '' : 's'}`;
