// Device profile: decides how much work the app does, so low-end phones stay smooth and high-end ones look sharp.
const nav = typeof navigator !== 'undefined' ? navigator : {};
const connection = nav.connection || nav.mozConnection || nav.webkitConnection;
const memory = nav.deviceMemory || 4;
const cores = nav.hardwareConcurrency || 4;
const mm = typeof matchMedia !== 'undefined' ? matchMedia : query => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} });
const coarsePointer = mm('(pointer: coarse)');
const finePointer = mm('(pointer: fine)');
const deviceListeners = new Set();

function readDeviceProfile() {
  const doc = typeof document !== 'undefined' ? document : null;
  const win = typeof window !== 'undefined' ? window : {};
  const width = doc?.documentElement?.clientWidth || win.innerWidth || 1024;
  const height = doc?.documentElement?.clientHeight || win.innerHeight || 768;
  const orientation = width >= height ? 'landscape' : 'portrait';
  const touch = Number(nav.maxTouchPoints || 0) > 0 || coarsePointer.matches;
  const compactLandscapePhone = touch && orientation === 'landscape' && width < 900 && height < 520;
  const touchTablet = touch && !finePointer.matches && width < 1280;
  const tier = width < 720 || compactLandscapePhone
    ? 'phone'
    : width < 1100 || touchTablet
      ? 'tablet'
      : 'desktop';
  return { tier, orientation, touch, finePointer: finePointer.matches };
}

let profile = readDeviceProfile();

function updateDeviceProfile() {
  if (typeof document === 'undefined') return;
  const next = readDeviceProfile();
  const previous = profile;
  profile = next;
  const root = document.documentElement;
  root.dataset.device = next.tier;
  root.dataset.orientation = next.orientation;
  root.dataset.input = next.touch ? 'touch' : 'pointer';
  root.classList.toggle('device-phone', next.tier === 'phone');
  root.classList.toggle('device-tablet', next.tier === 'tablet');
  root.classList.toggle('device-desktop', next.tier === 'desktop');
  root.classList.toggle('has-touch', next.touch);
  root.classList.toggle('has-fine-pointer', next.finePointer);

  if (previous.tier !== next.tier || previous.orientation !== next.orientation
    || previous.touch !== next.touch || previous.finePointer !== next.finePointer) {
    const detail = { ...next, previous };
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('mw:devicechange', { detail }));
    deviceListeners.forEach(listener => listener(detail));
  }
}

export const device = {
  get tier() { return profile.tier; },
  get isPhone() { return profile.tier === 'phone'; },
  get isTablet() { return profile.tier === 'tablet'; },
  get isDesktop() { return profile.tier === 'desktop'; },
  get orientation() { return profile.orientation; },
  get touch() { return profile.touch; },
  get finePointer() { return profile.finePointer; },
  subscribe(listener) {
    deviceListeners.add(listener);
    return () => deviceListeners.delete(listener);
  },
  get saveData() { return Boolean(connection?.saveData) || /(^|-)2g$/.test(connection?.effectiveType || ''); },
  get slowNetwork() { return this.saveData || /^(?:2g|slow-2g)$/i.test(connection?.effectiveType || ''); },
  lowEnd: memory <= 2 || (cores <= 4 && memory <= 3),
  get reducedMotion() { return mm('(prefers-reduced-motion: reduce)').matches; },
  /** Slides kept mounted on each side of the active one. */
  get windowRadius() { return this.lowEnd || this.saveData ? 1 : 2; },
  /** Image width to request for a full-screen slide. */
  get mediaWidth() {
    const dpr = Math.min(typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1, this.lowEnd || this.slowNetwork ? 1.5 : 2.5);
    const w = typeof innerWidth !== 'undefined' ? innerWidth : 1024;
    return Math.min(1440, Math.ceil((w * dpr) / 120) * 120);
  },
};

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  updateDeviceProfile();
  window.addEventListener('resize', updateDeviceProfile, { passive: true });
  window.addEventListener('orientationchange', updateDeviceProfile, { passive: true });
  window.visualViewport?.addEventListener('resize', updateDeviceProfile, { passive: true });
  for (const query of [coarsePointer, finePointer]) {
    if (query.addEventListener) query.addEventListener('change', updateDeviceProfile);
    else query.addListener?.(updateDeviceProfile);
  }

  connection?.addEventListener?.('change', () => {
    document.documentElement.toggleAttribute('data-save-data', device.saveData);
    window.dispatchEvent(new Event('mw:networkchange'));
  });
  document.documentElement.toggleAttribute('data-low-end', device.lowEnd);
}
