import crypto from "node:crypto";
import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import type { Duplex } from "node:stream";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import type { LivePreviewSessionPayload } from "../shared/types.js";
import { parseLoopbackVerifyOrigin } from "./browser-verify.js";

const PREVIEW_BOOT_PATH = "/__pi_preview_boot__";
const PREVIEW_SID_COOKIE = "__pi_preview_sid";
const PREVIEW_SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_PREVIEW_SESSIONS = 24;
const MAX_INJECTABLE_HTML_BYTES = 4 * 1024 * 1024;

interface InternalPreviewSession {
  token: string;
  projectId: string;
  targetOrigin: string;
  targetUrl: URL;
  initialRoute: string;
  bridgeNonce: string;
  parentOrigin: string;
  createdAt: number;
  expiresAt: number;
}

/**
 * Strips Pi Studio's own daemon cookies (`pi_web_*`) and internal preview session cookies
 * (`__pi_preview_*`) before forwarding requests to an untrusted loopback dev server.
 * Prevents RFC 6265 cross-port cookie leakage on `127.0.0.1` / `localhost`.
 */
export function stripStudioCookiesFromHeader(rawCookie: string | undefined): string | undefined {
  if (!rawCookie || !rawCookie.trim()) return undefined;
  const kept: string[] = [];
  for (const part of rawCookie.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    const name = (eqIdx >= 0 ? trimmed.slice(0, eqIdx) : trimmed).trim().toLowerCase();
    if (name.startsWith("pi_web_") || name.startsWith("__pi_preview_")) {
      continue;
    }
    kept.push(trimmed);
  }
  return kept.length > 0 ? kept.join("; ") : undefined;
}

/**
 * Filters upstream `Set-Cookie` headers so a local dev server cannot toss/overwrite
 * `pi_web_*` or `__pi_preview_*` cookies on `127.0.0.1`.
 */
export function sanitizeUpstreamSetCookies(raw: string | string[] | undefined): string[] | undefined {
  if (!raw) return undefined;
  const list = Array.isArray(raw) ? raw : [raw];
  const safe = list.filter((line) => {
    const trimmed = line.trim();
    const eqIdx = trimmed.indexOf("=");
    const name = (eqIdx >= 0 ? trimmed.slice(0, eqIdx) : trimmed).trim().toLowerCase();
    return Boolean(name) && !name.startsWith("pi_web_") && !name.startsWith("__pi_preview_");
  });
  return safe.length > 0 ? safe : undefined;
}

/**
 * Removes `frame-ancestors` directive from an upstream CSP header while keeping all other
 * directives intact so loopback dev servers can render inside Pi Studio's isolated preview pane.
 */
export function stripFrameAncestorsFromCsp(csp: string): string | undefined {
  const directives = csp
    .split(";")
    .map((d) => d.trim())
    .filter((d) => d.length > 0 && !/^frame-ancestors(?:\s|$)/i.test(d));
  return directives.length > 0 ? directives.join("; ") : undefined;
}

