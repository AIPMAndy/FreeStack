import { locale, messages } from './messages.ts'

export function commerceSetupPage(request: Request) {
  const url = new URL(request.url)
  const language = locale(url.searchParams.get('lang'))
  const copy = messages[language]
  return new Response(`<!doctype html><html lang="${language}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${copy.setup}</title><style>
:root{color-scheme:light dark;--bg:#ffffff;--fg:#171717;--muted:#52525b;--surface:#f4f4f5;--border:#e4e4e7;--accent:#171717}
@media(prefers-color-scheme:dark){:root{--bg:#0a0a0b;--fg:#f4f4f5;--muted:#a1a1aa;--surface:#18181b;--border:#27272a;--accent:#f4f4f5}}
body{max-width:44rem;margin:3rem auto;padding:0 1.25rem;font:15px/1.68 -apple-system,BlinkMacSystemFont,"SF Pro Text",Inter,"PingFang SC",sans-serif;color:var(--fg);background:var(--bg)}
h1{font:600 32px/1.2 -apple-system,BlinkMacSystemFont,"SF Pro Display",Inter,sans-serif;letter-spacing:-.03em;margin:1rem 0 .75rem}
p{color:var(--muted);margin:0 0 1rem}
a{color:var(--accent);text-underline-offset:3px;font-weight:500}
pre{padding:18px 20px;border:1px solid var(--border);background:var(--surface);border-radius:10px;white-space:pre-wrap;overflow-wrap:anywhere;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;background:var(--surface);padding:2px 6px;border-radius:5px}
</style><main><a href="/account?lang=${language}">← ${copy.navigation}</a><h1>${copy.setup}</h1>
<p>${copy.setupLocal}</p><pre>pnpm install
node commerce/local.mjs</pre>
<p>${copy.localPayments}</p><p>${copy.setupMail}</p><p>${copy.setupPayment}</p>
<code>commerce/setup${language === 'zh' ? '.zh-CN' : ''}.md</code><p style="margin-top:1.5rem"><a href="/">${copy.back}</a></p></main></html>`, {
    headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" },
  })
}
