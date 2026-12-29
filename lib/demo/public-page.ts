import { APP_NAME } from '@/lib/brand'
import { DEMO_SECTIONS, type DemoSection } from './public-sections'

/** Where clients write to from the demo page. */
export const DEMO_CONTACT_EMAIL = 'support@aifexis.com'

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
const FLOW: [string, string][] = [['Receive', 'By mailbox or upload'], ['Read', 'Excel, CSV or text PDF'], ['Match', 'Chemists and products'], ['Record', 'One sales ledger'], ['Calculate', 'Less any advances'], ['Approve', 'By the right people'], ['Pay', 'With its reference']]

const player = (s: DemoSection, next?: DemoSection) => `<div class="player">
  <video id="v-${s.slug}" playsinline preload="none" poster="/demo/${s.slug}.jpg" src="/demo/${s.slug}.mp4" aria-label="${esc(s.title)} video"></video>
  <button class="play" data-play="${s.slug}" aria-label="Play ${esc(s.title)}"><i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></i><span>${esc(s.title)} <em>${clock(s.seconds)}</em></span></button>
  <div class="after" hidden><button data-play="${s.slug}">Watch again</button>${next ? `<button class="main" data-play="${next.slug}">Next: ${esc(next.title)}</button>` : ''}</div>
</div>`
const narration = (s: DemoSection) => `<details><summary>Read the narration</summary><p>${s.lines.map(([t, l]) => `<button data-play="${s.slug}" data-at="${t}">${esc(l)}</button>`).join(' ')}</p></details>`
const contact = (label: string) => `<a class="cta" href="mailto:${esc(DEMO_CONTACT_EMAIL)}?subject=${encodeURIComponent(`${APP_NAME} demo`)}">${label}</a>`

/** Title and link-preview tags. The preview picture (public/demo-card.jpg) is the only demo picture anyone can open; it shows the logo only. */
export function demoMeta(site: string) {
  const title = `${APP_NAME}: product demo`
  const about = 'From distributor statement to approved settlement. See the real application in seven short videos.'
  return `<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<meta name="description" content="${esc(about)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(about)}">
${site ? `<meta property="og:url" content="${esc(site)}/demo">\n<meta property="og:image" content="${esc(site)}/demo-card.jpg">\n<meta name="twitter:card" content="summary_large_image">` : ''}
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap">`
}

/** The client demo at /demo, shown only to a verified guest (lib/demo/access.ts): one self-contained page with a video for each section.
 *  The videos show the real app with sample data. No customer data. */
