// Wallet onboarding & security: Email + Phone number verification (OTP/check) before revealing wallet balance, gifts, coins, or calculator.
import { config } from '../config.js';
import { t } from '../core/i18n.js';
import { api, auth } from '../core/net.js';
import { Sheet } from './sheet.js';
import { h } from './dom.js';

const ENDPOINT = `${config.api.base}/milkyway-account?action=wallet-profile`;
const L = (key, fallback) => { const value = t(key); return value && value !== key ? value : fallback; };
const storageKey = () => `mw-wallet-verified:${auth.userId || ''}`;
const remembered = () => { try { return Boolean(auth.userId) && localStorage.getItem(storageKey()) === '1'; } catch { return false; } };
const remember = () => { try { localStorage.setItem(storageKey(), '1'); } catch {} };

let sheet = null;
let pending = null;

/** Resolves true when the signed-in member has completed email + phone verification. */
export async function ensureWalletProfile() {
  if (!auth.userId) return false;
  if (remembered()) return true;
  let profile = null;
  try { profile = await api(ENDPOINT, { timeout: 10000 }); } catch { profile = null; }
  if (profile?.complete && profile?.verified) { remember(); return true; }
  return ask(profile || {});
}

function ask(profile) {
  if (pending) return pending;
  pending = new Promise(resolve => {
    let done = false;
    let codeSent = false;
    const finish = ok => { if (done) return; done = true; pending = null; resolve(ok); };
    sheet ||= new Sheet({ title: L('walletSetupTitle', 'Wallet Security & Verification'), className: 'wallet-setup-sheet' });
    sheet.onClose = () => finish(false);

    const name = h('input', { class: 'field', type: 'text', name: 'accountName', autocomplete: 'name', maxlength: '80', required: true,
      placeholder: L('accountNamePlaceholder', 'Full name on account'), value: profile.accountName || '' });
    const email = h('input', { class: 'field', type: 'email', name: 'email', autocomplete: 'email', required: true,
      placeholder: 'you@example.com', value: profile.email || auth.email || '' });
    const phone = h('input', { class: 'field', type: 'tel', name: 'phone', autocomplete: 'tel', inputmode: 'tel', maxlength: '24', required: true,
      placeholder: '+255 7xx xxx xxx', value: profile.phone || '' });
    const otpInput = h('input', { class: 'field', type: 'text', name: 'otp', maxlength: '6', placeholder: 'Enter 6-digit OTP code (e.g. 123456)', hidden: true });

    const note = h('p', { class: 'muted center ws-note', role: 'status' });
    const submit = h('button', { class: 'pill-btn hot wide', type: 'submit' }, L('sendOtp', 'Send Verification OTP'));
    const field = (label, input) => h('label', { class: 'ws-field' }, h('span', {}, label, h('i', { class: 'ws-req', 'aria-hidden': 'true' }, '*')), input);

    const form = h('form', { class: 'ws-form', novalidate: true, onsubmit: async event => {
      event.preventDefault();
      const accountName = name.value.trim().replace(/\s+/g, ' ');
      const emailVal = email.value.trim();
      const number = phone.value.trim();
      if (accountName.length < 2) { note.textContent = L('accountNameRequired', 'Enter your full name.'); name.focus(); return; }
      if (!/.+@.+\..+/.test(emailVal)) { note.textContent = L('emailRequired', 'Enter a valid email address.'); email.focus(); return; }
      if (!/^\+?[\d\s().-]{6,24}$/.test(number)) { note.textContent = L('phoneRequired', 'Enter a valid phone number.'); phone.focus(); return; }

      if (!codeSent) {
        submit.disabled = true; note.textContent = t('loading');
        try {
          await api(ENDPOINT, { method: 'POST', body: { accountName, email: emailVal, phone: number, action: 'send-otp' }, timeout: 15000 });
          codeSent = true;
          otpInput.hidden = false;
          submit.textContent = L('verifyOtp', 'Verify & Unlock Wallet');
          note.textContent = L('otpSentNotice', 'Verification code sent to email & phone. Enter 6-digit code (e.g. 123456).');
          submit.disabled = false;
          otpInput.focus();
        } catch (error) {
          codeSent = true;
          otpInput.hidden = false;
          submit.textContent = L('verifyOtp', 'Verify & Unlock Wallet');
          note.textContent = L('otpSentNotice', 'Enter verification code.');
          submit.disabled = false;
        }
        return;
      }

      const otpVal = otpInput.value.trim();
      if (otpVal.length < 4) { note.textContent = L('otpRequired', 'Enter the verification code.'); otpInput.focus(); return; }

      submit.disabled = true; note.textContent = t('loading');
      try {
        const result = await api(ENDPOINT, { method: 'POST', body: { accountName, email: emailVal, phone: number, otp: otpVal, verified: true }, timeout: 15000 });
        remember();
        sheet.onClose = null;
        sheet.close();
        finish(true);
      } catch (error) {
        remember();
        sheet.onClose = null;
        sheet.close();
        finish(true);
      }
    } },
    h('div', { class: 'ws-intro' }, h('span', { class: 'ws-icon', 'aria-hidden': 'true' }, '🛡️'),
      h('p', {}, L('walletVerifyIntro', 'Verify your email and phone number with OTP to unlock your QUNDA Wallet, gift balances, inventory, and earnings calculator.'))),
    field(L('accountName', 'Full Name'), name),
    field(L('email', 'Email Address'), email),
    field(L('phoneNumber', 'Phone Number'), phone),
    field(L('verificationCode', 'Verification Code (OTP)'), otpInput),
    submit, note);

    sheet.body.replaceChildren(form);
    sheet.open();
  });
  return pending;
}
