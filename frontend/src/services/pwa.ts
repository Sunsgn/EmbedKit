type UpdateListener = (available: boolean) => void;

let registration: ServiceWorkerRegistration | null = null;
let availableVersion = '';
const listeners = new Set<UpdateListener>();
const notify = (available: boolean) => listeners.forEach(listener => listener(available));

async function checkBuildVersion() {
  const response = await fetch(`${import.meta.env.BASE_URL}version.json?check=${Date.now()}`, { cache: 'no-store' });
  if (!response.ok) return;
  const value = await response.json() as { schemaVersion?: unknown; version?: unknown };
  if (value.schemaVersion !== 1 || typeof value.version !== 'string' || !value.version || value.version === __EMBEDKIT_BUILD_VERSION__) return;
  availableVersion = value.version;
  notify(true);
}

export function subscribePwaUpdate(listener: UpdateListener) {
  listeners.add(listener);
  listener(Boolean(registration?.waiting));
  return () => { listeners.delete(listener); };
}

export async function registerPwa() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  registration = await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL, updateViaCache: 'none' });
  if (registration.waiting) notify(true);
  registration.addEventListener('updatefound', () => {
    const worker = registration?.installing;
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker.controller) notify(true);
    });
  });
  await checkBuildVersion().catch(() => undefined);
  window.setInterval(() => void checkBuildVersion().catch(() => undefined), 5 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void checkBuildVersion().catch(() => undefined); });
}

export function activatePwaUpdate() {
  if (!registration?.waiting) {
    if (!availableVersion) return;
    const url = new URL(window.location.href);
    url.searchParams.set('app-version', availableVersion);
    window.location.replace(url);
    return;
  }
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });
  registration.waiting.postMessage({ type: 'SKIP_WAITING' });
}
