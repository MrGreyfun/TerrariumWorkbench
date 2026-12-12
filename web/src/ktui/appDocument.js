// Adapted for Terrarium Workbench. Use the Workbench palette and embedded frame only.
/**
 * The ``kt.app`` frame document: CSP, bridge bootstrap and theme, assembled
 * in front of the model-written HTML.
 *
 * The CSP meta comes first in the srcdoc so it applies before any app markup
 * is parsed. ``connect-src`` is always ``'none'``; the allow-list only opens
 * script, style, font and image loading from bare HTTPS hosts.
 */

const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/** Keep only bare host names; anything else could widen the policy. */
export function cleanHosts(hosts) {
  if (!Array.isArray(hosts)) return []
  const out = new Set()
  for (const host of hosts) {
    if (typeof host === "string" && HOST_RE.test(host)) out.add(host)
  }
  return [...out].sort()
}

export function buildCsp(hosts) {
  const allowed = cleanHosts(hosts)
    .map((h) => `https://${h}`)
    .join(" ")
  const extra = allowed ? ` ${allowed}` : ""
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline'${extra}`,
    `style-src 'unsafe-inline'${extra}`,
    `font-src data:${extra}`,
    `img-src data: blob:${extra}`,
    "media-src data: blob:",
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src blob:",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ")
}

/** JSON that is safe inside an inline ``<script>``. */
export function scriptJson(value) {
  return JSON.stringify(value ?? null)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
}

function escapeAttr(text) {
  return String(text).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")
}

export const THEME_TOKENS = Object.freeze({
  "--kt-bg": "--paper",
  "--kt-fg": "--ink",
  "--kt-muted": "--muted",
  "--kt-card": "--panel",
  "--kt-border": "--line",
  "--kt-accent": "--accent",
  "--kt-font": "--font-sans",
  "--kt-mono": "--font-mono",
})

const THEME_FALLBACK = Object.freeze({
  "--kt-bg": "#ffffff",
  "--kt-fg": "#1f1d1b",
  "--kt-muted": "#6b625a",
  "--kt-card": "#f7f4f1",
  "--kt-border": "#e2dcd6",
  "--kt-accent": "#409eff",
  "--kt-font": "system-ui, sans-serif",
  "--kt-mono": "ui-monospace, monospace",
})

/** ``{scheme, vars}`` from the dashboard's current CSS tokens. */
export function readTheme(doc = globalThis.document) {
  const vars = { ...THEME_FALLBACK }
  let scheme = "light"
  if (doc?.documentElement) {
    scheme = doc.documentElement.classList.contains("dark") ? "dark" : "light"
    const style = globalThis.getComputedStyle?.(doc.documentElement)
    for (const [kt, source] of Object.entries(THEME_TOKENS)) {
      const value = style?.getPropertyValue(source)?.trim()
      if (value) vars[kt] = value
    }
  }
  return { scheme, vars }
}

export function themeCss(theme) {
  const vars = Object.entries(theme?.vars || {})
    .filter(([k, v]) => /^--kt-[a-z-]+$/.test(k) && !/[;{}<>]/.test(String(v)))
    .map(([k, v]) => `${k}:${v}`)
    .join(";")
  const scheme = theme?.scheme === "dark" ? "dark" : "light"
  return `:root{${vars};color-scheme:${scheme}}html,body{background:var(--kt-bg);color:var(--kt-fg);font-family:var(--kt-font);margin:0}body{padding:8px}`
}

/**
 * Bootstrap that runs inside the frame before the app: ``window.kt`` and the JSON-RPC bridge.
 *
 * A page that is not a frame (a VS Code editor-tab webview) installs
 * ``window.__ktTransport = {post, accept}`` first; the bootstrap takes it and
 * removes it, so the app's own code never reaches the transport.
 */
