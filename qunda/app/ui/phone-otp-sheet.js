import { authErrorMessage } from '../core/auth-errors.js';
import { t } from '../core/i18n.js';
import { supabase } from '../core/net.js';
import { ensureUserProfile } from '../data/profiles.js';
import { h, icon, toast } from './dom.js';
import { Sheet } from './sheet.js';

export class PhoneOtpSheet {
  constructor() {
    this.sheet = new Sheet({ title: t('phoneOtpTitle'), className: 'phone-otp-sheet' });
    this.phone = h('input', {
      class: 'field', type: 'tel', inputmode: 'tel', autocomplete: 'tel',
      placeholder: t('whatsappNumberPlaceholder'), 'aria-label': t('whatsappNumber'),
      required: true,
    });
    this.code = h('input', {
      class: 'field', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code',
      maxlength: 6, pattern: '[0-9]{6}', placeholder: t('phoneOtpCode'),
      'aria-label': t('phoneOtpCode'), required: true,
    });
    this.codeWrap = h('div', { class: 'auth-field-wrap', hidden: true },
      h('label', { class: 'auth-label' }, t('phoneOtpCode')), this.code);
    this.message = h('p', { class: 'auth-message', role: 'status', 'aria-live': 'polite' });
    this.submitButton = h('button', {
      class: 'pill-btn hot wide auth-submit', type: 'submit',
    }, t('phoneOtpSend'));
    this.sent = false;
    this.busy = false;

    const form = h('form', {
      class: 'stack auth-form',
      onsubmit: event => {
        event.preventDefault();
        void this.submit();
      },
    },
    h('div', { class: 'auth-field-wrap' },
      h('label', { class: 'auth-label' }, t('whatsappNumber')), this.phone),
    this.codeWrap, this.submitButton, this.message);
    this.phone.addEventListener('input', () => {
      if (!this.sent) return;
      this.sent = false;
      this.codeWrap.hidden = true;
      this.code.value = '';
      this.submitButton.textContent = t('phoneOtpSend');
      this.message.textContent = '';
    });
    this.sheet.body.append(form);
    this.sheet.panel.append(h('button', {
      class: 'auth-close', type: 'button', 'aria-label': t('close'),
      onclick: () => this.sheet.close(),
    }, h('span', { html: icon.close })));
  }

  open() {
    this.sent = false;
    this.busy = false;
    this.phone.value = '';
    this.code.value = '';
    this.codeWrap.hidden = true;
    this.submitButton.disabled = false;
    this.submitButton.textContent = t('phoneOtpSend');
    this.message.textContent = '';
    this.sheet.open();
    this.phone.focus();
  }

  async submit() {
    if (this.busy) return;
    const compact = this.phone.value.trim().replace(/[\s().-]/g, '');
    if (!/^\+?[1-9][0-9]{7,14}$/.test(compact)) {
      this.message.textContent = t('whatsappNumberRule');
      this.phone.focus();
      return;
    }
    const digits = compact.replace(/\D/g, '');
    const phone = `+${digits}`;
    const token = this.code.value.replace(/\D/g, '').slice(0, 6);
    if (this.sent && token.length !== 6) {
      this.message.textContent = t('phoneOtpInvalidCode');
      this.code.focus();
      return;
    }

    this.busy = true;
    this.submitButton.disabled = true;
    this.message.textContent = t('loading');
    try {
      const client = await supabase();
      if (!this.sent) {
        const { error } = await client.auth.signInWithOtp({
          phone,
          options: {
            shouldCreateUser: true,
            data: {
              mw_phone: phone,
              whatsapp_phone: phone,
              phone_digits: digits,
            },
          },
        });
        if (error) throw error;
        this.sent = true;
        this.codeWrap.hidden = false;
        this.submitButton.textContent = t('phoneOtpVerify');
        this.message.textContent = t('phoneOtpSent');
        this.code.focus();
        return;
      }

      const { data, error } = await client.auth.verifyOtp({ phone, token, type: 'sms' });
      if (error) throw error;
      const user = data?.user || data?.session?.user;
      if (!user?.id || !data?.session) throw new Error(t('authGenericError'));
      await ensureUserProfile(client, user);
      this.sheet.close();
      toast(t('phoneOtpSignedIn'));
    } catch (error) {
      console.warn('[auth] phone OTP sign-in failed', {
        code: error?.code || error?.error_code || '',
        status: error?.status || 0,
      });
      this.message.textContent = authErrorMessage(error) || t('authGenericError');
    } finally {
      this.busy = false;
      this.submitButton.disabled = false;
    }
  }
}
