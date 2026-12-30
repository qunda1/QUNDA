// Sign-in sheet (email + password through supabase-js, loaded only when this opens).
import { t, lang, languages, setLanguage } from '../core/i18n.js';
import { auth, beginGoogleOAuth, supabase } from '../core/net.js';
import { normalizeAuthEmail, authErrorMessage, isInvalidCredentialsError } from '../core/auth-errors.js';
import { bus } from '../core/events.js';
import { Sheet } from './sheet.js';
import { h, icon, toast } from './dom.js';
import { displayNameFromEmail as deriveNameFromEmail } from '../data/usernames.js';
import { ensureUserProfile } from '../data/profiles.js';
import { ForgotPasswordSheet } from './forgot-password-sheet.js';

function describeAuthError(error) {
  return authErrorMessage(error);
}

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

function fieldError(input) {
  if (input.validity.valueMissing) {
    return t('authFieldRequired').replace('{field}', input.getAttribute('aria-label') || t('authThisField'));
  }
  if (input.validity.typeMismatch) return t('authInvalidEmail');
  if (input.validity.tooShort) return t('passwordRule');
  return '';
}

export class AuthSheet {
  constructor() {
    this.sheet = new Sheet({ title: t('signIn'), className: 'auth-sheet', onClose: () => this.#stop() });
    this.viewportListener = null;
    const email = h('input', {
      id: 'auth-email', class: 'field', type: 'email', autocomplete: 'email username', autofillHint: 'email', inputmode: 'email', autocapitalize: 'none',
      placeholder: t('emailPlaceholder'),
      'aria-label': t('email'), required: true,
      disabled: false, readOnly: false,
    });
    this.emailInput = email;
    const password = h('input', {
      id: 'auth-password', class: 'field', type: 'password', autocomplete: 'off',
      placeholder: t('passwordPlaceholder'), 'aria-label': t('password'), required: true,
    });
    const confirmPassword = h('input', {
      id: 'auth-confirm-password', class: 'field', type: 'password', autocomplete: 'off',
      placeholder: t('confirmPasswordPlaceholder'), 'aria-label': t('confirmPassword'),
    });
    for (const input of [email, password, confirmPassword]) {
      input.addEventListener('focus', () => {
        this.#updateKeyboardInset();
        setTimeout(() => input.scrollIntoView?.({ block: 'center', behavior: 'smooth' }), 150);
      });
    }
      id: 'auth-confirm-password', class: 'field', type: 'password', autocomplete: 'off',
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
    const showInlineMessage = (text, kind = 'status') => {
      delete message.dataset.i18n;
      message.textContent = text;
      message.dataset.kind = kind;
      message.setAttribute('role', kind === 'error' ? 'alert' : 'status');
      message.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
    };
    const showInlineError = error => {
      const userMessage = authErrorMessage(error);
      showInlineMessage(userMessage, 'error');
      toast(userMessage);

      if (password.type === 'text') {
        password.type = 'password';
        const toggle = password.parentElement?.querySelector('.auth-password-toggle');
        if (toggle) {
          toggle.setAttribute('aria-label', t('showPassword'));
          toggle.setAttribute('aria-pressed', 'false');
        }
      }

      if (isInvalidCredentialsError(error) || mode === 'signin') {
        email.setAttribute('aria-invalid', 'true');
        password.setAttribute('aria-invalid', 'true');

        emailWrap.classList.remove('auth-field-shake');
        passwordWrap.classList.remove('auth-field-shake');
        void emailWrap.offsetWidth;
        emailWrap.classList.add('auth-field-shake');
        passwordWrap.classList.add('auth-field-shake');
      }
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
          showInlineError(error);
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
    };
    document.addEventListener('mw:languagechange', updateFormLanguage);
    for (const input of fieldErrors.keys()) {
      input.addEventListener('blur', () => {
        if (input === password && input.type === 'text') {
          input.type = 'password';
          const toggle = input.parentElement?.querySelector('.auth-password-toggle');
          if (toggle) {
            toggle.setAttribute('aria-label', t('showPassword'));
            toggle.setAttribute('aria-pressed', 'false');
          }
        }
        validate(input);
      });
      input.addEventListener('input', () => {
        emailWrap.classList.remove('auth-field-shake');
        passwordWrap.classList.remove('auth-field-shake');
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
      password.minLength = creating ? 8 : 0;
      password.placeholder = t(creating ? 'newPasswordPlaceholder' : 'passwordPlaceholder');
      forgotPassword.hidden = creating;
      forgotPassword.disabled = creating;
      google.hidden = false;
      authDivider.hidden = false;
      policyLink.hidden = false;
      message.textContent = '';
      delete message.dataset.i18n;
      delete message.dataset.kind;
      message.setAttribute('role', 'status');
      message.setAttribute('aria-live', 'polite');
      emailWrap.classList.remove('auth-field-shake');
      passwordWrap.classList.remove('auth-field-shake');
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
      autocomplete: 'off',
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
          showInlineError(error);
          invalidField.focus({ preventScroll: true });
          return;
        }
        submit.disabled = true;
        signInMode.disabled = true;
        signUpMode.disabled = true;
        google.disabled = true;
        forgotPassword.disabled = true;
        submit.dataset.loading = 'true';
        message.dataset.i18n = 'loading';
        message.dataset.kind = 'status';
        message.setAttribute('role', 'status');
        message.setAttribute('aria-live', 'polite');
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
          if (mode === 'signup' && !data?.session && data?.user) {
            password.value = '';
            confirmPassword.value = '';
            showInlineMessage(t('authEmailNotConfirmed'), 'success');
            return;
          }
          if (!data?.session) throw new Error('Supabase returned HTTP 200 without an authenticated session.');
          if (mode === 'signup') {
            const user = data.user || data.session.user;
            if (user) void ensureUserProfile(sb, user).catch(profileError => {
              console.warn('[auth] signup profile could not be initialized', profileError);
            });
          }
          password.value = '';
          confirmPassword.value = '';
          delete message.dataset.i18n;
          message.textContent = '';
          this.sheet.close();
          toast(mode === 'signup' ? t('accountCreated') : '✓');
        } catch (error) {
          console.warn('[auth] signup or sign-in failed', {
            code: error?.code || error?.error_code || '',
            status: error?.status || 0,
          });
          showInlineError(error);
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
    message,
    emailWrap,
    passwordWrap,
    confirmPasswordWrap,
    forgotPassword,
    submit,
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
  #updateKeyboardInset() {
    const vv = window.visualViewport;
    if (!vv) return;
    const kbHeight = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    const kbValue = `${Math.max(0, kbHeight)}px`;
    this.sheet.panel?.style.setProperty('--kb-height', kbValue);
    document.documentElement.style.setProperty('--kb-height', kbValue);
  }

  #stop() {
    if (this.viewportListener) {
      window.visualViewport?.removeEventListener('resize', this.viewportListener);
      window.visualViewport?.removeEventListener('scroll', this.viewportListener);
      this.viewportListener = null;
    }
    this.sheet.panel?.style.removeProperty('--kb-height');
    document.documentElement.style.removeProperty('--kb-height');
  }

  open(mode = 'signin', { email = '' } = {}) {
    this.setMode(mode === 'signup' ? 'signup' : 'signin');
    const suggestedEmail = email || (typeof localStorage !== 'undefined' ? localStorage.getItem('mw_user_email') : '') || '';
    if (suggestedEmail) {
      this.prefillEmail(suggestedEmail);
    } else if (typeof navigator !== 'undefined' && navigator.credentials?.get) {
      navigator.credentials.get({ password: true, unauthenticated: true, signal: AbortSignal.timeout(1500) }).then(cred => {
        if (cred?.id && !email && !this.emailInput.value) {
          this.prefillEmail(cred.id);
        }
      }).catch(() => {});
    }
    this.emailInput.disabled = false;
    this.emailInput.readOnly = false;
    this.sheet.open();
    this.viewportListener = () => this.#updateKeyboardInset();
    window.visualViewport?.addEventListener('resize', this.viewportListener);
    window.visualViewport?.addEventListener('scroll', this.viewportListener);
    this.#updateKeyboardInset();
  }
}
