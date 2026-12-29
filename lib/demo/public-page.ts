import { APP_NAME } from '@/lib/brand'
import { DEMO_SECTIONS } from './public-sections'

/** Where clients write to from the demo page. */
export const DEMO_CONTACT_EMAIL = 'support@aifexis.com'

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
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

/** The client demo at /demo, shown only to a verified guest (lib/demo/access.ts): a guided tour with one step on screen at a time.
 *  The videos show the real app with sample data. No customer data. */
export function publicDemoHtml(site: string) {
  const total = Math.ceil(DEMO_SECTIONS.reduce((a, s) => a + s.seconds, 0) / 60), n = DEMO_SECTIONS.length
  const steps = DEMO_SECTIONS.map(s => ({ slug: s.slug, title: s.title, time: clock(s.seconds), headline: s.headline, text: s.text, points: s.points, lines: s.lines }))
  const mail = `mailto:${esc(DEMO_CONTACT_EMAIL)}?subject=${encodeURIComponent(`${APP_NAME} demo`)}`
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${demoMeta(site)}
<style>
*{box-sizing:border-box;min-width:0}
[hidden]{display:none!important}
body{margin:0;min-height:100vh;background:#17164a;color:#d6d8fb;font:16px/1.5 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
button{font:inherit;cursor:pointer}
a:focus-visible,button:focus-visible,summary:focus-visible{outline:3px solid #ffb25c;outline-offset:3px;border-radius:10px}
header{border-bottom:1px solid #34337a}
.wrap{max-width:1500px;margin:auto;padding-inline:clamp(16px,2.6vw,40px)}
header .wrap{display:flex;align-items:center;justify-content:space-between;gap:12px 20px;padding-block:12px}
.logo{display:flex;align-items:center;gap:10px;color:#fff;font-weight:800;font-size:19px;letter-spacing:-.02em}
.logo i{width:32px;height:32px;border-radius:9px;background:#4f46e5;display:grid;place-items:center;font-style:normal;font-size:17px}
.count{margin-left:auto;color:#fff;font-weight:600}
.cta{background:#ffb25c;color:#2a1a05;font-weight:700;text-decoration:none;border-radius:10px;padding:10px 18px;white-space:nowrap}
.cta:hover{background:#ffc27f}
main{display:grid;grid-template-columns:minmax(0,310px) minmax(0,1fr);gap:28px 40px;padding-block:24px 40px;align-items:start}
h2{margin:0;color:#fff;font-size:20px;letter-spacing:-.01em}
p{margin:0}
aside p{font-size:15px;margin:4px 0 14px}
ol{list-style:none;margin:0;padding:0;display:grid;gap:4px}
ol button{display:flex;align-items:center;gap:13px;width:100%;min-height:54px;text-align:left;border:0;border-radius:12px;padding:8px 12px;background:none;color:#c6c8f3}
ol button:hover{background:#24236a}
ol i{flex:none;width:32px;height:32px;border-radius:50%;display:grid;place-items:center;border:2px solid #6d6bb8;font-style:normal;font-weight:700;font-size:15px}
ol b{flex:1;font-weight:600;font-size:15.5px;line-height:1.3}
ol time{font-size:14px;font-variant-numeric:tabular-nums}
ol .now{background:#33319a;color:#fff}
ol .now i{background:#fff;border-color:#fff;color:#17164a}
ol .done i{background:#ffb25c;border-color:#ffb25c;color:#2a1a05}
.step{color:#ffb25c;font-weight:700}
h1{margin:2px 0 14px;color:#fff;font-size:clamp(26px,2.6vw,36px);line-height:1.12;letter-spacing:-.025em}
.box{position:relative;aspect-ratio:16/9;width:min(100%,calc((100vh - 262px)*16/9));min-width:min(100%,560px);border-radius:16px;overflow:hidden;background:#0f0e38}
video{display:block;width:100%;height:100%}
.play,.end{position:absolute;inset:0;width:100%;border:0;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;text-align:center;padding:16px}
.play{background:rgba(18,18,58,.45)}
.play i{width:clamp(62px,7vw,88px);aspect-ratio:1;border-radius:50%;background:#fff;display:grid;place-items:center;transition:transform .2s}
.play:hover i{transform:scale(1.07)}
.play svg{width:46%;margin-left:6%;fill:#4f46e5}
.play span{font-weight:700;font-size:clamp(16px,1.5vw,19px);background:#17164a;border-radius:10px;padding:8px 18px}
.end{background:rgba(18,18,58,.92)}
.end strong{font-size:clamp(20px,2.2vw,28px);letter-spacing:-.02em}
.main{border:0;border-radius:12px;background:#ffb25c;color:#2a1a05;font-weight:700;font-size:clamp(16px,1.4vw,18px);padding:14px 26px;text-decoration:none}
.main:hover{background:#ffc27f}
.nav .main{background:#4f46e5;color:#fff}.nav .main:hover{background:#5d55f0}
.quiet{border:1px solid #6d6bb8;border-radius:12px;background:none;color:#fff;font-weight:600;padding:12px 20px}
.quiet:hover{background:#24236a}
.quiet:disabled{opacity:.4;cursor:default}
.nav{display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap;margin-top:14px}
.info{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:14px 44px;margin-top:22px;padding-top:22px;border-top:1px solid #34337a;font-size:17px}
.info h3{margin:0 0 6px;color:#fff;font-size:21px;letter-spacing:-.015em}
ul{margin:0;padding:0;list-style:none;display:grid;gap:9px;font-size:16px;color:#fff}
li.pt{position:relative;padding-left:26px}
li.pt:before{content:"";position:absolute;left:2px;top:6px;width:12px;height:6px;border:solid #ffb25c;border-width:0 0 2.5px 2.5px;transform:rotate(-45deg)}
details{grid-column:1/-1;font-size:15.5px}
summary{cursor:pointer;color:#fff;font-weight:600;padding:8px 0;width:fit-content}
details button{display:inline;border:0;background:none;padding:0;color:#d6d8fb;text-align:left}
details button:hover{color:#ffb25c}
footer{border-top:1px solid #34337a;font-size:14px;color:#b9bbe6}
footer .wrap{padding-block:18px 28px}
footer a{color:#fff}
.vis{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
@media(max-width:940px){main{grid-template-columns:minmax(0,1fr)}.stage{order:-1}.box{width:100%;min-width:0}.nav .main{flex:1 1 240px}aside{border-top:1px solid #34337a;padding-top:20px}}
@media(max-width:640px){.info{grid-template-columns:minmax(0,1fr)}.play{gap:10px}.end{gap:10px;padding:10px}.end p{display:none}.count{font-size:14px}.cta{padding:9px 13px;font-size:14.5px}}
@media(prefers-reduced-motion:reduce){.play i{transition:none}}
</style>
</head>
<body>
<header><div class="wrap"><div class="logo"><i>${esc(APP_NAME[0])}</i>${esc(APP_NAME)}</div><div class="count" id="count"></div><a class="cta" href="${mail}">Talk to us</a></div></header>
<main class="wrap">
<aside aria-label="Steps"><h2>The tour, in ${n} steps</h2><p>Start with step 1 and follow the button. About ${total} minutes.</p>
<ol id="list">${DEMO_SECTIONS.map((s, i) => `<li><button data-i="${i}"><i>${i + 1}</i><b>${esc(s.title)}</b><time>${clock(s.seconds)}</time></button></li>`).join('')}</ol></aside>
<section class="stage" aria-label="Current step">
<div class="step" id="step"></div><h1 id="title" tabindex="-1"></h1>
<div class="box"><video id="v" playsinline preload="none"></video>
<button class="play" id="play"><i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></i><span id="playtext"></span></button>
<div class="end" id="end" hidden><strong id="endtitle"></strong><p id="endtext"></p><button class="main" id="endnext"></button><a class="main" id="endmail" href="${mail}" hidden>Arrange a live demo</a><button class="quiet" id="again">Watch again</button></div></div>
<div class="nav"><button class="quiet" id="back">Back</button><button class="main" id="next"></button></div>
<div class="info"><div><h3 id="headline"></h3><p id="text"></p></div><ul id="points"></ul><details><summary>Read the narration</summary><p id="lines"></p></details></div>
<div class="vis" id="say" aria-live="polite"></div>
</section>
</main>
<footer><div class="wrap">The videos show the real application with sample data. Velmora Pharma and the people, chemists and distributors in them are fictional. Questions? Write to <a href="${mail}">${esc(DEMO_CONTACT_EMAIL)}</a>. Already a customer? <a href="/login">Sign in</a></div></footer>
<script>
{
const S = ${JSON.stringify(steps).replace(/</g, '\\u003c')};
const $ = id => document.getElementById(id), v = $('v'), list = [...document.querySelectorAll('#list button')], last = S.length - 1;
let seen = {}, at = 0;
// Remembers the finished steps in this browser only, so a visitor who comes back continues where they stopped.
try { seen = JSON.parse(localStorage.getItem('demo-seen')) || {}; } catch {}
const nextLabel = () => at === last ? 'Back to step 1' : 'Next: step ' + (at + 2) + ', ' + S[at + 1].title;
const marks = () => {
  const n = S.filter(s => seen[s.slug]).length;
  $('count').textContent = n + ' of ' + S.length + ' watched';
  list.forEach((b, i) => {
    const done = !!seen[S[i].slug];
    b.className = (i === at ? 'now ' : '') + (done ? 'done' : '');
    b.firstChild.textContent = done ? '\u2713' : i + 1;
    b.setAttribute('aria-label', 'Step ' + (i + 1) + ', ' + S[i].title + (done ? ', watched' : ''));
    if (i === at) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
  });
};
const show = i => {
  at = i; const s = S[i];
  v.pause(); v.controls = false; v.poster = '/demo/' + s.slug + '.jpg'; v.src = '/demo/' + s.slug + '.mp4';
  $('step').textContent = 'Step ' + (i + 1) + ' of ' + S.length; $('title').textContent = s.title;
  $('playtext').textContent = i === 0 && !seen[s.slug] ? 'Start here: play step 1' : 'Play step ' + (i + 1);
  $('play').hidden = false; $('end').hidden = true;
  $('headline').textContent = s.headline; $('text').textContent = s.text;
  $('points').replaceChildren(...s.points.map(t => { const l = document.createElement('li'); l.className = 'pt'; l.textContent = t; return l; }));
  $('lines').replaceChildren(...s.lines.flatMap(([t, words]) => { const b = document.createElement('button'); b.textContent = words; b.onclick = () => play(t); return [b, ' ']; }));
  $('next').textContent = nextLabel(); $('back').disabled = i === 0;
  marks();
  history.replaceState(null, '', '#' + s.slug);
};
const play = t => {
  $('play').hidden = true; $('end').hidden = true; v.controls = true;
  if (t !== undefined) { const seek = () => { v.currentTime = t; }; if (v.readyState) seek(); else v.addEventListener('loadedmetadata', seek, { once: true }); }
  v.play().catch(() => { if (v.paused && !v.currentTime) { $('play').hidden = false; v.controls = false; } });
};
const top = () => { if (document.querySelector('.stage').getBoundingClientRect().top < 0 || innerWidth <= 940) document.querySelector('.stage').scrollIntoView({ block: 'start' }); };
const step = i => { show(i); top(); $('say').textContent = 'Step ' + (i + 1) + ', ' + S[i].title; play(); };
list.forEach((b, i) => { b.onclick = () => step(i); });
$('play').onclick = () => play();
$('again').onclick = () => play(0);
$('next').onclick = $('endnext').onclick = () => step(at === last ? 0 : at + 1);
$('back').onclick = () => step(at - 1);
v.onended = () => {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else if (v.webkitDisplayingFullscreen) v.webkitExitFullscreen();
  seen[S[at].slug] = 1; try { localStorage.setItem('demo-seen', JSON.stringify(seen)); } catch {}
  marks(); v.controls = false; $('end').hidden = false;
  const all = S.every(s => seen[s.slug]), end = at === last;
  $('endtitle').textContent = all ? 'You have seen the whole tour' : 'Step ' + (at + 1) + ' done';
  $('endtext').textContent = end ? 'See it live, with your own questions.' : S[at + 1].headline + '. ' + S[at + 1].time;
  $('endnext').textContent = nextLabel(); $('endnext').hidden = end; $('endmail').hidden = !end;
  (end ? $('endmail') : $('endnext')).focus({ preventScroll: true });
  $('say').textContent = $('endtitle').textContent;
};
const asked = S.findIndex(s => '#' + s.slug === location.hash), open = S.findIndex(s => !seen[s.slug]);
show(asked >= 0 ? asked : open >= 0 ? open : 0);
}
</script>
</body>
</html>`
}
