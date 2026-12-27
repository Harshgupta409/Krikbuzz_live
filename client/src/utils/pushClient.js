export function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isWebPushSupported() {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export async function fetchPushConfig(apiBase) {
  try {
    const res = await fetch(`${apiBase}/api/push/public-key`);
    if (!res.ok) {
      return { enabled: false, publicKey: null };
    }
    const data = await res.json();
    return {
      enabled: Boolean(data?.enabled && data?.publicKey),
      publicKey: data?.publicKey || null,
    };
  } catch {
    return { enabled: false, publicKey: null };
  }
}

export async function subscribeToWicketPush(apiBase, publicKey, matchId, authToken) {
  if (!isWebPushSupported()) {
    return { ok: false, reason: 'unsupported' };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return { ok: false, reason: permission };
  }

  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  const headers = { 'Content-Type': 'application/json' };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  const res = await fetch(`${apiBase}/api/push/subscribe`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      subscription: sub.toJSON(),
      matchId,
    }),
  });

  if (!res.ok) {
    let message = 'Could not enable push notifications.';
    try {
      const errData = await res.json();
      if (errData?.error) message = errData.error;
    } catch {
      // ignore parse errors
    }
    return { ok: false, reason: 'server_error', error: message };
  }

  return { ok: true, subscription: sub };
}

export async function unsubscribeFromWicketPush(apiBase) {
  if (!isWebPushSupported()) {
    return { ok: false };
  }

  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) {
    return { ok: true };
  }

  try {
    await fetch(`${apiBase}/api/push/unsubscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    });
  } catch {
    // Best-effort server cleanup
  }

  await sub.unsubscribe();
  return { ok: true };
}
