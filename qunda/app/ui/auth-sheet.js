// Sign-in sheet (email + password through supabase-js, loaded only when this opens).
import { t, lang, languages, setLanguage } from '../core/i18n.js';
import { auth, beginGoogleOAuth, supabase } from '../core/net.js';
import { authErrorMessage, normalizeAuthEmail } from '../core/auth-errors.js';
import { bus } from '../core/events.js';
import { Sheet } from './sheet.js';
import { h, icon, toast } from './dom.js';
import { displayNameFromEmail as deriveNameFromEmail } from '../data/usernames.js';
import { ensureUserProfile } from '../data/profiles.js';
import { ForgotPasswordSheet } from './forgot-password-sheet.js';

let nextAuthNoticeId = 0;

function passwordControl(input) {
  const toggle = h('button', {
    class: 'auth-password-toggle',
    type: 'button',
    'aria-label': t('showPassword'),
    'aria-pressed': 'false',
    onclick: () => {
      const visible = input.type === 'password';
      input.type = visible ? 'text' : 'password';
      toggle.setAttribute('aria-label', t(visible ? 'hidePassword' : 'showPassword'));
      toggle.setAttribute('aria-pressed', String(visible));
    },
  }, h('span', { html: icon.eye }));
  return h('div', { class: 'auth-password-field' }, input, toggle);
}

function authError(error) {
  return authErrorMessage(error);
}

function fieldError(input) {
  if (input.validity.valueMissing) {
    return t('authFieldRequired').replace('{field}', input.getAttribute('aria-label') || t('authThisField'));
  }
  if (input.validity.typeMismatch) return t('authInvalidEmail');
  if (input.validity.tooShort) return t('passwordRule');
  return '';
}

class AuthNoticeSheet {
  constructor() {
    this.sheet = new Sheet({ title: t('authNoticeTitle'), className: 'auth-notice-sheet' });
    this.sheet.heading.id = `mw-auth-notice-title-${++nextAuthNoticeId}`;
    this.sheet.panel.setAttribute('aria-labelledby', this.sheet.heading.id);
    this.copy = h('p', { class: 'auth-notice-copy', role: 'alert', 'aria-live': 'assertive' });
    this.copy.id = `mw-auth-notice-copy-${nextAuthNoticeId}`;
    this.sheet.panel.setAttribute('aria-describedby', this.copy.id);
    this.hint = h('p', { class: 'auth-notice-hint' }, t('authNoticeHint'));
    this.acceptButton = h('button', {
      class: 'pill-btn hot wide auth-notice-accept', type: 'button',
      onclick: () => this.choose(true),
    }, t('authTryAgain'));
    this.cancelButton = h('button', {
      class: 'pill-btn auth-notice-cancel', type: 'button',
      onclick: () => this.choose(false),
    }, t('cancel'));
    this.sheet.body.append(
      this.copy,
      this.hint,
      h('div', { class: 'auth-notice-actions' }, this.acceptButton, this.cancelButton),
    );
    this.onAccept = null;
  }

  refreshLanguage() {
    this.sheet.title = t('authNoticeTitle');
    this.hint.textContent = t('authNoticeHint');
    this.acceptButton.textContent = t(this.acceptLabel || 'authTryAgain');
    this.cancelButton.textContent = t('cancel');
    if (this.messageProvider) this.copy.textContent = this.messageProvider();
  }

  open(message, { onAccept, acceptLabel = 'authTryAgain', messageProvider = null } = {}) {
    this.copy.textContent = String(message || t('authGenericError'));
    this.messageProvider = messageProvider;
    this.acceptLabel = acceptLabel;
    this.hint.textContent = t('authNoticeHint');
    this.acceptButton.textContent = t(acceptLabel);
    this.cancelButton.textContent = t('cancel');
    this.onAccept = onAccept || null;
    this.sheet.open();
  }

  choose(accept) {
    const callback = this.onAccept;
    this.onAccept = null;
    this.sheet.close();
    if (accept) callback?.();
  }
}

