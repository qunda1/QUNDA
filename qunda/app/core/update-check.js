const VERSION_URL = new URL('../app-version.json', import.meta.url);

export async function checkDeployment(deploymentId, fetchImpl = fetch) {
  if (typeof deploymentId !== 'string' || !deploymentId) return null;
  const etagKey = 'qunda_version_etag';
  const lastETag = typeof localStorage !== 'undefined' ? localStorage.getItem(etagKey) : null;
  const headers = { Accept: 'application/json' };
  if (lastETag) headers['If-None-Match'] = lastETag;

  let response;
  try {
    response = await fetchImpl(VERSION_URL, { cache: 'no-store', headers });
  } catch {
    throw new Error('Version check failed (network error).');
  }

  if (response.status === 304) return null;
  if (!response.ok) throw new Error(`Version check failed (${response.status}).`);

  const newETag = response.headers.get('ETag');
  if (newETag && typeof localStorage !== 'undefined') {
    localStorage.setItem(etagKey, newETag);
  }

  const remote = await response.json();
  if (typeof remote?.buildId !== 'string' || !remote.buildId) throw new Error('Deployment version response is invalid.');
  return remote.buildId === deploymentId ? null : remote.buildId;
}

function hasActiveCameraOrEditor() {
  if (typeof document === 'undefined') return false;
  const activeStudio = document.querySelector('.creator-studio-sheet:not([hidden]), .creator-photo-editor:not([hidden]), .creator-shutter.is-recording');
  const activeVideo = document.querySelector('video[autoplay]');
  return Boolean(activeStudio || activeVideo);
}

function registerWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (typeof navigator.storage?.persist === 'function') {
    navigator.storage.persist().then(persisted => {
      if (!persisted) console.info('[offline-cache] browser did not grant persistent storage; cached content may be evicted');
    }).catch(error => console.warn('[offline-cache] persistent storage request failed', error));
  }
  return navigator.serviceWorker.register(new URL('../../sw.js', import.meta.url), { updateViaCache: 'none' });
}

export function startUpdateCheck() {
  let registrationPromise;
  const getRegistration = () => {
    if (!registrationPromise) {
      registrationPromise = registerWorker()?.catch(error => {
        registrationPromise = undefined;
        throw error;
      });
    }
    return registrationPromise;
  };

  let checking = false;
  const check = async () => {
    if (checking || !navigator.onLine) return;
    if (hasActiveCameraOrEditor()) {
      // Defer update check while active camera/editor state is running (do not interrupt user)
      return;
    }
    checking = true;
    try {
      const registration = await getRegistration();
      await registration?.update();
    } catch {
      // Offline and transient update-check errors are retried on reconnect or foreground.
    } finally {
      checking = false;
    }
  };

  // ONLY on app launch and resume (never every 2s, no setInterval)
  void getRegistration()?.catch(() => {});
  void check();

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void check();
    }
  });

  window.addEventListener('focus', () => {
    void check();
  });
}
