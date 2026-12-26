const watermarkUrl = new URL('../../assets/qunda_watermark.png', import.meta.url).href;
const overlays = new WeakMap();
let initialized = false;
let assetLoadWarningShown = false;

function hasVideoSource(video) {
  return Boolean(video.currentSrc || video.getAttribute('src') || video.srcObject || video.querySelector('source[src]'));
}

function updateVideo(video) {
  if (!(video instanceof HTMLVideoElement) || !video.parentElement || video.closest('.slide')) return;
  const host = video.parentElement;
  let overlay = overlays.get(video);

  if (!overlay) {
    overlay = document.createElement('img');
    overlay.className = 'qunda-video-watermark';
    overlay.src = watermarkUrl;
    overlay.alt = '';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.decoding = 'async';
    overlay.draggable = false;
    Object.assign(overlay.style, {
      position: 'absolute',
      right: '2.5%',
      bottom: '2.5%',
      width: 'clamp(24px, 6vw, 44px)',
      maxWidth: '14%',
      height: 'auto',
      opacity: '0.82',
      objectFit: 'contain',
      background: 'transparent',
      border: '0',
      borderRadius: '0',
      boxShadow: 'none',
      pointerEvents: 'none',
      userSelect: 'none',
      zIndex: '4',
    });
    overlay.addEventListener('error', () => {
      if (assetLoadWarningShown) return;
      assetLoadWarningShown = true;
      console.error('[media] QUNDA video watermark could not be loaded.', watermarkUrl);
    }, { once: true });
    overlays.set(video, overlay);
  }

  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  if (overlay.parentElement !== host) host.append(overlay);
  const videoStyle = getComputedStyle(video);
  overlay.hidden = !hasVideoSource(video) || video.hidden
    || videoStyle.display === 'none' || videoStyle.visibility === 'hidden';
}

function updateWithin(node) {
  if (!(node instanceof Element)) return;
  if (node instanceof HTMLVideoElement) {
    updateVideo(node);
    return;
  }
  const owner = node.closest('video');
  if (owner) updateVideo(owner);
  node.querySelectorAll('video').forEach(updateVideo);
}

export function initializeVideoWatermark() {
  if (initialized) return;
  initialized = true;

  if (typeof MutationObserver !== 'function' || !document.documentElement) {
    console.error('[media] QUNDA video watermark could not initialize: DOM observation is unavailable.');
    return;
  }

  updateWithin(document.documentElement);
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'childList') {
        record.addedNodes.forEach(updateWithin);
      } else {
        updateWithin(record.target);
      }
    }
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class', 'data-kind', 'data-type', 'hidden', 'src', 'style'],
  });
  for (const eventName of ['loadedmetadata', 'playing', 'emptied']) {
    document.addEventListener(eventName, event => updateWithin(event.target), true);
  }
}