export class AuthSheet {
  constructor() {
    this.sheet = new Sheet({ title: t('signIn'), className: 'auth-sheet' });
    const email = h('input', {
      id: 'auth-email', class: 'field', type: 'email', autocomplete: 'email', inputmode: 'email', autocapitalize: 'none',
      placeholder: t('emailPlaceholder'),
      'aria-label': t('email'), required: true,
    });
    const password = h('input', {
      id: 'auth-password', class: 'field', type: 'password', autocomplete: 'current-password',
      placeholder: t('passwordPlaceholder'), 'aria-label': t('password'), required: true,
    });
    const confirmPassword = h('input', {
      id: 'auth-confirm-password', class: 'field', type: 'password', autocomplete: 'new-password',
      placeholder: t('confirmPasswordPlaceholder'), 'aria-label': t('confirmPassword'),
    });
    const emailWrap = h('div', { class: 'auth-field-wrap' },
      h('label', { class: 'auth-label', for: email.id, 'data-i18n': 'email' }, t('email')), email);
    const passwordWrap = h('div', { class: 'auth-field-wrap' },
      h('label', { class: 'auth-label', for: password.id, 'data-i18n': 'password' }, t('password')), passwordControl(password));
    const confirmPasswordWrap = h('div', { class: 'auth-field-wrap', hidden: true },
      h('label', { class: 'auth-label', for: confirmPassword.id, 'data-i18n': 'confirmPassword' }, t('confirmPassword')),
      passwordControl(confirmPassword));
    const emailError = h('span', { class: 'auth-field-error', id: 'auth-email-error', 'aria-live': 'polite' });
    const passwordError = h('span', { class: 'auth-field-error', id: 'auth-password-error', 'aria-live': 'polite' });
    const confirmPasswordError = h('span', { class: 'auth-field-error', id: 'auth-confirm-password-error', 'aria-live': 'polite' });
    email.setAttribute('aria-describedby', emailError.id);
    password.setAttribute('aria-describedby', passwordError.id);
    confirmPassword.setAttribute('aria-describedby', confirmPasswordError.id);
    emailWrap.append(emailError);
    passwordWrap.append(passwordError);
    confirmPasswordWrap.append(confirmPasswordError);
    const subtitle = h('p', { class: 'auth-subtitle' }, t('authSignInSubtitle'));
    const message = h('p', { class: 'auth-message', role: 'status', 'aria-live': 'polite' });
    const submit = h('button', { class: 'pill-btn hot wide auth-submit', type: 'submit' }, t('signIn'));
    const signInMode = h('button', {
      class: 'auth-mode-button is-active', type: 'button', 'aria-pressed': 'true',
    }, t('authModeSignIn'));
    const signUpMode = h('button', {
      class: 'auth-mode-button', type: 'button', 'aria-pressed': 'false',
    }, t('authModeSignUp'));
    const modeSwitcher = h('div', {
      class: 'auth-mode-switcher', role: 'group', 'aria-label': t('authModeLabel'),
    }, signInMode, signUpMode);
    const policyLink = h('a', { class: 'link center', href: '/privacy.html' }, t('privacyPolicy'));
    const authDivider = h('div', { class: 'auth-divider', 'aria-hidden': 'true' }, h('span'), h('b', {}, t('or')), h('span'));
    const forgotPasswordSheet = new ForgotPasswordSheet();
    const authNoticeSheet = new AuthNoticeSheet();
    const showAuthNotice = (notice, onAccept, acceptLabel = 'authTryAgain', messageProvider = null) => {
      message.textContent = '';
      authNoticeSheet.open(notice, { onAccept, acceptLabel, messageProvider });
    };
    const close = h('button', {
      class: 'auth-close', type: 'button', 'aria-label': t('close'), title: t('close'),
      onclick: () => this.sheet.close(),
    }, h('span', { html: icon.close }));
    const forgotPassword = h('button', {
      class: 'link auth-forgot', type: 'button',
      onclick: event => {
        event.preventDefault();
        event.stopPropagation();
        if (!forgotPasswordSheet.sheet.isOpen) forgotPasswordSheet.open(email.value);
      },
    }, t('forgotPassword'));
    const google = h('button', {
      class: 'auth-google',
      type: 'button',
      onclick: async () => {
        google.disabled = true;
        message.dataset.i18n = 'loading';
        message.textContent = t('loading');
        try {
          await beginGoogleOAuth();
          if (window.Capacitor?.isNativePlatform?.()) {
            google.disabled = false;
            delete message.dataset.i18n;
            message.textContent = '';
          }
        } catch (error) {
          google.disabled = false;
          delete message.dataset.i18n;
          showAuthNotice(authError(error), () => google.click());
        }
      },
    }, h('span', { class: 'auth-google-mark', 'aria-hidden': 'true' }, 'G'), t('continueWithGoogle'));
    bus.on('auth', () => {
      if (!auth.signedIn()) return;
      google.disabled = false;
      delete message.dataset.i18n;
      message.textContent = '';
      this.sheet.close();
    });
    let mode = 'signin';
    const fieldErrors = new Map([
      [email, emailError], [password, passwordError], [confirmPassword, confirmPasswordError],
    ]);
    const validate = input => {
      const error = fieldErrors.get(input);
      if (!error) return input.checkValidity();
      const text = input === confirmPassword && input.value && input.value !== password.value
        ? t('passwordMismatch')
        : fieldError(input);
      error.textContent = text;
      input.toggleAttribute('aria-invalid', Boolean(text));
      return !text;
    };
    const updateFormLanguage = () => {
      this.sheet.title = t(mode === 'signup' ? 'createAccount' : 'signIn');
      modeSwitcher.setAttribute('aria-label', t('authModeLabel'));
      signInMode.textContent = t('authModeSignIn');
      signUpMode.textContent = t('authModeSignUp');
      email.setAttribute('aria-label', t('email'));
      email.placeholder = t('emailPlaceholder');
      password.setAttribute('aria-label', t('password'));
      password.placeholder = t(mode === 'signup' ? 'newPasswordPlaceholder' : 'passwordPlaceholder');
      confirmPassword.setAttribute('aria-label', t('confirmPassword'));
      confirmPassword.placeholder = t('confirmPasswordPlaceholder');
      for (const input of [password, confirmPassword]) {
        const toggle = input.parentElement.querySelector('.auth-password-toggle');
        toggle.setAttribute('aria-label', t(input.type === 'password' ? 'showPassword' : 'hidePassword'));
      }
      submit.textContent = t(mode === 'signup' ? 'authCreateAccountSubmit' : 'signIn');
      subtitle.textContent = t(mode === 'signup' ? 'authSignUpSubtitle' : 'authSignInSubtitle');
      forgotPassword.textContent = t('forgotPassword');
      policyLink.textContent = t('privacyPolicy');
      google.lastChild.textContent = t('continueWithGoogle');
      close.setAttribute('aria-label', t('close'));
      close.title = t('close');
      authDivider.querySelector('b').textContent = t('or');
      if (message.dataset.i18n) message.textContent = t(message.dataset.i18n);
      languageSheet.title = t('language');
      if (mode === 'signup' && confirmPassword.getAttribute('aria-invalid') === 'true') validate(confirmPassword);
      for (const input of fieldErrors.keys()) {
        if (input !== confirmPassword && input.getAttribute('aria-invalid') === 'true') validate(input);
      }
      authNoticeSheet.refreshLanguage();
    };
    document.addEventListener('mw:languagechange', updateFormLanguage);
    for (const input of fieldErrors.keys()) {
      input.addEventListener('blur', () => validate(input));
      input.addEventListener('input', () => {
        if (input.getAttribute('aria-invalid') === 'true') validate(input);
        if (input === password && confirmPassword.getAttribute('aria-invalid') === 'true') validate(confirmPassword);
      });
    }
    const setMode = next => {
      mode = next;
      const creating = mode === 'signup';
      this.sheet.title = creating ? t('createAccount') : t('signIn');
      modeSwitcher.setAttribute('aria-label', t('authModeLabel'));
      signInMode.textContent = t('authModeSignIn');
      signUpMode.textContent = t('authModeSignUp');
      signInMode.setAttribute('aria-pressed', String(!creating));
      signUpMode.setAttribute('aria-pressed', String(creating));
      signInMode.classList.toggle('is-active', !creating);
      signUpMode.classList.toggle('is-active', creating);
      form.dataset.mode = mode;
      confirmPasswordWrap.hidden = !creating;
      confirmPassword.required = creating;
      confirmPassword.minLength = creating ? 8 : 0;
      password.autocomplete = creating ? 'new-password' : 'current-password';
      password.minLength = creating ? 8 : 0;
      password.placeholder = t(creating ? 'newPasswordPlaceholder' : 'passwordPlaceholder');
      forgotPassword.hidden = creating;
      forgotPassword.disabled = creating;
      google.hidden = false;
      authDivider.hidden = false;
      policyLink.hidden = false;
      message.textContent = '';
      delete message.dataset.i18n;
      for (const input of fieldErrors.keys()) {
        input.removeAttribute('aria-invalid');
        fieldErrors.get(input).textContent = '';
      }
      updateFormLanguage();
    };
    this.setMode = setMode;
    this.prefillEmail = value => {
      if (!value) return;
      email.value = normalizeAuthEmail(value);
      email.removeAttribute('aria-invalid');
      emailError.textContent = '';
    };
    signInMode.addEventListener('click', () => setMode('signin'));
    signUpMode.addEventListener('click', () => setMode('signup'));
    const form = h('form', {
      class: 'stack auth-form',
      'data-mode': mode,
      novalidate: true,
      onsubmit: async event => {
        event.preventDefault();
        const fields = mode === 'signup'
          ? [email, password, confirmPassword]
          : [email, password];
        const invalid = fields.filter(input => !validate(input));
        if (invalid.length) {
          const invalidField = invalid[0];
          const error = fieldErrors.get(invalidField)?.textContent || fieldError(invalidField);
          showAuthNotice(error, () => invalidField.focus(), 'authTryAgain', () => {
            validate(invalidField);
            return fieldErrors.get(invalidField)?.textContent || fieldError(invalidField);
          });
          return;
        }
        submit.disabled = true;
        signInMode.disabled = true;
        signUpMode.disabled = true;
        google.disabled = true;
        forgotPassword.disabled = true;
        submit.dataset.loading = 'true';
        message.dataset.i18n = 'loading';
        message.textContent = t('loading');
        try {
          const sb = await supabase();
          const normalizedEmail = normalizeAuthEmail(email.value);
          let result;
          if (mode === 'signup') {
            result = await sb.auth.signUp({
              email: normalizedEmail,
              password: password.value,
              options: { data: { full_name: deriveNameFromEmail(normalizedEmail) } },
            });
          } else {
            result = await sb.auth.signInWithPassword({ email: normalizedEmail, password: password.value });
          }
          const { data, error } = result;
          if (error) throw error;
          if (mode === 'signup') {
            if (data.session && data.user) {
              void ensureUserProfile(sb, data.user).catch(profileError => {
                console.warn('[auth] signup profile could not be initialized', profileError);
              });
            }
          }
          password.value = '';
          confirmPassword.value = '';
          delete message.dataset.i18n;
          message.textContent = '';
          this.sheet.close();
          toast(mode === 'signup' ? t('accountCreated') : '✓');
        } catch (error) {
          delete message.dataset.i18n;
          console.warn('[auth] signup or sign-in failed', {
            code: error?.code || error?.error_code || '',
            status: error?.status || 0,
          });
          toast(authError(error));
          showAuthNotice(authError(error), () => {
            form.requestSubmit();
          }, 'authTryAgain', () => authError(error));
        } finally {
          submit.disabled = false;
          signInMode.disabled = false;
          signUpMode.disabled = false;
          google.disabled = false;
          forgotPassword.disabled = mode === 'signup';
          delete submit.dataset.loading;
        }
      },
    },
    modeSwitcher,
    subtitle,
    emailWrap,
    passwordWrap,
    confirmPasswordWrap,
    forgotPassword,
    submit,
    message,
    authDivider,
    google,
    policyLink);
    this.sheet.panel.append(close);
    const languageSheet = new Sheet({ title: t('language'), className: 'language-sheet' });
    const languageButton = h('button', {
      class: 'auth-language-button', type: 'button', 'aria-haspopup': 'dialog',
      onclick: () => languageSheet.open(),
    }, h('span', { 'aria-hidden': 'true' }, '🌐'),
    h('span', { 'data-language-name': true }, languages.find(item => item.code === lang)?.name || 'English'),
    h('span', { class: 'auth-language-chevron', 'aria-hidden': 'true' }, '⌄'));
    languageSheet.body.classList.add('language-options');
    for (const item of languages) {
      languageSheet.body.append(h('button', {
        class: 'language-option',
        type: 'button',
        'data-lang-choice': item.code,
        'aria-pressed': String(item.code === lang),
        onclick: () => setLanguage(item.code),
      }, h('span', {}, item.name), h('span', { class: 'language-option-check', 'aria-hidden': 'true' }, item.code === lang ? '✓' : '')));
    }
    this.sheet.body.append(form, languageButton);
  }
  open(mode = 'signin', { email = '' } = {}) {
    this.setMode(mode === 'signup' ? 'signup' : 'signin');
    this.prefillEmail(email);
    this.sheet.open();
  }
}