export function publicDemoHtml(site: string) {
  const [first, ...rest] = DEMO_SECTIONS
  const total = Math.ceil(DEMO_SECTIONS.reduce((a, s) => a + s.seconds, 0) / 60)
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${demoMeta(site)}
<style>
:root{--ink:#14143a;--text:#474a6b;--line:#dfe1f0;--deep:#17164a;--brand:#4f46e5;--hot:#ffb25c}
*{box-sizing:border-box;min-width:0}
html{scroll-behavior:smooth;scroll-padding-top:76px}
body{margin:0;font:17px/1.6 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--text);background:#fff;-webkit-font-smoothing:antialiased;overflow-x:clip}
.wrap{max-width:1280px;margin:auto;padding-inline:clamp(18px,4vw,40px)}
h1,h2{color:var(--ink);letter-spacing:-.03em;line-height:1.1;margin:0;text-wrap:balance}
h2{font-size:clamp(28px,3.2vw,40px);font-weight:700}
p{margin:0}
button{font:inherit;cursor:pointer}
a:focus-visible,button:focus-visible,summary:focus-visible{outline:3px solid var(--hot);outline-offset:3px;border-radius:8px}
header{position:sticky;top:0;z-index:9;background:var(--deep);color:#fff}
header .wrap{display:flex;align-items:center;gap:22px;height:62px}
.logo{flex:none;display:flex;align-items:center;gap:10px;font-weight:800;font-size:19px;color:#fff;text-decoration:none;letter-spacing:-.02em}
.logo i{width:32px;height:32px;border-radius:9px;background:linear-gradient(135deg,#818cf8,#4338ca);display:grid;place-items:center;font-style:normal;font-size:17px}
nav{display:flex;gap:4px;overflow-x:auto;margin-left:auto;scrollbar-width:none}
nav a{color:#cfd1f5;text-decoration:none;font-size:14.5px;font-weight:500;padding:10px 11px;white-space:nowrap;border-radius:8px}
nav a:hover{color:#fff;background:#2a2970}
.cta{flex:none;display:inline-block;background:var(--hot);color:#2a1a05;font-weight:700;text-decoration:none;border-radius:10px;padding:10px 18px;font-size:15px;white-space:nowrap}
.hero{background:radial-gradient(900px 520px at 82% 0,#3d38ad,transparent 70%),var(--deep);color:#d6d8fb;padding-top:clamp(40px,6vw,76px)}
.hero .top{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(0,1fr);gap:20px 56px;align-items:end;margin-bottom:clamp(28px,4vw,46px)}
h1{color:#fff;font-size:clamp(38px,5vw,62px);font-weight:800;line-height:1.04}
.hero .top p{font-size:clamp(17px,1.5vw,20px)}
.hero .player{margin-bottom:-90px;box-shadow:0 30px 80px -20px rgba(10,8,50,.75)}
.player{position:relative;border-radius:16px;overflow:hidden;background:#12123a;box-shadow:0 24px 60px -24px rgba(23,22,74,.5);aspect-ratio:16/9}
video{display:block;width:100%;height:100%;object-fit:cover}
.play{position:absolute;inset:0;width:100%;border:0;background:linear-gradient(0deg,rgba(18,18,58,.78),rgba(18,18,58,.12) 55%);color:#fff;display:grid;place-items:center;text-align:left}
.play i{width:clamp(62px,8vw,92px);aspect-ratio:1;border-radius:50%;background:#fff;display:grid;place-items:center;box-shadow:0 12px 40px rgba(10,8,50,.45);transition:transform .2s}
.play:hover i{transform:scale(1.07)}
.play svg{width:46%;margin-left:6%;fill:var(--brand)}
.play span{position:absolute;left:20px;bottom:15px;font-weight:700;font-size:16px}
.play em{font-style:normal;font-weight:500;opacity:.85;margin-left:8px}
.after{position:absolute;inset:0;background:rgba(18,18,58,.86);display:flex;align-items:center;justify-content:center;gap:12px;flex-wrap:wrap;align-content:center;padding:14px}
.after button{border:1px solid #6d6bb8;background:none;color:#fff;border-radius:10px;padding:12px 20px;font-weight:600}
.after .main{background:#fff;color:var(--ink);border-color:#fff}
[hidden]{display:none!important}
.flow{padding-block:142px clamp(52px,7vw,92px)}
.flow ol{list-style:none;margin:30px 0 0;padding:0;display:grid;grid-template-columns:repeat(7,minmax(0,1fr));position:relative}
.flow ol:before{content:"";position:absolute;left:7px;right:calc(100%/7 - 7px);top:7px;height:2px;background:#c5c7ea}
.flow li{position:relative;padding:28px 12px 0 0;font-size:14.5px;line-height:1.4}
.flow li:before{content:"";position:absolute;left:0;top:0;width:16px;height:16px;border-radius:50%;background:var(--brand)}
.flow li:last-child:before{background:var(--hot)}
.flow b{display:block;color:var(--ink);font-size:18px;margin-bottom:3px}
.sec{padding-block:clamp(48px,6.5vw,92px);border-top:1px solid var(--line)}
.sec:nth-of-type(odd){background:#f5f5fd}
.sec .wrap{display:grid;grid-template-columns:minmax(0,.72fr) minmax(0,1.28fr);gap:clamp(26px,4.5vw,68px);align-items:center}
.sec.flip .player{order:-1}
.sec.flip .wrap{grid-template-columns:minmax(0,1.28fr) minmax(0,.72fr)}
.name{color:var(--brand);font-weight:700;font-size:16px;margin-bottom:10px}
.sec h2+p{margin-top:16px}
ul{list-style:none;margin:22px 0 0;padding:0}
li.pt{padding:11px 0 11px 30px;border-top:1px solid var(--line);color:var(--ink);font-weight:500;font-size:16px;line-height:1.45;position:relative}
li.pt:before{content:"";position:absolute;left:4px;top:16px;width:12px;height:6px;border:solid var(--brand);border-width:0 0 2.5px 2.5px;transform:rotate(-45deg)}
details{margin-top:12px;font-size:15px}
summary{cursor:pointer;color:var(--brand);font-weight:600;padding:8px 0}
details button{display:inline;border:0;background:none;padding:0;color:var(--text);text-align:left;font-size:15px;line-height:1.6}
details button:hover{color:var(--brand)}
.end{background:var(--deep);color:#d6d8fb;padding-block:clamp(52px,7vw,96px)}
.end h2{color:#fff;font-size:clamp(32px,4.4vw,54px);max-width:17ch}
.facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px 44px;margin:36px 0}
.facts b{display:block;color:#fff;font-size:20px;letter-spacing:-.01em;margin-bottom:4px}
.mail{margin-top:18px}.mail a{color:#fff}
.end small{display:block;font-size:14px;color:#a9abd9;margin-top:40px;padding-top:22px;border-top:1px solid #35347a}
.end small a{color:#fff}
@media(max-width:1380px){header .wrap{gap:14px}nav a{font-size:13.5px;padding:10px 7px}}
@media(max-width:1140px){nav{display:none}header .cta{margin-left:auto}}
@media(max-width:900px){nav{display:none}header .cta{margin-left:auto}.hero .top,.sec .wrap,.sec.flip .wrap,.facts{grid-template-columns:minmax(0,1fr)}.sec.flip .player{order:0}.hero .player{margin-bottom:-50px}.flow{padding-top:96px}
.flow ol{grid-template-columns:minmax(0,1fr)}.flow ol:before{left:7px;right:auto;width:2px;height:auto;top:10px;bottom:40px}.flow li{padding:0 0 18px 34px;font-size:16px}.flow li:before{top:6px}.play span{font-size:14.5px;left:14px;bottom:10px}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}.play i{transition:none}}
</style>
</head>
<body>
<header><div class="wrap"><a class="logo" href="#top"><i>${esc(APP_NAME[0])}</i>${esc(APP_NAME)}</a>
<nav aria-label="Sections">${rest.map(s => `<a href="#${s.slug}">${esc(s.title)}</a>`).join('')}</nav>${contact('Talk to us')}</div></header>
<div class="hero" id="top"><div class="wrap">
  <div class="top"><h1>From distributor statement to approved settlement</h1>
  <p>${esc(APP_NAME)} reads your distributors’ sales statements, works out each doctor’s business and shows how every medical representative is performing. See the real application in seven short videos, about ${total} minutes in all.</p></div>
  ${player(first, rest[0])}
</div></div>
<section class="flow" id="${first.slug}"><div class="wrap"><h2>${esc(first.headline)}</h2><p style="max-width:70ch;margin-top:14px">${esc(first.text)}</p>
<ol>${FLOW.map(([a, b]) => `<li><b>${a}</b>${b}</li>`).join('')}</ol>${narration(first)}</div></section>
${rest.map((s, i) => `<section class="sec${i % 2 ? ' flip' : ''}" id="${s.slug}"><div class="wrap"><div><p class="name">${esc(s.title)}</p><h2>${esc(s.headline)}</h2><p>${esc(s.text)}</p>
<ul>${s.points.map(p => `<li class="pt">${esc(p)}</li>`).join('')}</ul>${narration(s)}</div>${player(s, rest[i + 1])}</div></section>`).join('\n')}
<section class="end"><div class="wrap"><h2>Every statement read, every sale traced</h2>
<div class="facts"><p><b>Separate people for separate steps</b>Whoever authorises a payment is never the person who prepared or approved it.</p><p><b>Each role sees its own work</b>You decide what every role can see and do, down to single actions.</p><p><b>A record you can rely on</b>Every change is logged with who made it and when, and the log cannot be edited.</p></div>
${contact('Arrange a live demo')}
<p class="mail">Questions? Write to <a href="mailto:${esc(DEMO_CONTACT_EMAIL)}">${esc(DEMO_CONTACT_EMAIL)}</a></p>
<small>The videos show the real application with sample data. Velmora Pharma and the people, chemists and distributors in them are fictional. Already a customer? <a href="/login">Sign in</a></small></div></section>
<script>
{
const all = s => [...document.querySelectorAll(s)], vids = all('video');
const part = (v, c) => v.parentNode.querySelector(c);
const start = (slug, at) => {
  const v = document.getElementById('v-' + slug);
  part(v, '.play').hidden = true; part(v, '.after').hidden = true; v.controls = true;
  const b = v.getBoundingClientRect(); if (b.top < 62 || b.bottom > innerHeight) v.scrollIntoView({ block: 'center' });
  if (at !== undefined) { const seek = () => { v.currentTime = at; }; if (v.readyState) seek(); else v.addEventListener('loadedmetadata', seek, { once: true }); }
  v.play().catch(() => {});
};
all('[data-play]').forEach(b => b.addEventListener('click', () => start(b.dataset.play, b.dataset.at ? +b.dataset.at : b.closest('.after') ? 0 : undefined)));
vids.forEach(v => {
  v.addEventListener('play', () => { part(v, '.after').hidden = true; vids.forEach(o => { if (o !== v) o.pause(); }); });
  v.addEventListener('ended', () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); v.controls = false; part(v, '.after').hidden = false; });
});
}
</script>
</body>
</html>`
}
