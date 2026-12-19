/* Small dependency-free SVG charts for the dashboard: line (with crosshair), monthly bars, ranking bars.
 * Labels are inserted with textContent only. Colours are CSS variables (--s1..--s8), so light/dark themes
 * swap in one place. One y-axis per chart, always. */
(function (root) {
  "use strict";
  var NS = "http://www.w3.org/2000/svg";

  function el(tag, attrs, parent) {
    var e = document.createElementNS(NS, tag);
    for (var k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function h(tag, cls, text, parent) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  function niceTicks(lo, hi, n) {
    if (!(hi > lo)) { hi = lo + 1; }
    var span = hi - lo, step = Math.pow(10, Math.floor(Math.log10(span / n))), err = n / span * step;
    if (err <= 0.15) step *= 10; else if (err <= 0.35) step *= 5; else if (err <= 0.75) step *= 2;
    var t0 = Math.floor(lo / step) * step, out = [];
    for (var v = t0, k = 0; k < 60; v += step, k++) { out.push(+v.toFixed(10)); if (v >= hi - step * 1e-9) break; }   // the top tick always covers the highest value
    return out;
  }
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function monthLabel(t) { var d = new Date(t); return MON[d.getUTCMonth()] + " " + d.getUTCFullYear(); }

  // Monthly or quarterly points with missing periods get explicit empty slots, so a line breaks and a bar is
  // left out instead of joining distant periods as if they were next to each other.
  function mIdx(t) { var d = new Date(t); return d.getUTCFullYear() * 12 + d.getUTCMonth(); }
  function fillGaps(points) {
    if (points.length < 2 || !points.every(function (p) { return new Date(p[0]).getUTCDate() === 1; })) return points;
    var ps = points.slice().sort(function (a, b) { return a[0] - b[0]; }), step = Infinity;
    for (var i = 1; i < ps.length; i++) step = Math.min(step, mIdx(ps[i][0]) - mIdx(ps[i - 1][0]));
    if (!(step >= 1)) return points;
    var have = {}; ps.forEach(function (p) { have[mIdx(p[0])] = p; });
    var out = [];
    for (var k = mIdx(ps[0][0]); k <= mIdx(ps[ps.length - 1][0]); k += step)
      out.push(have[k] || [Date.UTC(Math.floor(k / 12), k % 12, 1), null]);
    return out.length > 600 ? points : out;
  }

  var GID = 0;
  function gradient(svg, color, top, bottom) {        // vertical fade for areas: id is unique per drawing
    var id = "g" + (++GID), defs = el("defs", {}, svg), lg = el("linearGradient", { id: id, x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    var a = el("stop", { offset: "0%" }, lg), b = el("stop", { offset: "100%" }, lg);
    a.style.stopColor = color; a.style.stopOpacity = top; b.style.stopColor = color; b.style.stopOpacity = bottom;
    return "url(#" + id + ")";
  }
  function frame(container, height) {
    container.textContent = "";
    container.classList.add("chart");
    var w = Math.max(260, container.clientWidth || 640), hgt = height || 260;
    var svg = el("svg", { viewBox: "0 0 " + w + " " + hgt, width: "100%", height: hgt, role: "img" }, container);
    var tip = h("div", "chart-tip", null, container);
    tip.hidden = true;
    return { svg: svg, w: w, h: hgt, tip: tip };
  }

  function legend(container, series, kind) {
    var lg = h("div", "chart-legend", null, null);
    series.forEach(function (s) {
      var it = h("span", "lg-item", null, lg);
      var key = h("span", kind === "line" ? "lg-line" : "lg-rect", null, it);
      key.style.background = s.color;
      h("span", null, s.name, it);
    });
    container.insertBefore(lg, container.firstChild);
  }

  function showTip(f, x, y, title, rows) {
    f.tip.textContent = "";
    h("div", "tip-title", title, f.tip);
    rows.forEach(function (r) {
      var row = h("div", "tip-row", null, f.tip);
      if (r.color) { var k = h("span", "tip-key", null, row); k.style.background = r.color; }
      h("strong", null, r.value, row);
      if (r.name) h("span", "tip-name", r.name, row);
    });
    f.tip.hidden = false;
    // layout width, not the on-screen box: with CSS zoom on wide screens the box is scaled, the tip offsets are not
    var cw = f.svg.clientWidth || f.svg.getBoundingClientRect().width, scale = cw / f.w;
    var left = x * scale + 14, tw = f.tip.offsetWidth;
    if (left + tw > cw) left = x * scale - tw - 14;
    f.tip.style.left = Math.max(0, left) + "px";
    f.tip.style.top = Math.max(0, y * scale - 10) + "px";
  }

  function axes(f, m, y0, y1, yFmt, xs, xFmt, xTicksWanted) {
    var g = el("g", { "class": "axis" }, f.svg);
    var ticks = niceTicks(y0, y1, 5);
    var ys = function (v) { return m.t + (1 - (v - ticks[0]) / (ticks[ticks.length - 1] - ticks[0])) * (f.h - m.t - m.b); };
    ticks.forEach(function (v) {
      el("line", { x1: m.l, x2: f.w - m.r, y1: ys(v), y2: ys(v), "class": "grid" }, g);
      var t = el("text", { x: m.l - 6, y: ys(v) + 4, "text-anchor": "end" }, g);
      t.textContent = yFmt(v);
    });
    var room = Math.max(2, Math.floor((f.w - m.l - m.r) / 78));
    var n = xs.length, every = Math.max(1, Math.ceil(n / Math.min(xTicksWanted || 8, room)));
    return { ys: ys, y0: ticks[0], y1: ticks[ticks.length - 1], g: g, every: every };
  }

  /** Line chart. opts: series [{name, color, points:[[t, y|null], ...]}], yFmt, xFmt, height, zero */
  function line(container, opts) {
    var series = opts.series.filter(function (s) { return s.points.some(function (p) { return p[1] != null; }); })
      .map(function (s) { var c = {}; for (var k in s) c[k] = s[k]; c.points = fillGaps(s.points); return c; });
    var f = frame(container, opts.height);
    if (!series.length) { empty(container, opts.emptyText); return; }
    if (series.length >= 2) legend(container, series, "line");
    var xsSet = {};
    series.forEach(function (s) { s.points.forEach(function (p) { xsSet[p[0]] = 1; }); });
    var xs = Object.keys(xsSet).map(Number).sort(function (a, b) { return a - b; });
    var vals = [];
    series.forEach(function (s) { s.points.forEach(function (p) { if (p[1] != null) vals.push(p[1]); }); });
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    if (opts.zero) lo = Math.min(0, lo);
    else { var pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 1; lo -= pad; hi += pad; }
    var endLabels = series.length <= 4;
    var m = { l: 64, r: endLabels ? 72 : 16, t: 12, b: 28 };
    var yFmt = opts.yFmt || String, xFmt = opts.xFmt || monthLabel;
    var ax = axes(f, m, lo, hi, yFmt, xs, xFmt);
    var xScale = function (t) { return xs.length === 1 ? (m.l + f.w - m.r) / 2 : m.l + (t - xs[0]) / (xs[xs.length - 1] - xs[0]) * (f.w - m.l - m.r); };
    xs.forEach(function (t, i) {
      if (i % ax.every) return;
      var px = xScale(t), edge = f.w - px < 30;                // a label at the right edge ends there instead of spilling out
      var tx = el("text", { x: edge ? f.w - 2 : px, y: f.h - 8, "text-anchor": edge ? "end" : "middle" }, ax.g);
      tx.textContent = xFmt(t);
    });
    var lastYs = [];
    series.forEach(function (s) {
      var d = "", pen = false;
      s.points.forEach(function (p) {
        if (p[1] == null) { pen = false; return; }
        d += (pen ? "L" : "M") + xScale(p[0]).toFixed(1) + " " + ax.ys(p[1]).toFixed(1);
        pen = true;
      });
      if (opts.area && series.length === 1) {          // faint area under a single series, closed segment by segment
        var segs = d.split("M").filter(Boolean), y0 = ax.ys(Math.max(ax.y0, Math.min(0, ax.y1))), fillUrl = gradient(f.svg, s.color, 0.32, 0);
        segs.forEach(function (sg) {
          var pts = sg.split("L"), x0 = pts[0].split(" ")[0], x1 = pts[pts.length - 1].split(" ")[0];
          var a = el("path", { d: "M" + sg + "L" + x1 + " " + y0 + "L" + x0 + " " + y0 + "Z", "class": "series-area" }, f.svg); a.setAttribute("fill", fillUrl);
        });
      }
      var path = el("path", { d: d, "class": "series-line" + (s.emphasis === false ? " dim" : "") }, f.svg);
      path.style.stroke = s.color;
      s.points.forEach(function (p, i) {      // isolated points stay visible
        var prev = s.points[i - 1], next = s.points[i + 1];
        if (p[1] != null && (!prev || prev[1] == null) && (!next || next[1] == null)) {
          var c = el("circle", { cx: xScale(p[0]), cy: ax.ys(p[1]), r: 3 }, f.svg); c.style.fill = s.color;
        }
      });
      if (endLabels) {
        var last = null;
        s.points.forEach(function (p) { if (p[1] != null) last = p; });
        if (last) lastYs.push({ y: ax.ys(last[1]), x: xScale(last[0]), s: s, v: last[1] });
      }
    });
    lastYs.sort(function (a, b) { return a.y - b.y; });
    for (var i = 1; i < lastYs.length; i++) if (lastYs[i].y - lastYs[i - 1].y < 13) lastYs[i].y = lastYs[i - 1].y + 13;
    lastYs.forEach(function (L) {
      var dot = el("circle", { cx: L.x, cy: ax.ys(L.v), r: 3.5, "class": "end-dot" }, f.svg); dot.style.fill = L.s.color;
      var t = el("text", { x: L.x + 6, y: L.y + 4, "class": "end-label" }, f.svg);
      t.textContent = yFmt(L.v);          // identity comes from the legend and the line colour
    });
    var hair = el("line", { y1: m.t, y2: f.h - m.b, "class": "hair" }, f.svg);
    hair.style.display = "none";
    var hit = el("rect", { x: m.l, y: m.t, width: f.w - m.l - m.r, height: f.h - m.t - m.b, "class": "hit", tabindex: 0 }, f.svg);
    var at = function (idx) {
      var t = xs[idx], x = xScale(t);
      hair.setAttribute("x1", x); hair.setAttribute("x2", x); hair.style.display = "";
      var rows = [];
      series.forEach(function (s) {
        var p = s.points.find(function (q) { return q[0] === t; });
        rows.push({ color: s.color, name: series.length > 1 ? s.name : (opts.valueName || ""), value: p && p[1] != null ? yFmt(p[1]) : "no data" });
      });
      showTip(f, x, m.t + 10, xFmt(t), rows);
    };
    var cur = xs.length - 1;
    hit.addEventListener("pointermove", function (ev) {
      var r = f.svg.getBoundingClientRect(), x = (ev.clientX - r.left) * f.w / r.width, best = 0, bd = Infinity;
      xs.forEach(function (t, i) { var d = Math.abs(xScale(t) - x); if (d < bd) { bd = d; best = i; } });
      cur = best; at(best);
    });
    hit.addEventListener("pointerleave", function () { hair.style.display = "none"; f.tip.hidden = true; });
    hit.addEventListener("focus", function () { at(cur); });
    hit.addEventListener("blur", function () { hair.style.display = "none"; f.tip.hidden = true; });
    hit.addEventListener("keydown", function (ev) {
      if (ev.key === "ArrowLeft") { cur = Math.max(0, cur - 1); at(cur); ev.preventDefault(); }
      if (ev.key === "ArrowRight") { cur = Math.min(xs.length - 1, cur + 1); at(cur); ev.preventDefault(); }
    });
  }

  /** Vertical bars over time. opts: points [[t, y]], color, yFmt, xFmt, height, name, note(t) */
  function bars(container, opts) {
    var pts = fillGaps(opts.points);
    var f = frame(container, opts.height);
    if (!pts.some(function (p) { return p[1] != null; })) { empty(container, opts.emptyText); return; }
    var hi = Math.max.apply(null, pts.filter(function (p) { return p[1] != null; }).map(function (p) { return p[1]; }));
    var m = { l: 64, r: 16, t: opts.highlightLast ? 24 : 12, b: 28 };              // room above the tallest bar for its value label
    var yFmt = opts.yFmt || String, xFmt = opts.xFmt || monthLabel;
    var ax = axes(f, m, 0, hi, yFmt, pts);
    el("line", { x1: m.l, x2: f.w - m.r, y1: ax.ys(0), y2: ax.ys(0), "class": "baseline" }, f.svg);
    var n = pts.length, slot = (f.w - m.l - m.r) / n, bw = Math.min(56, Math.max(1, slot - (slot > 6 ? 2 : 0.5)));
    var lastI = -1; pts.forEach(function (p, i) { if (p[1] != null) lastI = i; });
    pts.forEach(function (p, i) {
      var x = m.l + i * slot + (slot - bw) / 2;
      if (i % ax.every === 0) { var t = el("text", { x: x + bw / 2, y: f.h - 8, "text-anchor": "middle" }, ax.g); t.textContent = xFmt(p[0]); }
      if (p[1] == null) return;
      var y = ax.ys(p[1]), y0 = ax.ys(0);
      var r = el("path", { d: roundedTop(x, y, bw, y0 - y, Math.min(5, bw / 2)), "class": "bar" + (opts.highlightLast && i !== lastI ? " muted" : ""), tabindex: 0 }, f.svg);
      r.style.fill = opts.color;
      if (opts.highlightLast && i === lastI) {
        var vl = el("text", { x: Math.min(f.w - m.r, x + bw / 2), y: y - 6, "text-anchor": x + bw / 2 > f.w - m.r - 30 ? "end" : "middle", "class": "bar-val" }, f.svg);
        vl.textContent = yFmt(p[1]);
      }
      var show = function () { showTip(f, x + bw / 2, y, xFmt(p[0]), [{ color: opts.color, value: yFmt(p[1]), name: opts.name || "" }]); };
      r.addEventListener("pointerenter", show); r.addEventListener("focus", show);
      r.addEventListener("pointerleave", function () { f.tip.hidden = true; }); r.addEventListener("blur", function () { f.tip.hidden = true; });
    });
  }

  /** Horizontal ranking bars. opts: items [{label, value, color, strong}], fmt, signed (draw from a zero line) */
  function hbars(container, opts) {
    var items = opts.items.filter(function (i) { return i.value != null; });
    container.textContent = "";
    container.classList.add("chart");
    if (!items.length) { empty(container, opts.emptyText); return; }
    var row = 30, w = Math.max(260, container.clientWidth || 640), hgt = items.length * row + 8;
    var svg = el("svg", { viewBox: "0 0 " + w + " " + hgt, width: "100%", height: hgt, role: "img" }, container);
    var fmtV = opts.fmt || String, longest = Math.max.apply(null, items.map(function (i) { return fmtV(i.value).length; }));
    var labelW = Math.min(230, w * 0.38), valW = Math.max(48, Math.round(longest * 7.2) + 12);
    var fitLabel = function (s) { var max = Math.floor((labelW - 10) / 6.9); return s.length > max ? s.slice(0, max - 1).replace(/\s+$/, "") + "…" : s; };
    var vals = items.map(function (i) { return i.value; });
    var lo = opts.signed ? Math.min(0, Math.min.apply(null, vals)) : 0, hi = Math.max(0, Math.max.apply(null, vals.map(opts.signed ? Number : Math.abs)));
    if (!(hi > lo)) hi = lo + 1;
    var x0 = labelW + (lo < 0 ? valW : 0), x1 = w - valW;
    var xs = function (v) { return x0 + (v - lo) / (hi - lo) * (x1 - x0); };
    if (lo < 0) el("line", { x1: xs(0), x2: xs(0), y1: 0, y2: hgt, "class": "baseline" }, svg);
    items.forEach(function (it, k) {
      var y = 4 + k * row, v = opts.signed ? it.value : Math.abs(it.value), a = xs(Math.min(0, v)), bw = Math.max(2, Math.abs(xs(v) - xs(0)));
      var t = el("text", { x: labelW - 8, y: y + row / 2 + 4, "text-anchor": "end", "class": it.strong ? "lbl strong" : "lbl" }, svg);
      t.textContent = fitLabel(it.label);
      if (t.textContent !== it.label) el("title", {}, t).textContent = it.label;
      var r = el("path", { d: v < 0 ? roundedLeft(a, y + 5, bw, row - 10, 5) : roundedRight(xs(0), y + 5, bw, row - 10, 5), "class": "bar" }, svg);
      r.style.fill = it.color;
      var tx = v < 0 ? el("text", { x: a - 6, y: y + row / 2 + 4, "text-anchor": "end", "class": it.strong ? "val strong" : "val" }, svg)
                     : el("text", { x: xs(0) + bw + 6, y: y + row / 2 + 4, "class": it.strong ? "val strong" : "val" }, svg);
      tx.textContent = fmtV(it.value);
    });
  }

  /** Sparkline: one thin line, the last point marked. No axes; the table beside it carries the numbers. */
  function spark(container, points, o) {
    o = o || {};
    container.textContent = "";
    var pts = fillGaps(points || []), w = o.w || 96, hgt = o.h || 24;
    var vals = pts.filter(function (p) { return p[1] != null; }).map(function (p) { return p[1]; });
    var svg = el("svg", { viewBox: "0 0 " + w + " " + hgt, width: o.fluid ? "100%" : w, height: hgt, preserveAspectRatio: o.fluid ? "none" : null, "class": "spark-svg", role: "img" }, container);
    if (vals.length < 2) { var tt = el("text", { x: 0, y: hgt / 2 + 4, "class": "spark-na" }, svg); tt.textContent = vals.length ? "1 month only" : "no trend yet"; return; }
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals); if (hi === lo) { hi += 1; lo -= 1; }
    var xs = function (i) { return 2 + i / (pts.length - 1) * (w - 6); }, ys = function (v) { return 3 + (1 - (v - lo) / (hi - lo)) * (hgt - 6); };
    var d = "", pen = false, last = null;
    pts.forEach(function (p, i) { if (p[1] == null) { pen = false; return; } d += (pen ? "L" : "M") + xs(i).toFixed(1) + " " + ys(p[1]).toFixed(1); pen = true; last = [xs(i), ys(p[1])]; });
    if (o.area) {
      var segs = d.split("M").filter(Boolean), fill = gradient(svg, o.color || "var(--accent)", 0.35, 0);
      segs.forEach(function (sg) { var q = sg.split("L"), x0 = q[0].split(" ")[0], x1 = q[q.length - 1].split(" ")[0];
        el("path", { d: "M" + sg + "L" + x1 + " " + hgt + "L" + x0 + " " + hgt + "Z", "class": "spark-area", fill: fill }, svg); });
    }
    var ln = el("path", { d: d, "class": "spark-line" }, svg);
    if (o.fluid) ln.setAttribute("vector-effect", "non-scaling-stroke");
    if (!o.fluid) el("circle", { cx: last[0], cy: last[1], r: 2.5, "class": "spark-dot" }, svg);
    var ttl = el("title", {}, svg); ttl.textContent = monthLabel(pts[0][0]) + " to " + monthLabel(pts[pts.length - 1][0]) + ": " + Math.round(vals[0]).toLocaleString("en-US") + " → " + Math.round(vals[vals.length - 1]).toLocaleString("en-US");
  }

  /** Heat grid. opts: rows [label], cols [label], cells [[{v, text}]], colorOf(v) -> css colour, rowName, colName, base [r, c] outlined */
  function heat(container, opts) {
    container.textContent = "";
    container.classList.add("chart");
    container.classList.add("heat-wrap");
    var tbl = h("table", "heat", null, container), thead = h("thead", null, null, tbl), tr = h("tr", null, null, thead);
    var corner = h("th", "heat-corner", null, tr); h("span", null, opts.rowName + " ↓ / " + opts.colName + " →", corner);
    opts.cols.forEach(function (c) { h("th", null, c, tr); });
    var tb = h("tbody", null, null, tbl);
    opts.rows.forEach(function (rl, i) {
      var r = h("tr", null, null, tb); h("th", null, rl, r);
      opts.cols.forEach(function (cl, j) {
        var cell = opts.cells[i][j], td = h("td", opts.base && opts.base[0] === i && opts.base[1] === j ? "base" : null, cell.text, r);
        td.style.background = opts.colorOf(cell.v);
        td.title = opts.rowName + " " + rl + ", " + opts.colName + " " + cl + ": " + cell.text;
      });
    });
  }

  function roundedTop(x, y, w, hgt, r) {
    if (hgt <= 0) return "";
    r = Math.min(r, hgt);
    return "M" + x + " " + (y + hgt) + "V" + (y + r) + "Q" + x + " " + y + " " + (x + r) + " " + y + "H" + (x + w - r) +
           "Q" + (x + w) + " " + y + " " + (x + w) + " " + (y + r) + "V" + (y + hgt) + "Z";
  }
  function roundedLeft(x, y, w, hgt, r) {
    r = Math.min(r, w, hgt / 2);
    return "M" + (x + w) + " " + y + "H" + (x + r) + "Q" + x + " " + y + " " + x + " " + (y + r) + "V" + (y + hgt - r) +
           "Q" + x + " " + (y + hgt) + " " + (x + r) + " " + (y + hgt) + "H" + (x + w) + "Z";
  }
  function roundedRight(x, y, w, hgt, r) {
    r = Math.min(r, w, hgt / 2);
    return "M" + x + " " + y + "H" + (x + w - r) + "Q" + (x + w) + " " + y + " " + (x + w) + " " + (y + r) + "V" + (y + hgt - r) +
           "Q" + (x + w) + " " + (y + hgt) + " " + (x + w - r) + " " + (y + hgt) + "H" + x + "Z";
  }
  function empty(container, text) {
    container.textContent = "";
    h("div", "chart-empty", text || "No validated data for this selection.", container);
  }


  /** Market cycle quadrant. opts: points [{label, x, y, n, focus}], xName, yName, labelTop (how many to label).
   *  x = change in registered deals (%), y = change in median AED/sqft (%). One shared scale per axis, zero lines
   *  split the four phases. Dots are sized by n (deals) within a narrow range so small markets stay readable. */
  function cycle(container, opts) {
    var pts = (opts.points || []).filter(function (p) { return p.x != null && p.y != null && isFinite(p.x) && isFinite(p.y); });
    container.textContent = "";
    container.classList.add("chart");
    if (!pts.length) { empty(container, opts.emptyText); return; }
    var w = Math.max(260, container.clientWidth || 640), hgt = opts.height || Math.round(Math.min(440, Math.max(300, w * 0.55)));
    var svg = el("svg", { viewBox: "0 0 " + w + " " + hgt, width: "100%", height: hgt, role: "img" }, container);
    var tip = h("div", "chart-tip", null, container); tip.hidden = true;
    var f = { svg: svg, w: w, h: hgt, tip: tip };
    var m = { l: 52, r: 16, t: 14, b: 36 };
    var ext = function (k) { var a = pts.map(function (p) { return Math.abs(p[k]); }); return Math.max(5, Math.max.apply(null, a) * 1.15); };
    var ex = ext("x"), ey = ext("y");
    var xs = function (v) { return m.l + (v + ex) / (2 * ex) * (w - m.l - m.r); };
    var ys = function (v) { return m.t + (1 - (v + ey) / (2 * ey)) * (hgt - m.t - m.b); };
    var g = el("g", { "class": "axis" }, svg);
    // four phases, faint fills
    [["rising", 0, ex, 0, ey], ["peaking", -ex, 0, 0, ey], ["easing", -ex, 0, -ey, 0], ["bottoming", 0, ex, -ey, 0]].forEach(function (q) {
      el("rect", { x: xs(q[1]), y: ys(q[4]), width: xs(q[2]) - xs(q[1]), height: ys(q[3]) - ys(q[4]), "class": "quad " + q[0] }, g);
    });
    niceTicks(-ex, ex, 4).forEach(function (v) {
      if (v < -ex || v > ex) return;
      el("line", { x1: xs(v), x2: xs(v), y1: m.t, y2: hgt - m.b, "class": v === 0 ? "zero" : "grid" }, g);
      var t = el("text", { x: xs(v), y: hgt - m.b + 15, "text-anchor": "middle" }, g); t.textContent = (v > 0 ? "+" : "") + v + "%";
    });
    niceTicks(-ey, ey, 4).forEach(function (v) {
      if (v < -ey || v > ey) return;
      el("line", { x1: m.l, x2: w - m.r, y1: ys(v), y2: ys(v), "class": v === 0 ? "zero" : "grid" }, g);
      var t = el("text", { x: m.l - 6, y: ys(v) + 4, "text-anchor": "end" }, g); t.textContent = (v > 0 ? "+" : "") + v + "%";
    });
    var xl = el("text", { x: (m.l + w - m.r) / 2, y: hgt - 4, "text-anchor": "middle", "class": "ax-title" }, g); xl.textContent = opts.xName;
    var yl = el("text", { x: 12, y: (m.t + hgt - m.b) / 2, "text-anchor": "middle", "class": "ax-title", transform: "rotate(-90 12 " + (m.t + hgt - m.b) / 2 + ")" }, g); yl.textContent = opts.yName;
    [["Rising", w - m.r - 8, m.t + 16, "end"], ["Peaking", m.l + 8, m.t + 16, "start"], ["Easing", m.l + 8, hgt - m.b - 8, "start"], ["Bottoming", w - m.r - 8, hgt - m.b - 8, "end"]]
      .forEach(function (q) { var t = el("text", { x: q[1], y: q[2], "text-anchor": q[3], "class": "quad-label" }, svg); t.textContent = q[0]; });
    var nMax = Math.max.apply(null, pts.map(function (p) { return p.n || 1; }));
    var byN = pts.slice().sort(function (a, b) { return (b.n || 0) - (a.n || 0); });
    var labelled = byN.slice(0, opts.labelTop == null ? 8 : opts.labelTop).concat(pts.filter(function (p) { return p.focus; }));
    byN.slice().reverse().forEach(function (p) {
      var r = 4 + 6 * Math.sqrt((p.n || 1) / nMax), cx = xs(p.x), cy = ys(p.y);
      var c = el("circle", { cx: cx, cy: cy, r: r, "class": "dot" + (p.focus ? " focus" : ""), tabindex: 0 }, svg);
      var show = function () { showTip(f, cx, cy, p.label, [
        { value: (p.y > 0 ? "+" : "") + p.y.toFixed(1) + "%", name: opts.yName },
        { value: (p.x > 0 ? "+" : "") + p.x.toFixed(1) + "%", name: opts.xName }].concat(p.n ? [{ value: p.n.toLocaleString("en-US"), name: "deals, last 12 months" }] : [])); };
      c.addEventListener("pointerenter", show); c.addEventListener("focus", show);
      c.addEventListener("pointerleave", function () { tip.hidden = true; }); c.addEventListener("blur", function () { tip.hidden = true; });
    });
    var placed = [];
    labelled.forEach(function (p) {
      var cx = xs(p.x), cy = ys(p.y), x = cx + 9, anchor = "start";
      if (x + 120 > w - m.r) { x = cx - 9; anchor = "end"; }
      var y = cy + 4;
      if (placed.some(function (q) { return Math.abs(q[0] - x) < 110 && Math.abs(q[1] - y) < 13; })) return;
      placed.push([x, y]);
      var t = el("text", { x: x, y: y, "text-anchor": anchor, "class": "dot-label" + (p.focus ? " strong" : "") }, svg); t.textContent = p.label;
    });
  }

  /** Donut: parts of one whole. Fixed colours per entity (passed in), a 2px surface gap between slices,
   *  the total in the middle and a legend that doubles as the table (value and share of each slice). */
  function donut(container, opts) {
    var items = opts.items.filter(function (i) { return i.value > 0; });
    container.textContent = "";
    container.classList.add("chart", "donut-wrap");
    if (!items.length) { empty(container, opts.emptyText); return; }
    var total = items.reduce(function (a, i) { return a + i.value; }, 0), S = 180, R = 84, r = 56, cx = S / 2, cy = S / 2;
    var svg = el("svg", { viewBox: "0 0 " + S + " " + S, width: S, height: S, role: "img", "class": "donut" }, container);
    var a0 = -Math.PI / 2;
    items.forEach(function (it) {
      var a1 = a0 + it.value / total * Math.PI * 2, big = a1 - a0 > Math.PI ? 1 : 0, d;
      if (items.length === 1) d = "M" + cx + " " + (cy - R) + "A" + R + " " + R + " 0 1 1 " + (cx - 0.01) + " " + (cy - R) + "L" + (cx - 0.01) + " " + (cy - r) + "A" + r + " " + r + " 0 1 0 " + cx + " " + (cy - r) + "Z";
      else d = "M" + (cx + R * Math.cos(a0)) + " " + (cy + R * Math.sin(a0)) + "A" + R + " " + R + " 0 " + big + " 1 " + (cx + R * Math.cos(a1)) + " " + (cy + R * Math.sin(a1)) +
        "L" + (cx + r * Math.cos(a1)) + " " + (cy + r * Math.sin(a1)) + "A" + r + " " + r + " 0 " + big + " 0 " + (cx + r * Math.cos(a0)) + " " + (cy + r * Math.sin(a0)) + "Z";
      var p = el("path", { d: d, "class": "slice" }, svg); p.style.fill = it.color;
      var tt = el("title", {}, p); tt.textContent = it.label + ": " + (opts.fmt || String)(it.value) + " (" + (it.value / total * 100).toFixed(1) + "%)";
      a0 = a1;
    });
    var t1 = el("text", { x: cx, y: cy + 2, "text-anchor": "middle", "class": "donut-total" }, svg); t1.textContent = opts.centerValue != null ? opts.centerValue : (opts.fmt || String)(total);
    var t2 = el("text", { x: cx, y: cy + 20, "text-anchor": "middle", "class": "donut-cap" }, svg); t2.textContent = opts.centerLabel || "total";
    var lg = h("ul", "donut-legend", null, container);
    items.forEach(function (it) {
      var li = h("li", null, null, lg), sw = h("span", "sw", null, li); sw.style.background = it.color;
      h("span", "nm", it.label, li); if (!opts.sharesOnly) h("span", "vl", (opts.fmt || String)(it.value), li); h("span", "pc", (it.value / total * 100).toFixed(1) + "%", li);
    });
  }

  // Charts are drawn in real pixels at the width their card has when drawn. The page can still change after that
  // (cards moved into the panel, empty cards hidden, a grid going from two columns to one, a phone rotating), which
  // would scale the drawing and shrink its text. So each chart remembers how it was drawn and redraws at the new width.
  var RO = typeof ResizeObserver === "function" ? new ResizeObserver(function (entries) {
    entries.forEach(function (e) {
      var c = e.target, d = c.__chart, w = c.clientWidth;
      if (!d || !w || Math.abs(Math.max(260, w) - d.w) < 4) return;
      if (!c.isConnected) { RO.unobserve(c); return; }
      d.fn(c, d.opts);
    });
  }) : null;
  function responsive(fn) {
    var wrapped = function (container, opts) {
      fn(container, opts);
      var svg = container.querySelector("svg"), vb = svg && svg.getAttribute("viewBox");
      container.__chart = { fn: wrapped, opts: opts, w: vb ? +vb.split(" ")[2] : 0 };
      if (RO && !container.__observed) { RO.observe(container); container.__observed = true; }
    };
    return wrapped;
  }

  root.Charts = { line: responsive(line), bars: responsive(bars), hbars: responsive(hbars), cycle: responsive(cycle), spark: spark, heat: heat, donut: donut, monthLabel: monthLabel, empty: empty };
})(window);
