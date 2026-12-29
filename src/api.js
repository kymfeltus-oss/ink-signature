// The connection to FELTUS BASE: who is signed in, and requests made for them.
// PDFs are never sent; the server only sees a fingerprint (SHA-256) of the file.

const BASE_URL = import.meta.env.VITE_API_URL ?? '';
const SESSION_KEY = 'ink-signature.session';

const listeners = [];
let session = readSession(); // { token, email } or null

function readSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY));
  } catch {
    return null;
  }
}

export const getSession = () => session;
export const onSessionChange = (listener) => listeners.push(listener);

function setSession(next) {
  session = next;
  try {
    if (next) localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    // Storage is blocked: the sign-in lasts until the page closes.
  }
  for (const listener of listeners) listener();
}

// Signing in or out in another tab counts here too.
addEventListener('storage', (event) => {
  if (event.key !== SESSION_KEY && event.key !== null) return;
  session = readSession();
  for (const listener of listeners) listener();
});

/** Sends a request and returns its JSON. Errors have a message that can be shown, and a `status` and `code`. */
export async function request(method, path, body) {
  const token = session?.token;
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';

  let response, data;
  try {
    response = await fetch(BASE_URL + path, { method, headers, body: body && JSON.stringify(body) });
    data = response.status === 204 ? null : await response.json();
  } catch {
    throw new Error('The server could not be reached. Check your connection and try again.');
  }
  if (response.ok) return data;

  let message = data.error;
  if (response.status === 401 && token) {
    if (session?.token === token) setSession(null);
    message = 'Your sign-in has expired. Sign in again.';
  }
  throw Object.assign(new Error(message), { status: response.status, code: data.code });
}

export async function signIn(email, password) {
  const result = await request('POST', '/api/auth/login', { email, password });
  setSession({ token: result.session_token, email: result.user.email });
}

export const signUp = (email, password) => request('POST', '/api/auth/signup', { email, password });

/** Emails a link that opens this app with #reset=<token>. */
export const requestReset = (email) => request('POST', '/api/auth/recover', { email, app: 'ink_signature' });

/** Sets a new password. The server signs the account out everywhere, so this browser forgets it too. */
export async function resetPassword(token, password) {
  await request('POST', '/api/auth/password', { token, password });
  if (session) setSession(null);
}

export async function signOut() {
  await request('POST', '/api/auth/logout');
  setSession(null);
}

export async function sha256(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
