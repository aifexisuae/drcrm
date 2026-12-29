import { APP_NAME } from '@/lib/brand'
import { DEMO_CONTACT_EMAIL, demoMeta, esc } from './public-page'

/** The page a visitor sees at /demo before their email is verified. Step 1 asks for the email, step 2 for the code. */
export function demoGateHtml(site: string, o: { step: 'email' | 'code'; email?: string; error?: string }) {
  const code = o.step === 'code', err = o.error ? `<p class="err" role="alert">${esc(o.error)}</p>` : ''
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${demoMeta(site)}
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:radial-gradient(900px 560px at 80% 0,#3d38ad,transparent 70%),#17164a;color:#d6d8fb;font:17px/1.55 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{width:100%;max-width:460px}
.logo{display:flex;align-items:center;gap:11px;color:#fff;font-weight:800;font-size:22px;letter-spacing:-.02em;margin-bottom:26px}
.logo i{width:38px;height:38px;border-radius:11px;background:linear-gradient(135deg,#818cf8,#4338ca);display:grid;place-items:center;font-style:normal;font-size:20px}
.box{background:#fff;color:#474a6b;border-radius:18px;padding:clamp(24px,6vw,36px);box-shadow:0 30px 80px -20px rgba(10,8,50,.75)}
h1{color:#14143a;font-size:28px;line-height:1.15;letter-spacing:-.025em;margin:0 0 10px}
p{margin:0}
label{display:block;color:#14143a;font-weight:600;font-size:15px;margin:22px 0 6px}
input{width:100%;font:inherit;padding:13px 14px;border:1.5px solid #c5c7ea;border-radius:10px;color:#14143a;background:#fff}
input.code{font-size:26px;letter-spacing:.32em;font-weight:700;font-variant-numeric:tabular-nums}
input:focus-visible,button:focus-visible,a:focus-visible{outline:3px solid #ffb25c;outline-offset:2px}
.go{width:100%;margin-top:16px;border:0;border-radius:10px;padding:14px;background:#4f46e5;color:#fff;font:inherit;font-weight:700;cursor:pointer}
.go:hover{background:#4338ca}
.link{border:0;background:none;color:#4f46e5;font:inherit;font-size:15px;font-weight:600;padding:8px 0;cursor:pointer;text-decoration:none}
.row{display:flex;justify-content:space-between;flex-wrap:wrap;gap:0 16px;margin-top:12px}
.err{background:#fdecec;color:#a11616;border-radius:10px;padding:11px 14px;margin-top:18px;font-size:15px}
small{display:block;font-size:14px;line-height:1.5;color:#b9bbe6;margin-top:20px}
small a{color:#fff}
</style>
</head>
<body><main>
<div class="logo"><i>${esc(APP_NAME[0])}</i>${esc(APP_NAME)}</div>
<div class="box">
${code ? `<h1>Enter your code</h1><p>If <b>${esc(o.email ?? '')}</b> has been invited, a 6-digit code is on its way. It works for 10 minutes.</p>${err}
<form method="post" action="/demo"><input type="hidden" name="step" value="code"><input type="hidden" name="email" value="${esc(o.email ?? '')}">
<label for="code">Code from the email</label><input class="code" id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required autofocus>
<button class="go">Open the demo</button></form>
<div class="row"><form method="post" action="/demo"><input type="hidden" name="step" value="email"><input type="hidden" name="email" value="${esc(o.email ?? '')}"><button class="link">Send a new code</button></form><a class="link" href="/demo">Use another email</a></div>`
: `<h1>Your private product demo</h1><p>Enter the email address we invited. We will send you a code to open the demo.</p>${err}
<form method="post" action="/demo"><input type="hidden" name="step" value="email">
<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" maxlength="254" value="${esc(o.email ?? '')}" required autofocus>
<button class="go">Send me a code</button></form>`}
</div>
<small>${code ? 'No email after a minute? Check your spam folder, then ask for a new code. ' : ''}Not invited yet, or need help? Write to <a href="mailto:${esc(DEMO_CONTACT_EMAIL)}">${esc(DEMO_CONTACT_EMAIL)}</a>. We keep a record of your email and the videos you open.</small>
</main></body>
</html>`
}
