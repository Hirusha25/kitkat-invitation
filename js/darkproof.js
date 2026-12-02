/* Dark-mode-proof painting for the invitation (index.html and invitation/index.html).
 *
 * Samsung Internet forces its own dark mode by default. It ignores color-scheme and prefers-color-scheme,
 * and it dims every CSS background image: the photographed table, the envelope paper, the card, the gold
 * title and name (background-clip: text) and the gold button all come out muddy. It leaves <img>, <video>
 * and <canvas> alone. So once the page has loaded, this script moves each of those paintings onto an element
 * Samsung does not touch, sized from the same computed CSS, and hides the original background:
 *   STATIC  photo backgrounds        -> an <img> layer under the element's content
 *   INK     gold text                -> a canvas redrawing each glyph over the real (transparent) text
 *   FILL    the shimmering gold pill -> a canvas that follows the CSS background-position animation
 *   RING    gold outlines (pseudo)   -> a canvas stroke with the same gold image
 * Normal browsers end up with the same picture they had before.
 */
(() => {
  const STATIC = ".table, .env-front, .wall, .pocket, .flap .out, .flap .in, .door .face, .flip .back, .card-mini, .card, .r-main";
  const INK = ".title, .address .name, .r-ink";
  const FILL = ".rsvp-btn";
  const RING = { ".cta": "::after", ".dress": "::before" };
  const ALL = [STATIC, INK, FILL, ...Object.keys(RING)].join(", ");

  const css = document.createElement("style");
  css.textContent = `
    .dp-host { isolation: isolate; }
    .dp-rel { position: relative; }
    .dp-nobg { background-image: none !important; }
    img.dp-bg { position: absolute; z-index: -1; pointer-events: none; max-width: none; max-height: none; display: block; border-radius: inherit; }
    canvas.dp-ink, canvas.dp-ring { position: absolute; pointer-events: none; }
    canvas.dp-fill { position: absolute; inset: 0; width: 100%; height: 100%; z-index: -1; pointer-events: none; border-radius: inherit; display: block; }
    .dp-on .cta::after, .dp-on .dress::before { display: none !important; }`;
  document.head.appendChild(css);

  const items = new Map();           // host element -> { type, node (img/canvas), src, ... }
  const tex = {};                    // url -> loaded Image
  const dirty = new Set();
  const dpr = () => Math.min(window.devicePixelRatio || 1, 3);
  const urlOf = bg => { const m = /url\(["']?([^"')]+)["']?\)/.exec(bg || ""); return m && m[1]; };
  const loadTex = src => tex[src] ? Promise.resolve(tex[src]) : new Promise(res => {
    const i = new Image(); i.onload = () => { tex[src] = i; res(i); }; i.onerror = () => res(null); i.src = src;
  });

  // background-size / background-position as CSS computes them, resolved against a w x h box
  function tile(cs, w, h, t) {
    const sz = cs.backgroundSize.split(" "), ps = cs.backgroundPosition.split(" ");
    const nw = t.naturalWidth, nh = t.naturalHeight;
    let tw, th;
    if (sz[0] === "cover" || sz[0] === "contain") {
      const k = (sz[0] === "cover" ? Math.max : Math.min)(w / nw, h / nh); tw = nw * k; th = nh * k;
    } else {
      const v = (s, d) => s === "auto" || s == null ? null : s.endsWith("%") ? parseFloat(s) / 100 * d : parseFloat(s);
      tw = v(sz[0], w); th = v(sz[1], h);
      if (tw == null && th == null) { tw = nw; th = nh; } else if (tw == null) tw = th * nw / nh; else if (th == null) th = tw * nh / nw;
    }
    const p = (s, d, t2) => s && s.endsWith("%") ? (d - t2) * parseFloat(s) / 100 : parseFloat(s || 0);
    return { tw, th, ox: p(ps[0], w, tw), oy: p(ps[1] || "50%", h, th), repeat: !cs.backgroundRepeat.startsWith("no-repeat") };
  }
  function pattern(ctx, t, g) {
    const pat = ctx.createPattern(t, g.repeat ? "repeat" : "no-repeat");
    pat.setTransform(new DOMMatrix([g.tw / t.naturalWidth, 0, 0, g.th / t.naturalHeight, g.ox, g.oy]));
    return pat;
  }

  // ---------- STATIC: an <img> under the content, sized like the background ----------
  function syncStatic(el, it) {
    const cs = getComputedStyle(el), img = it.node;
    if (img.parentNode !== el) el.insertBefore(img, el.firstChild);
    const sz = cs.backgroundSize.split(" "), ps = cs.backgroundPosition.split(" ");
    if (sz[0] === "cover" || sz[0] === "contain") {
      img.style.cssText = `inset:0;width:100%;height:100%;object-fit:${sz[0]};object-position:${cs.backgroundPosition}`;
    } else {
      const A = sz[0].endsWith("%") ? parseFloat(sz[0]) : 100, B = (sz[1] || sz[0]).endsWith("%") ? parseFloat(sz[1] || sz[0]) : 100;
      const px = ps[0].endsWith("%") ? parseFloat(ps[0]) / 100 : 0, py = (ps[1] || "0%").endsWith("%") ? parseFloat(ps[1] || "0%") / 100 : 0;
      img.style.cssText = `width:${A}%;height:${B}%;left:calc((100% - ${A}%) * ${px});top:calc((100% - ${B}%) * ${py});object-fit:fill`;
    }
  }
  function addStatic(el) {
    const cs = getComputedStyle(el), src = urlOf(cs.backgroundImage);
    if (!src || cs.transformStyle === "preserve-3d") return false;
    const img = new Image(); img.className = "dp-bg"; img.alt = ""; img.setAttribute("aria-hidden", "true"); img.decoding = "async"; img.src = src;
    const it = { type: "static", node: img }; items.set(el, it);
    if (cs.position === "static") el.classList.add("dp-rel");
    syncStatic(el, it);
    el.classList.add("dp-host", "dp-nobg");
    return true;
  }

  // ---------- INK: glyphs measured on an untransformed copy, so 3D flips and zooms cannot skew them ----------
  const COPY = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "fontStretch", "fontKerning", "fontVariantLigatures", "fontFeatureSettings",
    "letterSpacing", "wordSpacing", "textTransform", "lineHeight", "whiteSpace", "textAlign", "overflowWrap", "wordBreak",
    "paddingTop", "paddingRight", "paddingBottom", "paddingLeft"];
  function measure(el, it) {
    const w = el.offsetWidth, h = el.offsetHeight; if (!w || !h) return false;
    const cs = getComputedStyle(el), m = document.createElement("div");
    COPY.forEach(p => { m.style[p] = cs[p]; });
    m.style.textIndent = cs.display === "inline" ? "0" : cs.textIndent;
    Object.assign(m.style, { position: "absolute", left: "0", top: "0", width: w + "px", height: h + "px", boxSizing: "border-box",
      border: "0", margin: "0", display: "block", visibility: "hidden", transform: "none", pointerEvents: "none" });
    m.dataset.dpMeasure = "1";
    el.childNodes.forEach(n => { if (n !== it.node) m.appendChild(n.cloneNode(true)); });
    document.body.appendChild(m);
    const box = m.getBoundingClientRect(), fs = parseFloat(cs.fontSize), up = cs.textTransform === "uppercase";
    const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const ctx = it.node.getContext("2d"); ctx.font = font;
    const asc = ctx.measureText("Hg").fontBoundingBoxAscent || fs * .8;
    const glyphs = [], range = document.createRange(), walk = document.createTreeWalker(m, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode());) {
      const s = n.nodeValue;
      for (let i = 0; i < s.length; i++) {
        if (/\s/.test(s[i])) continue;
        let j = i + 1; if (/[\ud800-\udbff]/.test(s[i])) j++;   // keep emoji / surrogate pairs whole
        range.setStart(n, i); range.setEnd(n, j);
        const c = range.getClientRects()[0];
        if (c) glyphs.push([up ? s.slice(i, j).toUpperCase() : s.slice(i, j), c.left - box.left, c.top - box.top + asc]);
        i = j - 1;
      }
    }
    m.remove();
    const pad = Math.ceil(fs * .7), d = dpr();
    it.node.width = Math.ceil((w + 2 * pad) * d); it.node.height = Math.ceil((h + 2 * pad) * d);
    it.node.style.cssText = `left:${-pad}px;top:${-pad}px;width:${w + 2 * pad}px;height:${h + 2 * pad}px`;
    Object.assign(it, { glyphs, w, h, pad, font, last: "" });
    return true;
  }
  function paintInk(el, it, force) {
    if (!it.glyphs || !tex[it.src]) return;
    const cs = getComputedStyle(el), key = cs.backgroundPosition + cs.backgroundSize;
    if (!force && key === it.last) return;                       // background has not moved: nothing to redraw
    it.last = key;
    const { w, h, pad } = it, d = dpr(), ctx = it.node.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalCompositeOperation = "source-over"; ctx.clearRect(0, 0, it.node.width, it.node.height);
    ctx.setTransform(d, 0, 0, d, pad * d, pad * d); ctx.font = it.font; ctx.textBaseline = "alphabetic"; ctx.fillStyle = "#fff";
    for (const [c, x, y] of it.glyphs) ctx.fillText(c, x, y);
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = pattern(ctx, tex[it.src], tile(cs, w, h, tex[it.src]));
    ctx.fillRect(-pad, -pad, w + 2 * pad, h + 2 * pad);
  }
  function addInk(el) {
    const cs = getComputedStyle(el), src = urlOf(cs.backgroundImage);
    if (!src || !el.textContent.trim()) return false;
    const cv = document.createElement("canvas"); cv.className = "dp-ink"; cv.setAttribute("aria-hidden", "true");
    items.set(el, { type: "ink", node: cv, src });
    if (cs.position === "static") el.classList.add("dp-rel");
    el.appendChild(cv); el.classList.add("dp-nobg");
    loadTex(src).then(() => dirty.add(el));
    return true;
  }

  // ---------- FILL: the gold pill, following the CSS shimmer ----------
  function paintFill(el, it) {
    const cv = it.node, t = tex[it.src]; if (!t) return;
    const w = el.clientWidth, h = el.clientHeight, d = dpr();
    const cs = getComputedStyle(el);
    if (el.classList.contains("done") || !w || !h) { if (cv.width) { cv.width = 0; it.last = ""; } return; }
    const key = cs.backgroundPosition + w + "x" + h;
    if (key === it.last) return; it.last = key;
    if (cv.width !== Math.round(w * d) || cv.height !== Math.round(h * d)) { cv.width = Math.round(w * d); cv.height = Math.round(h * d); }
    const ctx = cv.getContext("2d"); ctx.setTransform(d, 0, 0, d, 0, 0); ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = pattern(ctx, t, tile(cs, w, h, t)); ctx.fillRect(0, 0, w, h);
  }
  function addFill(el) {
    const cs = getComputedStyle(el), src = urlOf(cs.backgroundImage); if (!src) return false;
    const cv = document.createElement("canvas"); cv.className = "dp-fill"; cv.setAttribute("aria-hidden", "true");
    items.set(el, { type: "fill", node: cv, src, last: "" });
    if (cs.position === "static") el.classList.add("dp-rel");
    el.insertBefore(cv, el.firstChild); el.classList.add("dp-host", "dp-nobg");
    loadTex(src);
    return true;
  }

  // ---------- RING: a 1px gold outline that used to be a masked pseudo-element ----------
  function paintRing(el, it) {
    const t = tex[it.src]; if (!t) return;
    const w = el.offsetWidth + 2, h = el.offsetHeight + 2, d = dpr(); if (w < 3 || h < 3) return false;
    const cv = it.node, cs = getComputedStyle(el);
    cv.width = Math.round(w * d); cv.height = Math.round(h * d);
    cv.style.cssText = `left:-1px;top:-1px;width:${w}px;height:${h}px;opacity:${it.opacity}`;
    const br = cs.borderTopLeftRadius, r = Math.min(br.endsWith("%") ? parseFloat(br) / 100 * w : parseFloat(br) || 0, w / 2, h / 2);
    const ctx = cv.getContext("2d"); ctx.setTransform(d, 0, 0, d, 0, 0); ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = pattern(ctx, t, { tw: w, th: h, ox: 0, oy: 0, repeat: false }); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect(.5, .5, w - 1, h - 1, Math.max(0, r - .5)); ctx.stroke();
    return true;
  }
  function addRing(el, pseudo) {
    const ps = getComputedStyle(el, pseudo), src = urlOf(ps.backgroundImage); if (!src) return false;
    const cv = document.createElement("canvas"); cv.className = "dp-ring"; cv.setAttribute("aria-hidden", "true");
    items.set(el, { type: "ring", node: cv, src, opacity: ps.opacity || 1 });
    el.appendChild(cv);
    loadTex(src).then(() => dirty.add(el));
    return true;
  }

  // ---------- registration, upkeep ----------
  const ro = new ResizeObserver(es => es.forEach(e => { if (items.has(e.target)) dirty.add(e.target); }));
  function add(el) {
    if (items.has(el) || el.closest("[data-dp-measure]")) return;
    let ok = false;
    if (el.matches(INK)) ok = addInk(el);
    else if (el.matches(FILL)) ok = addFill(el);
    else { const ring = Object.keys(RING).find(s => el.matches(s)); if (ring) ok = addRing(el, RING[ring]); else if (el.matches(STATIC)) ok = addStatic(el); }
    if (ok) { ro.observe(el); dirty.add(el); }
  }
  function scan(root) {
    if (root.nodeType !== 1) return;
    if (root.matches(ALL)) add(root);
    root.querySelectorAll(ALL).forEach(add);
  }
  const ours = n => n.nodeType === 1 && (n.classList.contains("dp-bg") || n.classList.contains("dp-ink") || n.classList.contains("dp-fill") || n.classList.contains("dp-ring") || n.dataset.dpMeasure);
  const mo = new MutationObserver(recs => {
    for (const rec of recs) {
      const t = rec.target.nodeType === 1 ? rec.target : rec.target.parentElement;
      if (!t || t.closest("[data-dp-measure]")) continue;
      rec.addedNodes.forEach(n => { if (!ours(n) && n.isConnected) scan(n); });
      // something rewrote a host's content (textContent, replaceChildren): put our layer back and redraw
      for (let el = t; el; el = el.parentElement) {
        const it = items.get(el); if (!it) continue;
        if (it.node.parentNode !== el) { if (it.type === "static" || it.type === "fill") el.insertBefore(it.node, el.firstChild); else el.appendChild(it.node); }
        dirty.add(el); break;
      }
    }
  });

  let last = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    for (const el of dirty) {
      dirty.delete(el);
      const it = items.get(el);
      if (!el.isConnected) { items.delete(el); ro.unobserve(el); continue; }
      if (it.type === "static") syncStatic(el, it);
      else if (it.type === "ink") { if (tex[it.src] && measure(el, it)) paintInk(el, it, true); }
      else if (it.type === "ring") paintRing(el, it);
      else if (it.type === "fill") { it.last = ""; paintFill(el, it); }
    }
    if (now - last < 33) return; last = now;                       // shimmer at ~30 fps is plenty
    for (const [el, it] of items) {
      if (it.type === "ink") paintInk(el, it, false);
      else if (it.type === "fill") paintFill(el, it);
    }
  }

  function start() {
    scan(document.body);
    mo.observe(document.body, { childList: true, characterData: true, subtree: true });
    window.addEventListener("resize", () => items.forEach((_, el) => dirty.add(el)));
    if (document.fonts) document.fonts.addEventListener("loadingdone", () => items.forEach((it, el) => { if (it.type === "ink") dirty.add(el); }));
    document.documentElement.classList.add("dp-on");
    requestAnimationFrame(frame);
  }
  const ready = document.fonts ? document.fonts.ready : Promise.resolve();
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => ready.then(start));
  else ready.then(start);
})();