function parsePreviewSidCookie(rawCookie: string | undefined): string | undefined {
  if (!rawCookie) return undefined;
  for (const part of rawCookie.split(";")) {
    const trimmed = part.trim();
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx < 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (key === PREVIEW_SID_COOKIE) {
      try {
        return decodeURIComponent(trimmed.slice(eqIdx + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function normalizeBootRoute(raw: string | null): string {
  if (!raw || !raw.trim()) return "/";
  const trimmed = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("//")) return "/";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/**
 * Builds the zero-dependency inline DOM Element Picker & runtime error collector bridge.
 * Gated strictly by `parentOrigin` and per-session `bridgeNonce`.
 */
export function buildPreviewBridgeScript(parentOrigin: string, bridgeNonce: string): string {
  const cfgJson = JSON.stringify({ parentOrigin, nonce: bridgeNonce });
  return `<script data-pi-studio-preview="1">(function(){
if(window.__PI_STUDIO_PREVIEW_BRIDGE__)return;
window.__PI_STUDIO_PREVIEW_BRIDGE__=true;
var CFG=${cfgJson};
var pickerOn=false,hoverEl=null,boxEl=null,badgeEl=null;
function post(type,payload){
  try{if(window.parent&&window.parent!==window){window.parent.postMessage({source:"pi-studio-preview",nonce:CFG.nonce,type:type,payload:payload||{}},CFG.parentOrigin);}}catch(_){}
}
function safeStr(v,max){var s=typeof v==="string"?v:String(v==null?"":v);return s.length>max?s.slice(0,max):s;}
function reportErr(kind,msg,detail){
  if(!msg)return;
  post("runtime_error",{kind:kind,message:safeStr(msg,400),detail:detail?safeStr(detail,1200):undefined,ts:Date.now()});
}
var origErr=console.error;
console.error=function(){
  try{
    var parts=[];
    for(var i=0;i<arguments.length;i++){
      var a=arguments[i];
      parts.push(a instanceof Error?(a.message||String(a)):typeof a==="object"&&a!==null?JSON.stringify(a):String(a));
    }
    reportErr("console",parts.join(" "));
  }catch(_){}
  return origErr.apply(console,arguments);
};
window.addEventListener("error",function(ev){
  var m=ev&&ev.message?ev.message:"Uncaught error";
  var loc=ev&&ev.filename?(ev.filename+":"+(ev.lineno||0)):"";
  reportErr("pageerror",m,ev&&ev.error&&ev.error.stack?ev.error.stack:loc);
});
window.addEventListener("unhandledrejection",function(ev){
  var r=ev?ev.reason:null;
  reportErr("pageerror",r instanceof Error?r.message:safeStr(r||"Unhandled promise rejection",300),r instanceof Error?r.stack:undefined);
});
if(typeof window.fetch==="function"){
  var origFetch=window.fetch;
  window.fetch=function(input,init){
    var u=typeof input==="string"?input:(input&&input.url?input.url:"");
    var m=(init&&init.method)||(input&&input.method)||"GET";
    return origFetch.apply(this,arguments).then(function(res){
      if(res&&res.status>=400){reportErr("network",m+" "+safeStr(u,200)+" -> HTTP "+res.status);}
      return res;
    },function(err){
      reportErr("network",m+" "+safeStr(u,200)+" failed: "+(err&&err.message?err.message:String(err)));
      throw err;
    });
  };
}
function ensureOverlay(){
  if(boxEl&&boxEl.isConnected)return;
  boxEl=document.createElement("div");
  boxEl.setAttribute("data-pi-studio-overlay","1");
  boxEl.style.cssText="position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #3b82f6;background:rgba(59,130,246,0.10);border-radius:4px;box-sizing:border-box;display:none;transition:all 40ms linear;";
  badgeEl=document.createElement("div");
  badgeEl.setAttribute("data-pi-studio-overlay","1");
  badgeEl.style.cssText="position:fixed;pointer-events:none;z-index:2147483647;padding:2px 6px;border-radius:4px;background:#1d4ed8;color:#fff;font:600 11px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.28);display:none;";
  (document.documentElement||document.body).appendChild(boxEl);
  (document.documentElement||document.body).appendChild(badgeEl);
}
function hideOverlay(){
  if(boxEl)boxEl.style.display="none";
  if(badgeEl)badgeEl.style.display="none";
}
function isOverlayNode(el){
  return !!(el&&el.closest&&el.closest("[data-pi-studio-overlay]"));
}
function getClassStr(el){
  if(!el)return "";
  if(typeof el.className==="string")return el.className;
  return (el.getAttribute&&el.getAttribute("class"))||"";
}
var SVG_PRIMITIVES={svg:1,path:1,g:1,circle:1,ellipse:1,rect:1,line:1,polyline:1,polygon:1,use:1,defs:1,stop:1,clippath:1,mask:1};
var INLINE_LABEL_TAGS={span:1,strong:1,b:1,em:1,i:1,small:1};
function hasExplicitHook(node){
  return !!(node&&node.getAttribute&&(node.getAttribute("data-testid")||node.getAttribute("data-test")||node.getAttribute("data-cy")||node.getAttribute("data-source")||node.getAttribute("data-inspector-path")||node.getAttribute("data-v-inspector")));
}
function resolvePickTarget(el){
  if(!el||el.nodeType!==1)return el;
  var tag=(el.tagName||"").toLowerCase();
  var isSvg=!!SVG_PRIMITIVES[tag]||el.namespaceURI==="http://www.w3.org/2000/svg";
  if(isSvg&&!hasExplicitHook(el)){
    var host=el.closest&&el.closest("button,a,[role='button'],summary,label,[data-testid]");
    if(host)return host;
    return (el.closest&&el.closest("svg"))||el;
  }
  if(INLINE_LABEL_TAGS[tag]&&!el.id&&!getClassStr(el).trim()&&!hasExplicitHook(el)){
    var btn=el.closest&&el.closest("button,a,[role='button']");
    if(btn)return btn;
  }
  return el;
}
function cssIdent(s){
  return typeof CSS!=="undefined"&&CSS.escape?CSS.escape(s):s.replace(/[^a-zA-Z0-9_-]/g,"\\\\$&");
}
function buildSelector(el){
  if(!el||el.nodeType!==1)return "";
  if(el.id)return el.tagName.toLowerCase()+"#"+cssIdent(el.id);
  var parts=[],cur=el,depth=0;
  while(cur&&cur.nodeType===1&&cur!==document.body&&cur!==document.documentElement&&depth<5){
    var seg=cur.tagName.toLowerCase();
    var tid=cur.getAttribute("data-testid")||cur.getAttribute("data-test");
    if(tid){parts.unshift(seg+'[data-testid="'+safeStr(tid,60)+'"]');break;}
    if(cur.id){parts.unshift(seg+"#"+cssIdent(cur.id));break;}
    var cls=getClassStr(cur).trim().split(/\\s+/).filter(Boolean).slice(0,2);
    if(cls.length)seg+="."+cls.map(cssIdent).join(".");
    var parent=cur.parentElement;
    if(parent){
      var sameTag=[];
      for(var i=0;i<parent.children.length;i++){if(parent.children[i].tagName===cur.tagName)sameTag.push(parent.children[i]);}
      if(sameTag.length>1)seg+=":nth-of-type("+(sameTag.indexOf(cur)+1)+")";
    }
    parts.unshift(seg);
    cur=parent;
    depth++;
  }
  return parts.join(" > ")||el.tagName.toLowerCase();
}
function extractFrameworkHints(el){
  var sourceHint="",componentName="";
  var cur=el,hops=0;
  while(cur&&hops<8){
    if(!sourceHint){
      var ds=cur.getAttribute&&(cur.getAttribute("data-source")||cur.getAttribute("data-inspector-path")||cur.getAttribute("data-v-inspector"));
      if(ds)sourceHint=ds;
    }
    var keys=Object.keys(cur);
    for(var i=0;i<keys.length;i++){
      var k=keys[i];
      if(k.indexOf("__reactFiber$")===0||k.indexOf("__reactInternalInstance$")===0){
        var fib=cur[k],fHop=0;
        while(fib&&fHop<10){
          if(!sourceHint&&fib._debugSource&&fib._debugSource.fileName){
            sourceHint=fib._debugSource.fileName+(fib._debugSource.lineNumber?":"+fib._debugSource.lineNumber:"");
          }
          var fn=fib.type;
          var nm=fn&&(fn.displayName||fn.name);
          if(!componentName&&typeof nm==="string"&&/^[A-Z][A-Za-z0-9_]+$/.test(nm)){componentName=nm;}
          if(sourceHint&&componentName)break;
          fib=fib._debugOwner||fib.return;
          fHop++;
        }
      }
      if(k==="__vueParentComponent"&&cur[k]&&cur[k].type){
        var vt=cur[k].type;
        if(!sourceHint&&vt.__file)sourceHint=vt.__file;
        if(!componentName&&(vt.name||vt.__name))componentName=vt.name||vt.__name;
      }
    }
    if(!sourceHint&&cur.__svelte_meta&&cur.__svelte_meta.loc){
      var loc=cur.__svelte_meta.loc;
      if(loc.file)sourceHint=loc.file+(loc.line?":"+loc.line:"");
    }
    if(sourceHint&&componentName)break;
    cur=cur.parentElement;
    hops++;
  }
  return {sourceHint:safeStr(sourceHint,320),componentName:safeStr(componentName,120)};
}
function updateHover(el){
  if(!el||el.nodeType!==1||isOverlayNode(el)){hideOverlay();return;}
  ensureOverlay();
  var r=el.getBoundingClientRect();
  boxEl.style.display="block";
  boxEl.style.left=r.left+"px";
  boxEl.style.top=r.top+"px";
  boxEl.style.width=Math.max(2,r.width)+"px";
  boxEl.style.height=Math.max(2,r.height)+"px";
  var cls=getClassStr(el).trim().split(/\\s+/).filter(Boolean)[0];
  var label=el.tagName.toLowerCase()+(el.id?"#"+el.id:cls?"."+cls:"")+" · "+Math.round(r.width)+"×"+Math.round(r.height);
  badgeEl.textContent=label;
  badgeEl.style.display="block";
  var topPos=r.top>=24?r.top-22:Math.min(window.innerHeight-22,r.bottom+4);
  badgeEl.style.left=Math.max(4,Math.min(window.innerWidth-180,r.left))+"px";
  badgeEl.style.top=Math.max(4,topPos)+"px";
}
function setPicker(next){
  pickerOn=!!next;
  document.documentElement.style.cursor=pickerOn?"crosshair":"";
  if(!pickerOn){hoverEl=null;hideOverlay();}
  post("picker_state",{active:pickerOn,route:location.pathname+location.search+location.hash});
}
window.addEventListener("mousemove",function(ev){
  if(!pickerOn)return;
  var raw=document.elementFromPoint(ev.clientX,ev.clientY);
  var t=resolvePickTarget(raw);
  if(t&&!isOverlayNode(t)){hoverEl=t;updateHover(t);}
},true);
window.addEventListener("scroll",function(){if(pickerOn&&hoverEl)updateHover(hoverEl);},true);
window.addEventListener("keydown",function(ev){
  if(pickerOn&&ev.key==="Escape"){ev.preventDefault();ev.stopPropagation();setPicker(false);}
},true);
function blockIfPicking(ev){if(pickerOn){ev.preventDefault();ev.stopPropagation();}}
window.addEventListener("mousedown",blockIfPicking,true);
window.addEventListener("pointerdown",blockIfPicking,true);
window.addEventListener("click",function(ev){
  if(!pickerOn)return;
  ev.preventDefault();
  ev.stopPropagation();
  var el=resolvePickTarget(hoverEl||document.elementFromPoint(ev.clientX,ev.clientY));
  if(!el||el.nodeType!==1||isOverlayNode(el))return;
  var r=el.getBoundingClientRect();
  var cs=window.getComputedStyle(el);
  var cls=getClassStr(el).trim().split(/\\s+/).filter(Boolean).slice(0,16);
  var hints=extractFrameworkHints(el);
  var clone=el.cloneNode(true);
  var outer=safeStr(clone.outerHTML||"",900);
  var payload={
    tagName:el.tagName.toLowerCase(),
    id:el.id?safeStr(el.id,120):undefined,
    classList:cls,
    selector:buildSelector(el),
    role:el.getAttribute("role")||undefined,
    ariaLabel:el.getAttribute("aria-label")||undefined,
    testId:el.getAttribute("data-testid")||el.getAttribute("data-test")||el.getAttribute("data-cy")||undefined,
    sourceHint:hints.sourceHint||undefined,
    componentName:hints.componentName||undefined,
    textPreview:safeStr((el.innerText||el.textContent||"").replace(/\\s+/g," ").trim(),160),
    outerHtmlPreview:outer,
    rect:{x:Math.round(r.left),y:Math.round(r.top),width:Math.round(r.width),height:Math.round(r.height)},
    computedStyles:{
      display:cs.display,
      position:cs.position,
      fontSize:cs.fontSize,
      fontWeight:cs.fontWeight,
      color:cs.color,
      backgroundColor:cs.backgroundColor,
      padding:cs.padding,
      margin:cs.margin,
      borderRadius:cs.borderRadius,
      gap:cs.gap||undefined
    },
    route:location.pathname+location.search+location.hash
  };
  setPicker(false);
  updateHover(el);
  post("element_picked",payload);
},true);
window.addEventListener("message",function(ev){
  if(ev.origin!==CFG.parentOrigin)return;
  var d=ev.data;
  if(!d||d.source!=="pi-studio-host"||d.nonce!==CFG.nonce)return;
  if(d.type==="set_picker")setPicker(!!d.active);
  else if(d.type==="clear_highlight"){hoverEl=null;hideOverlay();}
  else if(d.type==="ping")post("pong",{route:location.pathname+location.search+location.hash,title:document.title});
});
post("bridge_ready",{route:location.pathname+location.search+location.hash,title:document.title});
})();</script>`;
}

export function injectBridgeIntoHtml(html: string, scriptTag: string): string {
  const bodyCloseIdx = html.search(/<\/body\s*>/i);
  if (bodyCloseIdx >= 0) {
    return `${html.slice(0, bodyCloseIdx)}${scriptTag}${html.slice(bodyCloseIdx)}`;
  }
  const htmlCloseIdx = html.search(/<\/html\s*>/i);
  if (htmlCloseIdx >= 0) {
    return `${html.slice(0, htmlCloseIdx)}${scriptTag}${html.slice(htmlCloseIdx)}`;
  }
  return `${html}\n${scriptTag}`;
}

function decodeCompressedHtml(buf: Buffer, encoding: string | undefined): Buffer | null {
  if (!encoding || encoding === "identity") return buf;
  const norm = encoding.trim().toLowerCase();
  try {
    if (norm === "gzip" || norm === "x-gzip") return gunzipSync(buf);
    if (norm === "deflate") return inflateSync(buf);
    if (norm === "br") return brotliDecompressSync(buf);
  } catch {
    return null;
  }
  return null;
}

/**
 * Isolated loopback Live Preview Proxy Manager (`127.0.0.1:0`).
 * Runs on a distinct port/origin from Pi Studio's main HTTP server so previewed apps
 * have zero access to Pi Studio's DOM, localStorage, CSRF token, or `pi_web_*` cookies.
 */
export class LivePreviewProxyManager {
  private server: http.Server | null = null;
  private boundPort = 0;
  private listenPromise: Promise<number> | null = null;
  private readonly sessions = new Map<string, InternalPreviewSession>();
  private activeDefaultToken: string | null = null;
  private readonly sockets = new Set<Duplex>();

  getPort(): number | null {
    return this.boundPort > 0 ? this.boundPort : null;
  }

  async start(): Promise<number> {
    return this.ensureListening();
  }

  getCspFrameSources(): string[] {
    if (this.boundPort <= 0) return [];
    return [`http://127.0.0.1:${this.boundPort}`, `http://localhost:${this.boundPort}`];
  }

  private pruneExpiredSessions(now = Date.now()): void {
    for (const [token, session] of this.sessions.entries()) {
      if (session.expiresAt <= now) {
        this.sessions.delete(token);
        if (this.activeDefaultToken === token) {
          this.activeDefaultToken = null;
        }
      }
    }
    while (this.sessions.size > MAX_PREVIEW_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      if (!oldest) break;
      this.sessions.delete(oldest);
      if (this.activeDefaultToken === oldest) {
        this.activeDefaultToken = null;
      }
    }
    if (!this.activeDefaultToken && this.sessions.size > 0) {
      const latest = Array.from(this.sessions.values()).at(-1);
      if (latest) this.activeDefaultToken = latest.token;
    }
  }

  private resolveSessionForRequest(req: IncomingMessage, url: URL): InternalPreviewSession | null {
    this.pruneExpiredSessions();
    const queryToken = url.searchParams.get("__pi_preview_token");
    if (queryToken && this.sessions.has(queryToken)) {
      return this.sessions.get(queryToken)!;
    }
    const cookieToken = parsePreviewSidCookie(req.headers.cookie);
    if (cookieToken && this.sessions.has(cookieToken)) {
      return this.sessions.get(cookieToken)!;
    }
    if (this.activeDefaultToken && this.sessions.has(this.activeDefaultToken)) {
      return this.sessions.get(this.activeDefaultToken)!;
    }
    return null;
  }

  private async ensureListening(): Promise<number> {
    if (this.boundPort > 0 && this.server) return this.boundPort;
    if (this.listenPromise) return this.listenPromise;

    this.listenPromise = new Promise<number>((resolvePort, rejectPort) => {
      const srv = http.createServer((req, res) => {
        this.handleHttpRequest(req, res);
      });
      srv.on("connection", (socket) => {
        this.sockets.add(socket);
        socket.on("close", () => this.sockets.delete(socket));
      });
      srv.on("upgrade", (req, socket, head) => {
        this.handleWebSocketUpgrade(req, socket, head);
      });
      srv.once("error", (err) => {
        this.listenPromise = null;
        rejectPort(err);
      });
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        if (!addr || typeof addr === "string") {
          srv.close();
          this.listenPromise = null;
          rejectPort(new Error("无法绑定独立预览代理回环端口。"));
          return;
        }
        this.server = srv;
        this.boundPort = addr.port;
        this.listenPromise = null;
        resolvePort(addr.port);
      });
    });

    return this.listenPromise;
  }

  async createSession(opts: {
    projectId: string;
    rawUrl: string;
    daemonPort?: number;
    parentOrigin: string;
  }): Promise<LivePreviewSessionPayload> {
    const parsedTarget = parseLoopbackVerifyOrigin(opts.rawUrl, opts.daemonPort);
    if (!parsedTarget) {
      throw new Error(
        "预览地址仅允许显式端口的本机回环服务（如 http://127.0.0.1:5173 或 http://localhost:3000），禁止访问公网/内网 IP 或 Pi Studio 自身主端口。"
      );
    }

    const previewPort = await this.ensureListening();
    const targetUrl = new URL(parsedTarget.origin);
    if (Number(targetUrl.port) === previewPort) {
      throw new Error("禁止将预览代理指向预览代理自身端口。");
    }

    let parentHost = "127.0.0.1";
    let cleanParentOrigin = opts.parentOrigin;
    try {
      const pUrl = new URL(opts.parentOrigin);
      if (pUrl.hostname === "localhost") {
        parentHost = "localhost";
      }
      cleanParentOrigin = pUrl.origin;
    } catch {
      cleanParentOrigin = opts.daemonPort ? `http://127.0.0.1:${opts.daemonPort}` : "http://127.0.0.1";
    }

    this.pruneExpiredSessions();
    const token = crypto.randomBytes(16).toString("base64url");
    const bridgeNonce = crypto.randomBytes(16).toString("base64url");
    const now = Date.now();
    const expiresAt = now + PREVIEW_SESSION_TTL_MS;

    const session: InternalPreviewSession = {
      token,
      projectId: opts.projectId,
      targetOrigin: parsedTarget.origin,
      targetUrl,
      initialRoute: parsedTarget.initialRoute,
      bridgeNonce,
      parentOrigin: cleanParentOrigin,
      createdAt: now,
      expiresAt
    };
    this.sessions.set(token, session);
    this.activeDefaultToken = token;

    const previewOrigin = `http://${parentHost}:${previewPort}`;
    const iframeUrl = `${previewOrigin}${PREVIEW_BOOT_PATH}?token=${encodeURIComponent(token)}&route=${encodeURIComponent(parsedTarget.initialRoute)}`;

    return {
      token,
      previewOrigin,
      iframeUrl,
      targetOrigin: parsedTarget.origin,
      initialRoute: parsedTarget.initialRoute,
      bridgeNonce,
      expiresAt
    };
  }

  private handleHttpRequest(req: IncomingMessage, res: ServerResponse): void {
    let url: URL;
    try {
      url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Invalid preview URL");
      return;
    }

    if (url.pathname === PREVIEW_BOOT_PATH) {
      this.pruneExpiredSessions();
      const token = url.searchParams.get("token") || "";
      const session = this.sessions.get(token);
      if (!session) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Preview session expired or invalid. Click Refresh in Pi Studio.");
        return;
      }
      this.activeDefaultToken = session.token;
      const targetRoute = normalizeBootRoute(url.searchParams.get("route"));
      res.writeHead(302, {
        Location: targetRoute,
        "Cache-Control": "no-store",
        "Set-Cookie": `${PREVIEW_SID_COOKIE}=${encodeURIComponent(session.token)}; HttpOnly; SameSite=Lax; Path=/`
      });
      res.end();
      return;
    }

    const session = this.resolveSessionForRequest(req, url);
    if (!session) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("No active Pi Studio preview target bound.");
      return;
    }

    const isHttps = session.targetUrl.protocol === "https:";
    const transport = isHttps ? https : http;
    const forwardHeaders: IncomingHttpHeaders = { ...req.headers };
    forwardHeaders.host = session.targetUrl.host;

    const cleanedCookie = stripStudioCookiesFromHeader(req.headers.cookie);
    if (cleanedCookie) {
      forwardHeaders.cookie = cleanedCookie;
    } else {
      delete forwardHeaders.cookie;
    }

    if (typeof forwardHeaders.origin === "string") {
      forwardHeaders.origin = session.targetOrigin;
    }
    if (typeof forwardHeaders.referer === "string") {
      try {
        const refUrl = new URL(forwardHeaders.referer);
        forwardHeaders.referer = `${session.targetOrigin}${refUrl.pathname}${refUrl.search}`;
      } catch {
        delete forwardHeaders.referer;
      }
    }

    // Request uncompressed HTML when possible so bridge injection avoids unnecessary gunzip work.
    const acceptHeader = typeof req.headers.accept === "string" ? req.headers.accept : "";
    if (acceptHeader.includes("text/html") || url.pathname.endsWith(".html") || url.pathname === "/") {
      forwardHeaders["accept-encoding"] = "identity";
    }

    const upstreamReq = transport.request(
      {
        protocol: session.targetUrl.protocol,
        hostname: session.targetUrl.hostname.replace(/^\[|\]$/g, ""),
        port: session.targetUrl.port,
        method: req.method || "GET",
        path: `${url.pathname}${url.search}`,
        headers: forwardHeaders,
        ...(isHttps ? { rejectUnauthorized: false } : {})
      },
      (upstreamRes) => {
        const statusCode = upstreamRes.statusCode ?? 502;
        const outHeaders: Record<string, string | number | string[]> = {};

        for (const [rawKey, val] of Object.entries(upstreamRes.headers)) {
          if (val === undefined) continue;
          const lower = rawKey.toLowerCase();
          if (lower === "x-frame-options") continue;
          if (lower === "set-cookie") {
            const safeCookies = sanitizeUpstreamSetCookies(val);
            if (safeCookies) outHeaders["set-cookie"] = safeCookies;
            continue;
          }
          if (lower === "content-security-policy" || lower === "content-security-policy-report-only") {
            const rawCsp = Array.isArray(val) ? val.join("; ") : String(val);
            const cleanedCsp = stripFrameAncestorsFromCsp(rawCsp);
            if (cleanedCsp) outHeaders[rawKey] = cleanedCsp;
            continue;
          }
          if (lower === "location" && typeof val === "string") {
            if (val.startsWith(session.targetOrigin)) {
              outHeaders[rawKey] = val.slice(session.targetOrigin.length) || "/";
              continue;
            }
          }
          outHeaders[rawKey] = val;
        }

        const contentType = String(upstreamRes.headers["content-type"] || "").toLowerCase();
        const isHtml =
          contentType.includes("text/html") &&
          req.method !== "HEAD" &&
          statusCode !== 204 &&
          statusCode !== 304;

        if (!isHtml) {
          res.writeHead(statusCode, outHeaders);
          upstreamRes.pipe(res);
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        let overflowed = false;

        upstreamRes.on("data", (chunk: Buffer) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.byteLength;
          if (totalBytes > MAX_INJECTABLE_HTML_BYTES) {
            overflowed = true;
          }
          chunks.push(buf);
        });

        upstreamRes.on("end", () => {
          const rawBuf = Buffer.concat(chunks);
          const contentEncoding =
            typeof upstreamRes.headers["content-encoding"] === "string"
              ? upstreamRes.headers["content-encoding"]
              : undefined;

          if (overflowed) {
            res.writeHead(statusCode, outHeaders);
            res.end(rawBuf);
            return;
          }

          const decoded = decodeCompressedHtml(rawBuf, contentEncoding);
          if (!decoded) {
            res.writeHead(statusCode, outHeaders);
            res.end(rawBuf);
            return;
          }

          const htmlStr = decoded.toString("utf8");
          const scriptTag = buildPreviewBridgeScript(session.parentOrigin, session.bridgeNonce);
          const injectedBuf = Buffer.from(injectBridgeIntoHtml(htmlStr, scriptTag), "utf8");

          for (const key of Object.keys(outHeaders)) {
            const lower = key.toLowerCase();
            if (lower === "content-length" || lower === "content-encoding" || lower === "transfer-encoding") {
              delete outHeaders[key];
            }
          }
          outHeaders["content-length"] = injectedBuf.byteLength;
          res.writeHead(statusCode, outHeaders);
          res.end(injectedBuf);
        });

        upstreamRes.on("error", () => {
          if (!res.headersSent) {
            res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
          }
          res.end();
        });
      }
    );

    upstreamReq.on("error", (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/html; charset=utf-8" });
        const escapedMsg = (err instanceof Error ? err.message : String(err))
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");
        res.end(
          `<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:24px;color:#64748b;">` +
            `<h3 style="color:#0f172a;margin:0 0 8px;font-size:15px;">本地开发服务尚未就绪 (${session.targetOrigin})</h3>` +
            `<p style="margin:0;font-size:13px;">连接失败：<code>${escapedMsg}</code>。确认服务启动后点击顶栏「刷新」即可。</p>` +
            `</body></html>`
        );
      } else {
        res.end();
      }
    });

    req.on("aborted", () => {
      upstreamReq.destroy();
    });

    req.pipe(upstreamReq);
  }

  private handleWebSocketUpgrade(req: IncomingMessage, clientSocket: Duplex, head: Buffer): void {
    this.sockets.add(clientSocket);
    clientSocket.on("close", () => this.sockets.delete(clientSocket));

    let url: URL;
    try {
      url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    } catch {
      clientSocket.destroy();
      return;
    }

    const session = this.resolveSessionForRequest(req, url);
    if (!session) {
      clientSocket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      clientSocket.destroy();
      return;
    }

    const targetHost = session.targetUrl.hostname.replace(/^\[|\]$/g, "");
    const targetPort = Number(session.targetUrl.port);
    const isTls = session.targetUrl.protocol === "https:";

    const upstreamSocket = isTls
      ? tls.connect({ host: targetHost, port: targetPort, rejectUnauthorized: false })
      : net.connect({ host: targetHost, port: targetPort });

    this.sockets.add(upstreamSocket);
    upstreamSocket.on("close", () => this.sockets.delete(upstreamSocket));

    const cleanup = () => {
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!upstreamSocket.destroyed) upstreamSocket.destroy();
    };

    clientSocket.on("error", cleanup);
    upstreamSocket.on("error", cleanup);

    upstreamSocket.once("connect", () => {
      const headerLines: string[] = [`${req.method || "GET"} ${url.pathname}${url.search} HTTP/1.1`];
      const cleanedCookie = stripStudioCookiesFromHeader(req.headers.cookie);

      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i]!;
        const val = req.rawHeaders[i + 1] ?? "";
        const lower = key.toLowerCase();
        if (lower === "host") {
          headerLines.push(`Host: ${session.targetUrl.host}`);
        } else if (lower === "origin") {
          headerLines.push(`Origin: ${session.targetOrigin}`);
        } else if (lower === "cookie") {
          if (cleanedCookie) headerLines.push(`Cookie: ${cleanedCookie}`);
        } else {
          headerLines.push(`${key}: ${val}`);
        }
      }
      headerLines.push("", "");
      upstreamSocket.write(headerLines.join("\r\n"));
      if (head && head.byteLength > 0) {
        upstreamSocket.write(head);
      }
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    });
  }

  async close(): Promise<void> {
    this.sessions.clear();
    this.activeDefaultToken = null;
    this.boundPort = 0;
    this.listenPromise = null;
    for (const sock of this.sockets) {
      sock.destroy();
    }
    this.sockets.clear();
    const srv = this.server;
    this.server = null;
    if (!srv) return;
    await new Promise<void>((resolveClose) => {
      srv.close(() => resolveClose());
    });
  }
}
