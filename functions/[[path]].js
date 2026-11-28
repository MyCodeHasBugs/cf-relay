/**
 * Cloudflare Pages Function - relay + egress probe + X reverse proxy
 *
 * Endpoints:
 *   GET  /                 -> info page
 *   GET  /whoami           -> what Cloudflare egress looks like
 *   GET  /proxy?url=<enc>  -> fetch an arbitrary https URL
 *   POST /proxy?url=<enc>  -> same, forwards method/body
 *   ANY  /x/*              -> transparent X.com reverse proxy
 *
 * Only https:// targets are allowed. Private address ranges are rejected.
 */

const PRIVATE = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^localhost$/i,
];

function allowed(target) {
  try {
    const u = new URL(target);
    if (u.protocol !== 'https:') return false;
    if (PRIVATE.some((re) => re.test(u.hostname))) return false;
    return true;
  } catch {
    return false;
  }
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
};

export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }

  // ---------------------------------------------------------- /whoami
  if (url.pathname === '/whoami') {
    // Ask an echo service what address it sees coming from Cloudflare.
    const out = {};
    for (const probe of [
      'https://api.ipify.org?format=json',
      'https://ipinfo.io/json',
      'https://cloudflare.com/cdn-cgi/trace',
    ]) {
      try {
        const r = await fetch(probe, { headers: { 'user-agent': 'cf-pages-probe' } });
        const t = await r.text();
        out[probe] = t.slice(0, 900);
      } catch (e) {
        out[probe] = 'ERR ' + e.message;
      }
    }
    return new Response(JSON.stringify(out, null, 2), {
      headers: { 'content-type': 'application/json; charset=utf-8', ...CORS },
    });
  }

  // ---------------------------------------------------------- /proxy
  if (url.pathname === '/proxy') {
    const target = url.searchParams.get('url');
    if (!target) {
      return new Response('missing ?url=', { status: 400, headers: CORS });
    }
    if (!allowed(target)) {
      return new Response('target rejected (https only, no private ranges)', {
        status: 400,
        headers: CORS,
      });
    }

    const init = {
      method: request.method,
      redirect: 'follow',
      headers: {},
    };
    // keep useful headers only
    for (const h of ['authorization', 'content-type', 'accept', 'openai-organization', 'openai-beta']) {
      const v = request.headers.get(h);
      if (v) init.headers[h] = v;
    }
    init.headers['user-agent'] = request.headers.get('user-agent') || 'cf-pages-proxy';
    if (!['GET', 'HEAD'].includes(request.method)) {
      init.body = request.body;
    }

    try {
      const res = await fetch(target, init);
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
      headers.delete('content-encoding');
      headers.delete('content-length');
      return new Response(res.body, { status: res.status, headers });
    } catch (e) {
      return new Response('upstream error: ' + e.message, { status: 502, headers: CORS });
    }
  }

  // ---------------------------------------------------------- /x/*
  // Transparent reverse proxy for X.com. Forwards the request to the real
  // X servers from Cloudflare's US egress, keeping cookies intact.
  // Usage: https://<project>.pages.dev/x/i/flow/signup
  //        https://<project>.pages.dev/x/api/1.1/guest/activate.json
  if (url.pathname.startsWith('/x/') || url.pathname === '/x') {
    // map /x/<path> -> https://x.com/<path>
    // /x/api/...   -> https://api.x.com/...
    let xPath = url.pathname.replace(/^\/x/, '') || '/';
    let targetHost = 'x.com';
    if (xPath.startsWith('/api/')) {
      targetHost = 'api.x.com';
      xPath = xPath.replace(/^\/api/, '') || '/';
    }
    const targetUrl = `https://${targetHost}${xPath}${url.search}`;

    // forward every header except host and content-length
    const fwdHeaders = new Headers();
    for (const [k, v] of request.headers) {
      const lower = k.toLowerCase();
      if (['host', 'content-length', 'cf-connecting-ip', 'cf-ray', 'cf-visitor', 'x-forwarded-for', 'x-forwarded-proto'].includes(lower)) continue;
      fwdHeaders.set(k, v);
    }
    fwdHeaders.set('host', targetHost);
    fwdHeaders.set('user-agent', request.headers.get('user-agent') || 'Mozilla/5.0');

    const init = {
      method: request.method,
      headers: fwdHeaders,
      redirect: 'manual',
    };
    if (!['GET', 'HEAD'].includes(request.method)) {
      init.body = request.body;
    }

    try {
      const res = await fetch(targetUrl, init);
      const resHeaders = new Headers(res.headers);
      // rewrite Location headers so redirects stay on our domain
      const loc = resHeaders.get('location');
      if (loc) {
        resHeaders.set('location', loc.replace(/https?:\/\/(api\.)?x\.com/g, (m) => {
          return m.includes('api.') ? url.origin + '/x/api' : url.origin + '/x';
        }));
      }
      // strip x.com domain from Set-Cookie so cookies are set on our domain
      const cookies = res.headers.getAll('set-cookie');
      resHeaders.delete('set-cookie');
      for (const c of cookies) {
        resHeaders.append('set-cookie', c.replace(/domain=\.?(api\.)?x\.com/gi, 'domain=' + url.hostname));
      }
      for (const [k, v] of Object.entries(CORS)) resHeaders.set(k, v);
      resHeaders.delete('content-encoding');
      resHeaders.delete('content-length');
      return new Response(res.body, { status: res.status, headers: resHeaders });
    } catch (e) {
      return new Response('X proxy error: ' + e.message, { status: 502, headers: CORS });
    }
  }

  // ---------------------------------------------------------- info page
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>cf relay</title>
<style>body{font:14px/1.7 ui-monospace,Consolas,monospace;max-width:760px;margin:40px auto;padding:0 20px;background:#111;color:#ddd}
code{background:#222;padding:2px 6px;border-radius:4px;color:#7fd}h1{font-size:18px}a{color:#6af}</style>
<h1>Cloudflare Pages relay</h1>
<p>Endpoints:</p>
<ul>
  <li><code>/whoami</code> - shows the egress identity Cloudflare presents to the internet</li>
  <li><code>/proxy?url=&lt;urlencoded target&gt;</code> - fetch an https URL through Cloudflare</li>
  <li><code>/x/*</code> - transparent X.com reverse proxy (US egress)</li>
</ul>
<p>Example:</p>
<pre><code>/proxy?url=https%3A%2F%2Fapi.openai.com%2Fv1%2Fmodels
/x/i/flow/signup</code></pre>
<p>Only <code>https://</code> targets. Private ranges rejected.</p>`,
    { headers: { 'content-type': 'text/html; charset=utf-8', ...CORS } }
  );
}
