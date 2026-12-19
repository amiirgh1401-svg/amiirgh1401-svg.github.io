// VEXORA download service worker.
//
// Why this exists: the old page fetched all 24 base64 parts in the page,
// built a ~26MB Blob and clicked a synthetic <a download> minutes after
// the tap. On Android Chrome that produced nothing at all — no entry in
// the browser's downloads. Here the tap navigates straight to
// dl/vexora-<version>.apk, this worker answers that navigation with a
// streamed attachment response, and Chrome itself runs the download with
// its native progress UI from the first byte.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  const m = url.pathname.match(/\/dl\/(vexora-[\w.-]+\.apk)$/);
  if (!m) return;
  e.respondWith(streamApk(m[1]));
});

async function fetchPart(url) {
  let err;
  for (let k = 0; k < 3; k++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error('http ' + r.status);
      const bin = atob((await r.text()).replace(/\s+/g, ''));
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch (e) {
      err = e;
      await new Promise(res => setTimeout(res, 800 * (k + 1)));
    }
  }
  throw err;
}

async function streamApk(name) {
  const base = self.registration.scope; // .../vpnapp/
  let meta = null;
  try {
    meta = await (await fetch(base + 'version.json?v=' + Date.now())).json();
  } catch (e) { /* fall through to defaults */ }
  const parts = (meta && meta.parts) || 24;
  const prefix = (meta && meta.partPrefix) || 'vexora.apk.b64.';
  const tag = meta ? '?v=' + encodeURIComponent(meta.sha256 || meta.versionName || '') : '';

  let i = 0, sent = 0;
  // Prefetch the next part while Chrome consumes the current one, so the
  // download doesn't stall between parts. One part in flight, ~1MB held.
  let next = fetchPart(base + prefix + 0 + tag);
  const stream = new ReadableStream({
    async pull(controller) {
      if (i >= parts) {
        if (meta && meta.size && sent !== meta.size) {
          controller.error(new Error('size mismatch'));
        } else {
          controller.close();
        }
        return;
      }
      try {
        const piece = await next;
        i++;
        if (i < parts) next = fetchPart(base + prefix + i + tag);
        sent += piece.length;
        controller.enqueue(piece);
      } catch (err) {
        // Failing the stream makes Chrome show a failed download the user
        // can retry, instead of silently saving a truncated APK.
        controller.error(err);
      }
    }
  });

  const headers = {
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Disposition': 'attachment; filename="' + name + '"',
    'Cache-Control': 'no-store'
  };
  if (meta && meta.size) headers['Content-Length'] = String(meta.size);
  return new Response(stream, { headers });
}