export function bootstrapScript(init) {
  return `(function(){
var init=${scriptJson(init)};
var tx=window.__ktTransport||null;try{delete window.__ktTransport}catch(e){window.__ktTransport=undefined}
var seq=0,pending={},listeners={},state=init.state||{};
function post(m){if(tx)tx.post(m);else parent.postMessage(m,"*")}
function note(method,params){post({jsonrpc:"2.0",method:method,params:params||{}})}
function call(method,params){return new Promise(function(ok,fail){var id=++seq;pending[id]={ok:ok,fail:fail};post({jsonrpc:"2.0",id:id,method:method,params:params||{}})})}
function applyTheme(t){var r=document.documentElement,v=(t&&t.vars)||{};for(var k in v){if(/^--kt-[a-z-]+$/.test(k)&&!/[;{}<>]/.test(String(v[k])))r.style.setProperty(k,String(v[k]))}r.style.colorScheme=t&&t.scheme==="dark"?"dark":"light"}
function emit(name,value){(listeners[name]||[]).forEach(function(fn){try{fn(value)}catch(e){}})}
var kt={widgetId:init.widgetId,title:init.title,data:init.data,theme:init.theme,viewport:init.viewport||null,
state:{get:function(){return JSON.parse(JSON.stringify(state))},set:function(patch){if(patch&&typeof patch==="object"){for(var k in patch)state[k]=patch[k];note("kt/state.set",{patch:patch})}}},
send:function(name,data){return call("kt/send",{name:String(name),data:data===undefined?{}:data})},
openLink:function(url){note("kt/openLink",{url:String(url)})},
on:function(name,fn){(listeners[name]=listeners[name]||[]).push(fn)}};
window.kt=kt;
window.addEventListener("message",function(e){if(tx?!tx.accept(e):e.source!==parent)return;var m=e.data;if(!m||m.jsonrpc!=="2.0")return;
if(m.id&&pending[m.id]){var p=pending[m.id];delete pending[m.id];if(m.error)p.fail(new Error(m.error.message||"failed"));else p.ok(m.result);return}
if(m.method==="kt/theme"){kt.theme=m.params;applyTheme(m.params);emit("theme",m.params)}
else if(m.method==="kt/data"){kt.data=m.params.data;emit("data",kt.data)}
else if(m.method==="kt/state"){state=m.params.state||{};emit("state",kt.state.get())}
else if(m.method==="kt/viewport"){kt.viewport=m.params;emit("viewport",m.params)}});
window.addEventListener("error",function(e){note("kt/error",{message:String(e.message||"script error"),line:e.lineno||0})});
window.addEventListener("unhandledrejection",function(e){note("kt/error",{message:String(e.reason&&e.reason.message||e.reason)})});
var ro=typeof ResizeObserver==="function"?new ResizeObserver(function(){size()}):null,watched=false;
function size(){var b=document.body;if(!b){note("kt/resize",{height:Math.ceil(document.documentElement.scrollHeight)});return}
if(ro&&!watched){ro.observe(b);watched=true}
var cs=getComputedStyle(b),h=Math.max(b.scrollHeight,b.getBoundingClientRect().height)+(parseFloat(cs.marginTop)||0)+(parseFloat(cs.marginBottom)||0);
note("kt/resize",{height:Math.ceil(h)})}
if(ro){ro.observe(document.documentElement)}
window.addEventListener("DOMContentLoaded",size);
window.addEventListener("load",size);
kt.ready=call("ui/initialize",{protocolVersion:"kt-app/1"}).then(function(r){if(r&&r.viewport){kt.viewport=r.viewport;emit("viewport",r.viewport)}return r},function(){return init});
})();`
}

/** The full srcdoc: CSP meta first, then the bridge, theme and the app document. */
export function buildSrcdoc({ html, hosts, init, theme, bridge = true }) {
  const head = [
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(buildCsp(hosts))}">`,
    `<meta charset="utf-8">`,
    `<style>${themeCss(theme)}</style>`,
  ]
  if (bridge) head.push(`<script>${bootstrapScript(init)}</script>`)
  return head.join("") + String(html ?? "")
}
