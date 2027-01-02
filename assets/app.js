/* UAE RE Intelligence: management dashboard (static page; data from data/dashboard-data.json).
 * The page never contains figures itself: it renders whatever the exporter published, refreshes on its own
 * when a newer export appears, and shows only what the database's dash.* layer released as validated. */
(function () {
  "use strict";
  var D = null, MANIFEST = null, PAGE = "overview", SHEETS = [], FILTER_TEXT = "";
  var REFRESH_MINUTES = 10, STALE_HOURS = 36, TZ = "Asia/Dubai";
  var S = {                                     // per-page filter state (kept while you move between pages)
    overview: { emirate: "Abu Dhabi" },
    market: { emirate: "Abu Dhabi", district: "all", type: "all", stage: "all", range: "36", compare: [], compareAll: false },
    developers: { emirate: "Abu Dhabi", group: "AD_CORE", stage: "all" },
    projects: { emirate: "all", developer: "all", status: "all", q: "", selected: null },
    calculators: null,
    screener: { emirate: "Abu Dhabi", type: "all", only: "all" },
    alerts: { severity: "all", cat: "all", emirate: "all", focus: false, days: "30" },
    sources: {}
  };

  // ------------------------------------------------------------------ utilities
  function $(sel, ctx) { return (ctx || document).querySelector(sel); }
  function h(tag, cls, text, parent) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  function link(url, text, parent) {
    if (!url || !/^https?:\/\//i.test(url)) return h("span", null, text || "", parent);
    var a = h("a", null, text || url, parent);
    a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer";
    return a;
  }
  function rowsAll(block) {
    if (!block) return [];
    if (block._objs) return block._objs;
    var c = block.cols;
    block._objs = block.rows.map(function (r) { var o = {}; for (var i = 0; i < c.length; i++) o[c[i]] = r[i]; return o; });
    return block._objs;
  }
  // ------------------------------------------------------------------ the period filter (year, month, or a range of days)
  // One choice applies to every page: each dated table is cut to the rows whose period overlaps it. The data is monthly
  // (official figures quarterly or yearly), so days snap to the whole months, quarters or years that contain them.
  // The 12-month summaries are rebuilt from the monthly rows for the chosen period: counts and values are exact sums;
  // a median is shown only when the period is a single month (a median of medians would be an estimate, so it is left out).
  var DATE = { y: "all", m: "all", from: "", to: "" };
  try { var d0 = JSON.parse(localStorage.getItem("uae-re-period") || "null"); if (d0 && typeof d0 === "object") DATE = { y: d0.y || "all", m: d0.m || "all", from: d0.from || "", to: d0.to || "" }; } catch (e) { /* ignore */ }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function monthEnd(iso) { var y = +iso.slice(0, 4), m = +iso.slice(5, 7); return y + "-" + pad2(m) + "-" + pad2(new Date(Date.UTC(y, m, 0)).getUTCDate()); }
  function dateRange() {
    if (DATE.from || DATE.to) return { a: DATE.from || "0000-01-01", b: DATE.to || "9999-12-31" };
    if (DATE.y === "all") return null;
    if (DATE.m === "all") return { a: DATE.y + "-01-01", b: DATE.y + "-12-31" };
    var a = DATE.y + "-" + DATE.m + "-01"; return { a: a, b: monthEnd(a) };
  }
  function span(block, r) {
    var c = block.cols;
    if (c.indexOf("day") >= 0 && r.day) return [r.day, r.day];
    if (c.indexOf("month") >= 0 && r.month) return [r.month, monthEnd(r.month)];
    if (c.indexOf("quarter") >= 0 && r.quarter) { var q = r.quarter, y = +q.slice(0, 4), m = +q.slice(5, 7) + 2; return [q, monthEnd(y + "-" + pad2(m) + "-01")]; }
    if (c.indexOf("period_start") >= 0 && r.period_start) return [r.period_start, r.period_end || r.period_start];
    if (c.indexOf("detected_at") >= 0 && r.detected_at) return [r.detected_at.slice(0, 10), r.detected_at.slice(0, 10)];
    return null;
  }
  function rows(block) {
    var all = rowsAll(block), R = dateRange();
    if (!R || !block) return all;
    var key = R.a + "|" + R.b;
    if (block._fk === key) return block._f;
    var out;
    if (D && block === D.segment_summary) out = periodSegments(R);
    else if (D && block === D.developer_summary) out = periodDevelopers(R);
    else out = all.filter(function (r) { var sp = span(block, r); return !sp || (sp[0] <= R.b && sp[1] >= R.a); });
    block._fk = key; block._f = out;
    return out;
  }
  // emirates whose registered deals are dated by day and cover the chosen days (only for a From/To range)
  function dailyEmirates(R) {
    if (!(DATE.from || DATE.to) || !D || !D.sales_daily) return [];
    var first = {};
    rowsAll(D.sales_daily).forEach(function (r) { if (!first[r.emirate] || r.day < first[r.emirate]) first[r.emirate] = r.day; });
    return Object.keys(first).filter(function (em) { return first[em] <= R.a || (!DATE.from && R.a === "0000-01-01"); });
  }
  function monthsIn(list) { var m = {}; list.forEach(function (r) { m[r.month] = 1; }); return Object.keys(m).length; }
  function periodSegments(R) {
    var sm = rows(D.sales_monthly), rm = rows(D.rent_monthly), single = monthsIn(sm) === 1, g = {};
    var keyOf = function (r) { return [r.geo_level, r.emirate, r.geo_level === "district" ? r.district_id : "", r.property_type].join("|"); };
    sm.forEach(function (r) {
      var k = keyOf(r), o = g[k] || (g[k] = { geo_level: r.geo_level, emirate: r.emirate, district_id: r.geo_level === "district" ? r.district_id : null, district: r.geo_level === "district" ? r.district : null,
        property_type: r.property_type, deals_12m: 0, value_12m: 0, median_psf_12m: null, median_psf_prev_12m: null, n_psf_prev_12m: 0, psf_yoy_pct: null,
        offplan_share_pct: null, ready_median_price_12m: null, n_ready_12m: 0, median_rent_12m: null, n_rent_12m: 0, gross_yield_pct: null, _off: 0, _stage: 0 });
      if (r.market_stage === "all") { o.deals_12m += r.deals || 0; o.value_12m += r.value_aed || 0; if (single && r.median_psf != null) o.median_psf_12m = r.median_psf; }
      else { o._stage += r.deals || 0; if (r.market_stage === "off_plan") o._off += r.deals || 0;
        if (r.market_stage === "ready") { o.n_ready_12m += r.deals || 0; if (single) o.ready_median_price_12m = r.median_price_aed; } }
    });
    rm.forEach(function (r) { var o = g[keyOf(r)]; if (!o) return; o.n_rent_12m += r.contracts || 0; if (single) o.median_rent_12m = r.median_annual_rent_aed; });
    // a range of days, for an emirate whose records are dated by day (Dubai DLD): exact daily sums replace the months
    dailyEmirates(R).forEach(function (em) {
      Object.keys(g).forEach(function (k) { if (g[k].emirate === em) delete g[k]; });
      var sd = rows(D.sales_daily).filter(function (r) { return r.emirate === em; }), oneDay = R.a === R.b;
      sd.forEach(function (r) {
        var k = keyOf(r), o = g[k] || (g[k] = { geo_level: r.geo_level, emirate: r.emirate, district_id: r.geo_level === "district" ? r.district_id : null, district: r.geo_level === "district" ? r.district : null,
          property_type: r.property_type, deals_12m: 0, value_12m: 0, median_psf_12m: null, median_psf_prev_12m: null, n_psf_prev_12m: 0, psf_yoy_pct: null,
          offplan_share_pct: null, ready_median_price_12m: null, n_ready_12m: 0, median_rent_12m: null, n_rent_12m: 0, gross_yield_pct: null, _off: 0, _stage: 0 });
        if (r.market_stage === "all") { o.deals_12m += r.deals || 0; o.value_12m += r.value_aed || 0; if (oneDay && r.median_psf != null) o.median_psf_12m = r.median_psf; }
        else { o._stage += r.deals || 0; if (r.market_stage === "off_plan") o._off += r.deals || 0; if (r.market_stage === "ready") o.n_ready_12m += r.deals || 0; }
      });
      rows(D.rent_daily).forEach(function (r) { if (r.emirate !== em) return; var o = g[[r.geo_level, r.emirate, r.geo_level === "district" ? r.district_id : "", "all"].join("|")]; if (o) o.n_rent_12m += r.contracts || 0; });
    });
    return Object.keys(g).map(function (k) {
      var o = g[k]; if (o._stage) o.offplan_share_pct = o._off / o._stage * 100;
      if (o.median_rent_12m != null && o.ready_median_price_12m && o.n_ready_12m >= 5 && o.n_rent_12m >= 5) o.gross_yield_pct = o.median_rent_12m / o.ready_median_price_12m * 100;
      if (o.median_rent_12m != null && o.n_rent_12m < 5) o.median_rent_12m = null;
      delete o._off; delete o._stage; return o;
    }).filter(function (o) { return o.deals_12m > 0; });
  }
  function periodDevelopers(R) {
    var dm = rows(D.developer_monthly), single = monthsIn(dm) === 1, g = {}, emv = {};
    rows(D.sales_monthly).forEach(function (r) { if (r.geo_level === "emirate" && r.property_type === "all" && r.market_stage === "all") emv[r.emirate] = (emv[r.emirate] || 0) + (r.value_aed || 0); });
    dm.forEach(function (r) {
      var k = r.emirate + "|" + r.developer_id, o = g[k] || (g[k] = { emirate: r.emirate, developer_id: r.developer_id, deals_12m: 0, value_12m: 0, median_psf_12m: null, deals_prev_12m: null, value_prev_12m: null,
        median_psf_prev_12m: null, offplan_share_pct: null, share_of_value_pct: null, share_of_value_prev_pct: null, emirate_value_12m: emv[r.emirate] || null, _off: 0, _stage: 0 });
      if (r.market_stage === "all") { o.deals_12m += r.deals || 0; o.value_12m += r.value_aed || 0; if (single) o.median_psf_12m = r.median_psf; }
      else { o._stage += r.deals || 0; if (r.market_stage === "off_plan") o._off += r.deals || 0; }
    });
    return Object.keys(g).map(function (k) { var o = g[k]; if (o._stage) o.offplan_share_pct = o._off / o._stage * 100; if (o.emirate_value_12m) o.share_of_value_pct = o.value_12m / o.emirate_value_12m * 100; delete o._off; delete o._stage; return o; })
      .filter(function (o) { return o.deals_12m > 0; });
  }
  // the chosen period in words, snapped to the months that really hold data ("in 2025", "in Mar 2025", "Mar to Jun 2025")
  function periodLabelActive(em) {
    var R = dateRange(); if (!R) return null;
    if (em && dailyEmirates(R).indexOf(em) >= 0) {       // exact days for daily records
      var ds = rows(D.sales_daily).filter(function (r) { return r.emirate === em; }).map(function (r) { return r.day; }).sort();
      if (ds.length) return ds[0] === ds[ds.length - 1] ? "on " + fmtDate(ds[0]) : "from " + fmtDate(ds[0]) + " to " + fmtDate(ds[ds.length - 1]);
    }
    var ms = rows(D.sales_monthly).filter(function (r) { return !em || r.emirate === em; }).map(function (r) { return r.month; }).sort();
    if (!ms.length) { if (!DATE.from && !DATE.to) return DATE.m === "all" ? "in " + DATE.y : "in " + MONTHS[+DATE.m - 1] + " " + DATE.y; return "from " + fmtDate(R.a) + " to " + fmtDate(R.b); }
    var a = ms[0], b = ms[ms.length - 1], ml = function (x) { return MONTHS[+x.slice(5, 7) - 1] + " " + x.slice(0, 4) + (x.slice(0, 7) === D.as_of.slice(0, 7) ? " (to " + fmtDate(D.as_of) + ")" : ""); };
    if (a === b) return "in " + ml(a);
    if (a.slice(5, 7) === "01" && b.slice(5, 7) === "12" && a.slice(0, 4) === b.slice(0, 4)) return "in " + a.slice(0, 4);
    return "from " + ml(a) + " to " + ml(b);
  }
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function dateBar(root) {
    var bar = h("div", "datebar", null, root); bar.setAttribute("role", "group"); bar.setAttribute("aria-label", "Period");
    var NS = "http://www.w3.org/2000/svg", ic = document.createElementNS(NS, "svg"), pa = document.createElementNS(NS, "path");
    ic.setAttribute("viewBox", "0 0 24 24"); ic.setAttribute("class", "db-ic"); ic.setAttribute("aria-hidden", "true"); pa.setAttribute("d", "M4 6h16v14H4zM4 10h16M8 3v5M16 3v5"); ic.appendChild(pa); bar.appendChild(ic);
    h("span", "db-k", "Period", bar);
    var years = {}, lo = "9999", hi = "0000";
    [D.sales_monthly, D.rent_monthly, D.official_stats, D.project_quarterly].forEach(function (b) { rowsAll(b).forEach(function (r) { var sp = span(b, r); if (!sp) return; var y0 = +sp[0].slice(0, 4), y1 = +sp[1].slice(0, 4); for (var y = y0; y <= y1; y++) years[y] = 1; if (sp[0] < lo) lo = sp[0]; if (sp[1] > hi) hi = sp[1]; }); });
    var mk = function (lbl, opts, val, on) { var l = h("label", "db-f", null, bar); h("span", "sr-only", lbl, l); var se = h("select", null, null, l); se.setAttribute("aria-label", lbl);
      opts.forEach(function (o) { var op = h("option", null, o[1], se); op.value = o[0]; }); se.value = val; se.addEventListener("change", function () { on(se.value); }); return se; };
    var apply = function () { try { localStorage.setItem("uae-re-period", JSON.stringify(DATE)); } catch (e) { /* ignore */ } render(); };
    var ys = Object.keys(years).sort().reverse();
    mk("Year", [["all", "All years"]].concat(ys.map(function (y) { return [y, y]; })), DATE.y, function (v) { DATE.y = v; if (v === "all") DATE.m = "all"; DATE.from = DATE.to = ""; apply(); });
    var msel = mk("Month", [["all", "All months"]].concat(MONTHS.map(function (m, i) { return [pad2(i + 1), m]; })), DATE.m, function (v) { DATE.m = v; DATE.from = DATE.to = ""; apply(); });
    msel.disabled = DATE.y === "all";
    var dsep = h("span", "db-or", "or days", bar);
    var di = function (lbl, key) { var l = h("label", "db-f", null, bar); h("span", "db-dk", lbl, l); var inp = h("input", null, null, l); inp.type = "date"; inp.value = DATE[key];
      if (lo < "9999") inp.min = lo; if (hi > "0000") inp.max = hi; inp.addEventListener("change", function () { DATE[key] = inp.value; if (inp.value) { DATE.y = "all"; DATE.m = "all"; } apply(); }); };
    di("From", "from"); di("To", "to");
    var R = dateRange();
    if (R) { var rs = h("button", "db-reset", "Reset", bar); rs.type = "button"; rs.addEventListener("click", function () { DATE = { y: "all", m: "all", from: "", to: "" }; apply(); });
      var em0 = S[PAGE] && S[PAGE].emirate !== "all" ? S[PAGE].emirate : null, pl0 = periodLabelActive(em0);
      h("span", "db-now", pl0 ? "Showing " + pl0.replace(/^(in|on) /, "") : "", bar); }
    dsep.title = "Dubai registered deals: exact days. Monthly or yearly figures (such as ADREC's) use the months or years that contain the days.";
  }
  function t(d) { return Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) || 1); }
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function fmtDate(d) { if (!d) return "n/a"; var x = new Date(t(d)); return x.getUTCDate() + " " + MON[x.getUTCMonth()] + " " + x.getUTCFullYear(); }
  function fmtMonth(d) { var x = new Date(typeof d === "number" ? d : t(d)); return MON[x.getUTCMonth()] + " " + x.getUTCFullYear(); }
  function fmtQuarter(ms) { var x = new Date(ms); return "Q" + (Math.floor(x.getUTCMonth() / 3) + 1) + " " + x.getUTCFullYear(); }
  function fmtTime(iso) {
    if (!iso) return "n/a";
    try { return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) + " UAE"; }
    catch (e) { return iso; }
  }
  function num(v, dp) { dp = typeof dp === "number" ? dp : 0; return v == null ? "n/a" : (+v).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }); }
  function aed(v) {
    if (v == null) return "n/a";
    var a = Math.abs(v);
    if (a >= 1e9) return "AED " + (v / 1e9).toFixed(a >= 1e10 ? 1 : 2) + "bn";
    if (a >= 1e6) return "AED " + (v / 1e6).toFixed(a >= 1e7 ? 1 : 2) + "m";
    return "AED " + num(v);
  }
  function aedShort(v) { return v == null ? "n/a" : aed(v).replace("AED ", ""); }
  function psf(v) { return v == null ? "n/a" : "AED " + num(v) + "/sqft"; }
  function pct(v, dp) { return v == null ? "n/a" : (+v).toFixed(dp == null ? 1 : dp) + "%"; }
  function signed(v, dp, unit) { return v == null ? "n/a" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(dp == null ? 1 : dp) + (unit || "%"); }
  function change(cur, prev) { return cur == null || !prev ? null : (cur / prev - 1) * 100; }
  function uniq(a) { return a.filter(function (x, i) { return a.indexOf(x) === i; }); }
  function label(s) { return s == null ? "n/a" : String(s).replace(/_/g, " ").replace(/^./, function (c) { return c.toUpperCase(); }); }
  function toast(msg) { var e = $("#toast"); e.textContent = msg; e.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(function () { e.hidden = true; }, 5000); }

  function devs() { return rows(D.developers); }
  function devById(id) { return devs().find(function (d) { return d.developer_id === id; }); }
  function devName(id) { var d = devById(id); return d ? d.name : "Developer " + id; }
  function focusDev() { return devs().find(function (d) { return d.is_focus; }); }
  var COLOR_CACHE = null;
  function devColor(id) {                       // colour follows the developer, never its rank
    if (!COLOR_CACHE) {
      COLOR_CACHE = {}; var k = 2;
      devs().forEach(function (d) { if (d.is_focus) COLOR_CACHE[d.developer_id] = "var(--s1)"; });
      devs().forEach(function (d) { if (!d.is_focus) COLOR_CACHE[d.developer_id] = k <= 8 ? "var(--s" + (k++) + ")" : "var(--other)"; });
    }
    return COLOR_CACHE[id] || "var(--other)";
  }
  function emirates() {
    var e = uniq(rows(D.sales_monthly).map(function (r) { return r.emirate; }).concat(rows(D.official_stats).map(function (r) { return r.emirate; })).filter(Boolean));
    if (e.indexOf("Abu Dhabi") < 0) e.unshift("Abu Dhabi");
    return e.sort(function (a, b) { return (a !== "Abu Dhabi") - (b !== "Abu Dhabi") || a.localeCompare(b); });
  }
  function completeMonthCutoff() {              // the as-of month is partial: trend lines stop at the month before
    var a = D.as_of, cut = t(a.slice(0, 7) + "-01"), R = dateRange();
    if (R && R.b.slice(0, 7) < a.slice(0, 7)) {      // a past period: "latest" windows end with the period's last month
      var y = +R.b.slice(0, 4), m = +R.b.slice(5, 7); cut = t((m === 12 ? y + 1 : y) + "-" + pad2(m === 12 ? 1 : m + 1) + "-01");
    }
    return cut;
  }

  // ------------------------------------------------------------------ export registry
  function sheet(name, header, data) { SHEETS.push({ name: name, rows: [header].concat(data), header: 1 }); }
  function about(pageTitle) {
    var r = [["UAE Real Estate Intelligence: management dashboard export"], []];
    if (D.data_mode !== "live") r.push(["WARNING", "DEMO FIGURES, NOT REAL DATA. Every figure is invented, including any next to a real developer or district name. Do not use, quote or share."], []);
    r.push(["Page", pageTitle], ["Filters", FILTER_TEXT || "none"], ["Data as of", D.as_of], ["Data exported by the system", fmtTime(D.generated_at)],
           ["Downloaded", fmtTime(new Date().toISOString())], ["Data mode", D.data_mode], ["Schema version", D.schema_version], [], ["Validation policy"]);
    D.validation_policy.forEach(function (p) { r.push(["", p]); });
    r.push([], ["Sources: see the 'Sources' sheet on the Sources page export, or the dashboard's Sources and data quality page."]);
    return { name: "About", rows: r, header: 0 };
  }

  // ------------------------------------------------------------------ generic table with sorting + export
  function table(parent, cols, data, opts) {
    opts = opts || {};
    var wrap = h("div", "table-wrap", null, parent), tbl = h("table", "data", null, wrap);
    var thead = h("thead", null, null, tbl), tr = h("tr", null, null, thead), tbody = h("tbody", null, null, tbl);
    var sortKey = opts.sortKey || null, desc = opts.desc !== false;
    // show only what the data has: a number column with no value in any row is left out, and so is a row with no number
    // in any column; both come back on their own once the data loads (nothing is estimated to fill them)
    var cellVal = function (c, r) { return c.get ? c.get(r) : r[c.key]; };
    if (!opts.keepEmpty && data.length) {
      var hadNum = cols.some(function (c) { return c.num; });
      cols = cols.filter(function (c) { return !c.num || c.render || data.some(function (r) { return cellVal(c, r) != null; }); });
      var numCols = cols.filter(function (c) { return c.num && !c.render; });
      if (numCols.length) data = data.filter(function (r) { return numCols.some(function (c) { return cellVal(c, r) != null; }); });
      if (hadNum && (!numCols.length || !data.length)) wrap.classList.add("all-missing");
    }
    function draw() {
      tbody.textContent = "";
      var d = data.slice();
      if (sortKey) {
        var c = cols.find(function (x) { return x.key === sortKey; });
        var val = c && c.sortVal ? c.sortVal : function (r) { return r[sortKey]; };
        d.sort(function (a, b) {
          var x = val(a), y = val(b);
          if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
          return (typeof x === "number" ? x - y : String(x).localeCompare(String(y))) * (desc ? -1 : 1);
        });
      }
      if (!d.length) { wrap.classList.add("all-missing"); var er = h("tr", null, null, tbody), td = h("td", "na", opts.emptyText || "No validated data for this selection.", er); td.colSpan = cols.length; }
      d.forEach(function (r) {
        var row = h("tr", (opts.rowClass ? opts.rowClass(r) : "") + (opts.onClick ? " clickable" : ""), null, tbody);
        if (opts.onClick) { row.tabIndex = 0; row.addEventListener("click", function () { opts.onClick(r); }); row.addEventListener("keydown", function (e) { if (e.key === "Enter") opts.onClick(r); }); }
        cols.forEach(function (c) {
          var v = c.get ? c.get(r) : r[c.key];
          var cell = h("td", (c.num ? "num" : "") + (c.cls ? " " + c.cls : "") + (v == null ? " na" : ""), null, row);
          if (c.render) c.render(cell, r); else cell.textContent = v == null ? (opts.keepEmpty ? (c.nullText == null ? "n/a" : typeof c.nullText === "function" ? c.nullText(r) : c.nullText) : "–") : (c.fmt ? c.fmt(v, r) : String(v));
        });
      });
    }
    cols.forEach(function (c) {
      var th = h("th", c.num ? "num" : "", c.label, tr);
      var ind = h("span", "sort-ind", "", th);
      th.addEventListener("click", function () {
        if (sortKey === c.key) desc = !desc; else { sortKey = c.key; desc = !!c.num; }
        Array.prototype.forEach.call(tr.querySelectorAll(".sort-ind"), function (s) { s.textContent = ""; });
        ind.textContent = desc ? "▼" : "▲"; draw();
      });
    });
    draw();
    if (opts.exportName) {
      sheet(opts.exportName, cols.map(function (c) { return c.xLabel || c.label; }), data.map(function (r) {
        return cols.map(function (c) { var v = c.xGet ? c.xGet(r) : (c.get ? c.get(r) : r[c.key]); return v == null ? "" : v; });
      }));
    }
    return wrap;
  }

  // ------------------------------------------------------------------ filter controls
  function filters(parent, defs, state, onChange) {
    var bar = h("div", "filters", null, parent), parts = [];
    defs.forEach(function (f) {
      var l = h("label", null, f.label, bar);
      if (f.type === "check") {
        var cb = h("input", null, null, l); cb.type = "checkbox"; cb.checked = !!state[f.key];
        cb.addEventListener("change", function () { state[f.key] = cb.checked; onChange(); });
        if (state[f.key]) parts.push(f.label);
        return;
      }
      if (f.type === "text") {
        var inp = h("input", null, null, l); inp.type = "search"; inp.value = state[f.key] || ""; inp.placeholder = f.placeholder || "";
        inp.addEventListener("input", function () { state[f.key] = inp.value; clearTimeout(inp._t); inp._t = setTimeout(onChange, 250); });
        if (state[f.key]) parts.push(f.label + ": " + state[f.key]);
        return;
      }
      var sel = h("select", null, null, l);
      f.options.forEach(function (o) { var op = h("option", null, o[1], sel); op.value = o[0]; });
      sel.value = state[f.key];
      if (sel.value !== String(state[f.key])) { state[f.key] = f.options[0][0]; sel.value = state[f.key]; }
      sel.addEventListener("change", function () { state[f.key] = sel.value; if (f.key === "emirate") state._userEmirate = true; onChange(); });
      var cur = f.options.find(function (o) { return String(o[0]) === String(state[f.key]); });
      parts.push(f.label + ": " + (cur ? cur[1] : state[f.key]));
    });
    FILTER_TEXT = parts.join(" · ");
    h("div", "filter-summary", "Filters: " + FILTER_TEXT, parent);
    return bar;
  }
  function opt(list, allLabel) { return (allLabel ? [["all", allLabel]] : []).concat(list.map(function (x) { return Array.isArray(x) ? x : [x, label(x)]; })); }

  var EXN = 0;                                  // exhibit counter, reset on every page draw
  function card(parent, title, note, cls, source) {
    var c = h("section", "card" + (cls ? " " + cls : ""), null, parent);
    var head = h("div", "card-head", null, c), left = h("div", null, null, head);
    h("div", "ex-label", "Exhibit " + (++EXN), left);
    h("h2", null, title, left);
    if (note) h("p", "note", note, left);
    if (source) { var sp = h("p", "ex-source", null, c); h("b", null, "Source: ", sp); sp.appendChild(document.createTextNode(source)); }
    c._head = head;
    return c;
  }
  var ICONS = {                                 // 24px line icons for KPI cards
    deals: "M4 7h16v12H4zM8 7V5h8v2M4 12h16", value: "M12 3v18M17 7.5c0-1.9-2.2-3-5-3s-5 1.1-5 3 2.2 2.8 5 3.4 5 1.5 5 3.6-2.2 3-5 3-5-1.1-5-3",
    price: "M3 12l9-9h8v8l-9 9zM15.5 8.5h.01", rent: "M8 14a4 4 0 1 1 3.9-5H21v3h-2v3h-3v-3h-4.1A4 4 0 0 1 8 14z", yield: "M5 19L19 5M7 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
    share: "M12 3a9 9 0 1 0 9 9h-9z M14 3.2A9 9 0 0 1 20.8 10H14z" };
  function tileIcon(parent, name, tone) {
    var NS = "http://www.w3.org/2000/svg", b = h("span", "t-ic tone-" + tone, null, parent), sv = document.createElementNS(NS, "svg"), pa = document.createElementNS(NS, "path");
    sv.setAttribute("viewBox", "0 0 24 24"); sv.setAttribute("aria-hidden", "true"); pa.setAttribute("d", ICONS[name]); sv.appendChild(pa); b.appendChild(sv);
  }
  function tile(parent, k, v, d, basis, cls, spark, icon) {
    var e = h("div", "tile" + (cls ? " " + cls : ""), null, parent);
    if (icon) { var kr = h("div", "k-row", null, e); tileIcon(kr, icon[0], icon[1]); h("div", "k", k, kr); } else
    h("div", "k", k, e); bigValue(h("div", "v" + (v === "n/a" ? " na" : ""), null, e), v);
    if (d) { var dd = h("div", "d", null, e); if (typeof d === "string") dd.textContent = d; else d(dd); }
    if (basis) h("div", "basis", basis, e);
    if (spark && spark.filter(function (p) { return p[1] != null; }).length >= 3) { var sp = h("div", "tile-spark", null, e); sp.title = spark.title || "Last 24 complete months"; Charts.spark(sp, spark, { w: 200, h: 40, fluid: true, area: true }); }
    return e;
  }
  function bigValue(el, v) {                    // "AED 52.5bn" -> small "AED", large "52.5", small "bn": same text, clearer hierarchy
    var m = /^(AED )?([−+-]?[\d.,]+)(bn|m|\/sqft|%)?$/.exec(String(v));
    if (!m) { el.textContent = v; return; }
    if (m[1]) h("span", "unit pre", "AED", el);
    el.appendChild(document.createTextNode(m[2]));
    if (m[3]) h("span", "unit", m[3], el);
  }
  function section(parent, title) { return h("h2", "section-title", title, parent); }
  function delta(parent, v, unit, suffix) {
    if (v == null) { parent.textContent = suffix ? "change n/a" : ""; return; }
    var s = h("span", v >= 0 ? "up" : "down", (v >= 0 ? "↑ " : "↓ ") + signed(v, 1, unit || "%"), parent);
    if (suffix) parent.appendChild(document.createTextNode(" " + suffix));
    return s;
  }

  // ------------------------------------------------------------------ data selectors
  function salesSeries(f) {                     // f: emirate, district, type, stage
    var geo = f.district === "all" ? "emirate" : "district";
    return rows(D.sales_monthly).filter(function (r) {
      return r.geo_level === geo && r.emirate === f.emirate && (geo === "emirate" || String(r.district_id) === String(f.district)) &&
             r.property_type === (f.type || "all") && r.market_stage === (f.stage || "all");
    }).sort(function (a, b) { return a.month < b.month ? -1 : 1; });
  }
  function rentSeries(f) {
    var geo = f.district === "all" ? "emirate" : "district";
    return rows(D.rent_monthly).filter(function (r) {
      return r.geo_level === geo && r.emirate === f.emirate && (geo === "emirate" || String(r.district_id) === String(f.district)) && r.property_type === (f.type || "all");
    }).sort(function (a, b) { return a.month < b.month ? -1 : 1; });
  }
  function inRange(ms, range) {
    if (ms >= completeMonthCutoff()) return false;
    if (range === "all") return true;
    var end = new Date(completeMonthCutoff()); end.setUTCMonth(end.getUTCMonth() - (+range)); return ms >= end.getTime();
  }
  function seg(emirate, districtId, type) {
    return rows(D.segment_summary).find(function (r) {
      return r.emirate === emirate && r.property_type === (type || "all") &&
             (districtId == null || districtId === "all" ? r.geo_level === "emirate" : r.geo_level === "district" && String(r.district_id) === String(districtId));
    });
  }
  function districts(emirate) {
    var seen = {}, out = [];
    rows(D.segment_summary).forEach(function (r) { if (r.geo_level === "district" && r.emirate === emirate && !seen[r.district_id]) { seen[r.district_id] = 1; out.push([String(r.district_id), r.district]); } });
    return out.sort(function (a, b) { return a[1].localeCompare(b[1]); });
  }
  function types(emirate) {
    return uniq(rows(D.segment_summary).filter(function (r) { return r.emirate === emirate && r.property_type !== "all"; }).map(function (r) { return r.property_type; })).sort();
  }

  // ================================================================== PAGES
  var PAGES = {};

  // ------------------------------------------------------------------ overview
  // ------------------------------------------------------------------ overview: the morning brief
  // Every sentence below is computed from the exported figures. A sentence whose figures are missing is left out,
  // never filled in. Month comparisons use complete months only.
  function monthAdd(ms, k) { var d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, 1); }
  function sumDeals(list, from, to) {
    var n = 0, hit = 0;
    list.forEach(function (r) { var m = t(r.month); if (m >= from && m < to && r.deals != null) { n += r.deals; hit++; } });
    return hit ? n : null;
  }
  function cyclePoints(emirate) {                 // districts: deals and median AED/sqft, last 12 complete months vs the 12 before
    var cut = completeMonthCutoff(), y1 = monthAdd(cut, -12), y0 = monthAdd(cut, -24), by = {};
    rows(D.sales_monthly).forEach(function (r) {
      if (r.geo_level !== "district" || r.emirate !== emirate || r.property_type !== "all" || r.market_stage !== "all") return;
      (by[r.district_id] = by[r.district_id] || { name: r.district, rows: [] }).rows.push(r);
    });
    return Object.keys(by).map(function (id) {
      var d = by[id], now = sumDeals(d.rows, y1, cut), prev = sumDeals(d.rows, y0, y1), sg = seg(emirate, id, "all");
      if (!now || !prev || now < 20 || prev < 20 || !sg || sg.psf_yoy_pct == null) return null;   // same 20-deal rule as the price change
      return { label: d.name, x: change(now, prev), y: sg.psf_yoy_pct, n: now, id: id };
    }).filter(Boolean);
  }
  function phase(p) { return p.y >= 0 ? (p.x >= 0 ? "Rising" : "Peaking") : (p.x >= 0 ? "Bottoming" : "Easing"); }

  // ---- what the figures really cover, and what an empty figure is waiting for (1.1.1)
  function covRow(em, basis) { return rows(D.coverage).find(function (r) { return r.emirate === em && r.basis === basis; }); }
  function yearBack(d) { return d ? (parseInt(d.slice(0, 4), 10) - 1) + d.slice(4) : d; }
  function covText(em, basis) {      // "Last 12 months to …" only when the data really spans the year
    var pl = periodLabelActive(em); if (pl) return pl.charAt(0).toUpperCase() + pl.slice(1);
    var c = covRow(em, basis);
    if (!c || !c.records) return null;
    if (c.days_with_data >= 300) return "Last 12 months to " + fmtDate(c.last_date);
    return "Data " + fmtDate(c.first_date) + " to " + fmtDate(c.last_date) + " (" + num(c.days_with_data) + " days; history still loading)";
  }
  function periodWords(em, basis) {  // for sentences: "in the last 12 months" or "from 10 Nov to 14 Dec 2026"
    var pl = periodLabelActive(em); if (pl) return pl;
    var c = covRow(em, basis);
    if (!c || !c.records) return "in the last 12 months";
    return c.days_with_data >= 300 ? "in the last 12 months" : "from " + fmtDate(c.first_date) + " to " + fmtDate(c.last_date);
  }
  // Deal-level figures take over from the official totals once an emirate has about a month of registered deals
  // (Abu Dhabi's day-by-day ADREC reads start with a few days); until then the official figures stay in front.
  function enoughDeals(em) { var c = covRow(em, "sales"); return !!(c && c.days_with_data >= 28); }
  function waitText(em, what) {
    var dubai = em === "Dubai", c = covRow(em, "sales"), l = covRow(em, "leases");
    if (what === "rent") return dubai ? (l && l.records ? "fewer than 5 registered leases" : "waiting for Ejari leases from Data.Dubai (loading daily within the API quota)")
                                      : "waiting for Abu Dhabi lease data (ADREC data access requested)";
    if (what === "yield") return dubai ? (l && l.records ? "needs 5 ready sales and 5 leases in the same period" : "waiting for Ejari leases (then median rent ÷ median ready price)")
                                       : "waiting for Abu Dhabi deal and lease data (ADREC data access requested)";
    if (what === "share") return dubai ? "waiting for the DLD project register to link Dubai projects to developers"
                                       : "waiting for Abu Dhabi deal-level data (ADREC data access requested)";
    if (what === "yoy") {
      if (!c || !c.records) return "waiting for registered deals";
      return "waiting for the same dates a year earlier (" + fmtDate(yearBack(c.first_date)) + " to " + fmtDate(yearBack(c.last_date)) +
        (c.prev_records ? ": " + num(c.prev_records) + " deals so far, 20 needed" : ": not loaded yet") + "); fills in with the history backfill";
    }
    return "waiting for data";
  }
  // ------------------------------------------------------------------ report furniture: page heading, exhibit titles, sources
  var ART = { overview: "hero-city", market: "spot-market", screener: "spot-screener", developers: "spot-developers", projects: "spot-projects",
              calculators: "spot-calculator", alerts: "spot-alerts", sources: "spot-sources" };      // original drawings in assets/img, no outside images
  // Landmark photos behind the page headers: freely licensed files kept in assets/img/photos, credited on the banner.
  // Each entry: file, who took it, the licence, and the file's page on Wikimedia Commons.
  var PHOTOS = {};
  // Full-page background: a freely licensed photo of the emirate being viewed, behind the whole dashboard.
  var BG = {
    "Abu Dhabi": { file: "abu-dhabi.jpg", title: "Skylines of Abu Dhabi", author: "Makalu", license: "CC0 1.0", url: "https://commons.wikimedia.org/wiki/File:Skylines_of_Abu_Dhabi_by_Makalu.jpg" },
    "Dubai": { file: "dubai.jpg", title: "Dubai Marina", author: "Francisco Anzola", license: "CC BY 2.0", url: "https://commons.wikimedia.org/wiki/File:Dubai_Marina_(12627723853).jpg" }
  };
  function pageBackground() {
    var em = S[PAGE] && S[PAGE].emirate === "Dubai" ? "Dubai" : "Abu Dhabi", ph = BG[em], root = document.documentElement;
    root.setAttribute("data-bg", em === "Dubai" ? "dubai" : "abu-dhabi");
    var cr = $("#bg-credit");
    if (!cr) { cr = h("div", "bg-credit", null, document.body); cr.id = "bg-credit"; }
    cr.textContent = "Photo: "; link(ph.url, ph.title, cr); cr.appendChild(document.createTextNode(" by " + ph.author + ", " + ph.license));
  }
  // the content below the page heading sits on one large translucent panel over the photo
  function panelize(root) {
    var head = root.querySelector(":scope > .page-head"); if (!head) return;
    var panel = h("div", "panel", null, null), n = head.nextElementSibling;
    // on the overview, the key figures sit right on the photo, under the headline
    if (PAGE === "overview") {
      var lift = root.querySelectorAll(":scope > .equation, :scope > .tiles.kpis"), after = head;
      Array.prototype.forEach.call(lift, function (e) { e.classList.add("on-photo"); after.parentNode.insertBefore(e, after.nextSibling); after = e; });
      n = after.nextElementSibling;
    }
    var move = []; while (n) { move.push(n); n = n.nextElementSibling; }
    if (!move.length) return;
    root.insertBefore(panel, move[0]);
    move.forEach(function (e) { panel.appendChild(e); });
  }
  function pageHead(root, kicker, title, sub) {
    var ph0 = PHOTOS[PAGE];
    if (ph0) {
      var ph = h("div", "page-head photo" + (PAGE === "overview" ? " hero" : ""), null, root);
      ph.style.backgroundImage = "url(\"assets/img/photos/" + ph0.file + "\")";
      if (ph0.pos) ph.style.backgroundPosition = ph0.pos;
      var cr = h("div", "ph-credit", "Photo: ", ph); link(ph0.url, ph0.title, cr); cr.appendChild(document.createTextNode(" by " + ph0.author + ", " + ph0.license));
      var l0 = h("div", "ph-text", null, ph);
      if (kicker) h("div", "ph-kicker", kicker, l0);
      h("h1", null, title, l0);
      if (sub) h("p", "ph-sub", sub, l0);
      return ph;
    }
    // every page opens on a skyline banner of the emirate being viewed (original drawings in assets/img; Abu Dhabi when "all")
    var em = S[PAGE] && S[PAGE].emirate === "Dubai" ? "dubai" : "abu-dhabi";
    var ph = h("div", "page-head sky" + (PAGE === "overview" ? " hero" : ""), null, root);
    ph.style.backgroundImage = "url(\"assets/img/skyline-" + em + ".svg\")";
    var l = h("div", "ph-text", null, ph);
    if (kicker) h("div", "ph-kicker", kicker, l);
    h("h1", null, title, l);
    if (sub) h("p", "ph-sub", sub, l);
    return ph;
  }
  function srcNames(test) {
    return uniq(rows(D.sources).filter(test).map(function (s) { return s.name; }));
  }
  function sourceText(kind, emirate) {
    var inEm = function (s) { return !emirate || !s.emirate || s.emirate === emirate; };
    if (kind === "sales" || kind === "rent" || kind === "both") {
      var n = srcNames(function (s) { return inEm(s) && ((kind !== "rent" && s.sales_rows > 0) || (kind !== "sales" && s.rent_rows > 0)); });
      return (n.length ? n.join("; ") + ". " : "") + { sales: "Registered sales (actual transactions, not listings)", rent: "Registered leases", both: "Registered sales and leases" }[kind] + ", validated loads only, duplicates counted once.";
    }
    if (kind === "official") return "Official publications, each figure verified by a person against the cited document (links in the table).";
    if (kind === "developer") return "Developer results releases and investor documents, verified against the cited page. Company-reported, not registered transactions.";
    if (kind === "projects") return "Project facts: developer or registry records (cited per project). Deals, prices and rents: registered transactions.";
    if (kind === "alerts") return "Daily change detection on validated data and monitored source pages.";
    if (kind === "calc") return "Approved government fee table in force on " + fmtDate(D.as_of) + "; all other inputs are your assumptions.";
    if (kind === "system") return "Collection and validation logs of the daily job.";
    return null;
  }
  function lastIdx(pts) { for (var i = pts.length - 1; i >= 0; i--) if (pts[i][1] != null) return i; return -1; }
  function valAt(pts, ms) { var p = pts.find(function (q) { return q[0] === ms; }); return p && p[1] != null ? p[1] : null; }
  function superlative(pts, i) {                // "the highest since Mar 2024": only when it looks back 6+ months
    var v = pts[i][1], hiJ = -1, loJ = -1, n = 0, first = null, after = pts[i][0];
    for (var j = i - 1; j >= 0; j--) {
      if (pts[j][1] == null || monthAdd(pts[j][0], 1) !== after) break;   // stop at a gap: never compare across months with no data
      after = pts[j][0];
      n++; first = pts[j];
      if (hiJ < 0 && pts[j][1] >= v) hiJ = j;
      if (loJ < 0 && pts[j][1] <= v) loJ = j;
    }
    if (n < 6) return "";
    if (hiJ < 0) return "the highest since " + fmtMonth(first[0]) + ", the start of the series shown";
    if (loJ < 0) return "the lowest since " + fmtMonth(first[0]) + ", the start of the series shown";
    if (i - hiJ >= 6) return "the highest since " + fmtMonth(pts[hiJ][0]);
    if (i - loJ >= 6) return "the lowest since " + fmtMonth(pts[loJ][0]);
    return "";
  }
  // Action title for a monthly series: built only from the plotted figures, so it can never say more than the chart shows.
  function trendTitle(pts, lead, fallback) {
    var i = lastIdx(pts);
    if (i < 0) return fallback;
    var p = pts[i], ago = monthAdd(p[0], -12), yr = valAt(pts, ago), prev = i > 0 && pts[i - 1][1] != null && monthAdd(pts[i - 1][0], 1) === p[0] ? pts[i - 1] : null;
    var s = lead(p[1], fmtMonth(p[0]));
    if (yr) s += ", " + signed(change(p[1], yr)) + " on " + fmtMonth(ago);
    else if (prev) s += ", " + signed(change(p[1], prev[1])) + " on " + fmtMonth(prev[0]);
    var sp = superlative(pts, i);
    return s + (sp ? ", " + sp : "");
  }
  function shareTitle(list, fd, where) {     // list sorted by share, descending: [{developer_id, share}]
    if (!list.length) return null;
    var k = fd ? list.findIndex(function (r) { return r.developer_id === fd.developer_id; }) : -1;
    if (k === 0) return fd.name + " leads " + where + " with " + pct(list[0].share, 1) + " of registered sales value" + (list[1] ? ", " + (list[0].share / list[1].share).toFixed(1) + "x the next developer" : "");
    if (k > 0) return fd.name + " ranks #" + (k + 1) + " in " + where + " with " + pct(list[k].share, 1) + " of registered sales value; " + devName(list[0].developer_id) + " leads with " + pct(list[0].share, 1);
    return devName(list[0].developer_id) + " leads " + where + " with " + pct(list[0].share, 1) + " of registered sales value";
  }

  // Regulator-published figures (ADREC market reports) for an emirate with no deal-level data yet: average prices by
  // district and off-plan primary sales by developer, exactly as published, with the page cited. Never mixed with
  // registered-deal medians, and a figure checked by Claude rather than a person says so.
  function checkedBy(r) { return /^Claude/.test(r.verified_by || "") ? "checked by Claude against the report page, not yet initialled by you" : (r.verified_by ? "verified by " + r.verified_by : "not yet verified by a person"); }
  function publishedExhibit(root, emirate, fd) {
    var os = rows(D.official_stats).filter(function (r) { return r.emirate === emirate; });
    var px = os.filter(function (r) { return (r.metric_code === "avg_sale_price_sqm" || r.metric_code === "max_sale_price_sqm") && r.location && r.location !== emirate; });
    var dv = os.filter(function (r) { return r.metric_code === "offplan_primary_sales_aed" && r.segment && r.segment.developer; });
    if (!px.length && !dv.length) return;
    var g = h("div", "grid g-exhibit", null, root);
    if (dv.length) {
      var lastEnd = dv.map(function (r) { return r.period_end; }).sort().pop(), cur = dv.filter(function (r) { return r.period_end === lastEnd; }).sort(function (a, b) { return b.value - a.value; });
      var r0 = cur[0], per = periodLabel(r0.period_grain, r0.period_start, r0.period_end);
      var isFocus = function (r) { return fd && /aldar/i.test(fd.name) && /^aldar$/i.test(r.segment.developer); };
      var fi = cur.findIndex(isFocus);
      var title = fi > 0 ? cur[fi].segment.developer + " ranks #" + (fi + 1) + " in off-plan primary sales in " + per + " with " + aed(cur[fi].value) + "; " + r0.segment.developer + " leads with " + aed(r0.value)
        : fi === 0 ? r0.segment.developer + " leads off-plan primary sales in " + per + " with " + aed(r0.value) : r0.segment.developer + " leads off-plan primary sales in " + per;
      var c = card(g, title, "Off-plan primary residential unit sales registered by ADREC, top 10 developers as published (" + per + "). Developer names as ADREC shows them; " + checkedBy(r0) + ".", null, "ADREC, " + (r0.document_title || "market report") + (r0.page_ref ? ", " + r0.page_ref : ""));
      Charts.hbars(h("div", null, null, c), { items: cur.map(function (r) { var me = isFocus(r); return { label: r.segment.developer, value: r.value, color: me ? "var(--accent)" : "var(--muted-bar)", strong: me }; }), fmt: function (v) { return aed(v); } });
      var prevEnd = dv.map(function (r) { return r.period_end; }).filter(function (e) { return e < lastEnd; }).sort().pop();
      if (prevEnd) {
        var prev = dv.filter(function (r) { return r.period_end === prevEnd; }).sort(function (a, b) { return b.value - a.value; });
        h("p", "note", "Previous report (" + periodLabel(prev[0].period_grain, prev[0].period_start, prev[0].period_end) + "): " + prev.slice(0, 5).map(function (r) { return r.segment.developer + " " + aed(r.value); }).join(", ") + ".", c);
      }
      sheet("ADREC developer sales", ["Period", "Developer (as published)", "Off-plan primary sales AED", "Source", "Page"], dv.map(function (r) { return [periodLabel(r.period_grain, r.period_start, r.period_end), r.segment.developer, r.value, r.document_url, r.page_ref]; }));
    }
    if (px.length) {
      var ends = uniq(px.map(function (r) { return r.period_end; })).sort().reverse(), e0 = ends[0], e1 = ends[1];
      var pick = function (d, type, m, e) { var r = px.find(function (x) { return x.location === d && x.property_type === type && x.metric_code === m && x.period_end === e; }); return r ? r.value : null; };
      var smp = px.find(function (r) { return r.period_end === e0; }), p0 = periodLabel(smp.period_grain, smp.period_start, smp.period_end);
      var p1 = e1 ? (function () { var r = px.find(function (x) { return x.period_end === e1; }); return periodLabel(r.period_grain, r.period_start, r.period_end); })() : null;
      var list = uniq(px.filter(function (r) { return r.period_end === e0; }).map(function (r) { return r.location; })).map(function (d) {
        return { district: d, apt: pick(d, "apartment", "avg_sale_price_sqm", e0), aptMax: pick(d, "apartment", "max_sale_price_sqm", e0), aptPrev: e1 ? pick(d, "apartment", "avg_sale_price_sqm", e1) : null,
                 villa: pick(d, "villa", "avg_sale_price_sqm", e0), villaMax: pick(d, "villa", "max_sale_price_sqm", e0), villaPrev: e1 ? pick(d, "villa", "avg_sale_price_sqm", e1) : null };
      }).sort(function (a, b) { return (b.apt || 0) - (a.apt || 0) || (b.villa || 0) - (a.villa || 0); });
      var topA = list.filter(function (x) { return x.apt != null; })[0];
      var sq = function (v) { return v == null ? "not published" : "AED " + num(v) + "/sqm"; };
      var c2 = card(g, topA ? topA.district + " has the highest average apartment price, " + sq(topA.apt) + " in " + p0 : "Average sale prices by district, " + p0,
        "AED per sqm. Average sale price by district as published by ADREC (rounded to AED '000; all sales, off-plan and ready). Averages, not medians of registered deals" + (p1 ? "; " + p1 + " shown for comparison" : "") + ". " + checkedBy(smp) + ".",
        null, "ADREC, " + (smp.document_title || "market report") + (smp.page_ref ? ", " + smp.page_ref : ""));
      table(c2, [
        { key: "district", label: "District" },
        { key: "apt", label: "Apartments " + p0, num: true, fmt: num, nullText: "not published" },
        { key: "aptPrev", label: "Apartments " + (p1 || "prev."), num: true, fmt: num, nullText: "not published" },
        { key: "villa", label: "Villas/TH " + p0, num: true, fmt: num, nullText: "not published" },
        { key: "villaPrev", label: "Villas/TH " + (p1 || "prev."), num: true, fmt: num, nullText: "not published" }
      ], list, { exportName: "ADREC district prices", emptyText: "No published district prices." });
    }
  }

  // Official totals for the summary cards while an emirate has no deal-level data (Abu Dhabi until the ADREC API):
  // the regulator's own published figures, labelled as such. They step aside on their own once registered deals load.
  function noSeg(r) { return !r.segment || !Object.keys(r.segment).length; }
  function latestOfficial(emirate, metric) {
    return rows(D.official_stats).filter(function (r) { return r.emirate === emirate && r.metric_code === metric && (!r.location || r.location === emirate) && !r.property_type && !r.market_stage && noSeg(r); })
      .sort(function (a, b) { return a.period_end < b.period_end ? 1 : -1; })[0];
  }
  // Market trends for an emirate with no registered deals yet: the regulator's own half-year series, labelled as such.
  function officialSeries(root, emirate) {
    var os = rows(D.official_stats).filter(function (r) { return r.emirate === emirate && r.period_grain === "half" && (!r.location || r.location === emirate) && !r.property_type && !r.market_stage; });
    var defs = [["residential_sales_value_aed", "Residential sales value", function (v) { return aedShort(v); }],
                ["residential_sales_count", "Residential sales (number)", function (v) { return num(v); }],
                ["lease_value_aed", "Residential lease value", function (v) { return aedShort(v); }]];
    var have = defs.filter(function (d) { return os.some(function (r) { return r.metric_code === d[0]; }); });
    if (!have.length) return;
    h("div", "strip-cap", "Published by " + (os[0].publisher || "the regulator") + " · half-years · temporary until registered deals load · not computed from individual deals", root);
    var g = h("div", "grid g2", null, root);
    have.forEach(function (d) {
      var list = os.filter(function (r) { return r.metric_code === d[0]; }).sort(function (a, b) { return a.period_end < b.period_end ? -1 : 1; });
      var last = list[list.length - 1], prev = list.find(function (r) { return r.period_end === (+last.period_end.slice(0, 4) - 1) + last.period_end.slice(4); });
      var c = card(g, d[1] + " reached " + d[2](last.value) + " in " + periodLabel(last.period_grain, last.period_start, last.period_end) + (prev && prev.value ? " (" + signed(change(last.value, prev.value), 0) + " on a year earlier)" : ""),
        d[1] + ", " + emirate + ", by half-year, as published. " + (last.definition_note || ""), null, (last.publisher || "") + ", " + (last.document_title || "") + (last.page_ref ? ", " + last.page_ref : ""));
      Charts.bars(h("div", null, null, c), { points: list.map(function (r) { return [t(r.period_start), r.value]; }), color: "var(--s1)", yFmt: d[2], name: d[1], height: 230, highlightLast: true,
        xFmt: function (ms) { var x = new Date(ms); return (x.getUTCMonth() < 6 ? "H1 " : "H2 ") + String(x.getUTCFullYear()).slice(2); } });
      sheet(d[1] + " (official)", ["Period", "Value", "Source"], list.map(function (r) { return [periodLabel(r.period_grain, r.period_start, r.period_end), r.value, r.document_url]; }));
    });
  }
  // The regulator's public dashboard series (ADREC Market Data): indices, average prices and rents, monthly sales, leases.
  // Read from the charts as published; shown only where registered deals are not loaded yet.
  function officialDashboardSeries(root, emirate) {
    var os = rows(D.official_stats).filter(function (r) { return r.emirate === emirate && r.source_code === "adrec_dashboard_page"; });
    if (!os.length) return;
    var pick = function (m, test) { return os.filter(function (r) { return r.metric_code === m && test(r); }).sort(function (a, b) { return a.period_end < b.period_end ? -1 : 1; }).map(function (r) { return [t(r.period_start), +r.value]; }); };
    var seg = function (k, v) { return function (r) { var g = r.segment || {}; return g[k] === v && Object.keys(g).length === 1 && !r.property_type; }; };
    var plain = function (pt) { return function (r) { return (r.property_type || null) === pt && noSeg(r); }; };
    var quarterX = function (ms) { var x = new Date(ms); return "Q" + (Math.floor(x.getUTCMonth() / 3) + 1) + " " + String(x.getUTCFullYear()).slice(2); };
    h("div", "strip-cap", "Published by ADREC on its public Market Data dashboard · emirate-wide · temporary until registered deals load · not computed from individual deals", root);
    var g = h("div", "grid g2", null, root);
    var src = "ADREC Dashboards (Market Data), adrec.gov.ae, read 18 Dec 2026";
    var add = function (title, sub, series, yFmt, opts) {
      var c = card(g, title, sub, null, src);
      var o = { series: series, yFmt: yFmt, height: 230 }; for (var k in (opts || {})) o[k] = opts[k];
      Charts.line(h("div", null, null, c), o);
      sheet(title.split(":")[0] + " (ADREC)", ["Series", "Period start", "Value"], [].concat.apply([], series.map(function (s) { return s.points.map(function (p) { return [s.name, new Date(p[0]).toISOString().slice(0, 10), p[1]]; }); })));
    };
    var ix = [["All homes", plain(null), "var(--s1)"], ["Apartments", plain("apartment"), "var(--s2)"], ["Villas and townhouses", plain("villa"), "var(--s3)"]]
      .map(function (d) { return { name: d[0], color: d[2], points: pick("sale_price_index", d[1]) }; });
    var lastIx = ix[0].points[ix[0].points.length - 1];
    if (lastIx) add("Home prices are up " + Math.round(lastIx[1] - 100) + "% since January 2020", "Residential sale price index, monthly, January 2020 = 100.", ix, function (v) { return num(v, 0); });
    var rx = [{ name: "All rents", color: "var(--s1)", points: pick("rent_price_index", plain(null)) }, { name: "New rents", color: "var(--s2)", points: pick("rent_price_index", seg("rent_type", "new")) }];
    if (rx[0].points.length) add("Residential rents: index " + num(rx[0].points[rx[0].points.length - 1][1], 1), "Residential rent price index, monthly, January 2020 = 100. New rents = new leases only.", rx, function (v) { return num(v, 0); });
    var ap = pick("avg_sale_price_aed", plain(null)), ar = pick("avg_annual_rent_aed", plain(null));
    if (ap.length) add("Average home sale price per unit", "All residential types, quarterly, AED.", [{ name: "Average sale price", color: "var(--s1)", points: ap }], aedShort, { xFmt: quarterX, area: true });
    if (ar.length) add("Average annual rent per unit", "All residential types, quarterly, AED a year.", [{ name: "Average annual rent", color: "var(--s2)", points: ar }], aedShort, { xFmt: quarterX, area: true });
    var mv = [["Villas", "villa", "var(--s1)"], ["Apartments", "apartment", "var(--s2)"]].map(function (d) { return { name: d[0], color: d[2], points: pick("residential_sales_value_aed", function (r) { return r.period_grain === "month" && r.property_type === d[1]; }) }; });
    if (mv[0].points.length) add("Residential sales value by month", "Villas (incl. townhouses) and apartments, " + new Date(mv[0].points[0][0]).getUTCFullYear() + ", AED. Current month left out until complete.", mv, aedShort);
    var yr = function (m) { return function (r) { return r.metric_code === m && (r.period_grain === "year") && !r.property_type && noSeg(r); }; };
    var ty = [["Sales", "sales_value_aed", "var(--s1)"], ["Mortgages", "mortgage_value_aed", "var(--s2)"], ["Other", "other_transactions_value_aed", "var(--s3)"]]
      .map(function (d) { return { name: d[0], color: d[2], points: pick(d[1], yr(d[1])) }; });
    if (ty[0].points.length) add("Transactions by type, full years", "All asset classes, AED, by calendar year.", ty, aedShort, { xFmt: function (ms) { return String(new Date(ms).getUTCFullYear()); }, zero: true });
    var q = function (f) { return function (r) { return r.period_grain === "quarter" && f(r); }; };
    var mn = [["Villas", "villa", "var(--s1)"], ["Apartments", "apartment", "var(--s2)"]].map(function (d) { return { name: d[0], color: d[2], points: pick("residential_sales_count", function (r) { return r.period_grain === "month" && r.property_type === d[1]; }) }; });
    if (mn[0].points.length) add("Registered home sales by month (number)", "Villas (incl. townhouses) and apartments, last 12 months shown by ADREC. Current month left out until complete.", mn, function (v) { return num(v); });
    var lc = [["Apartments", "apartment", "var(--s1)"], ["Villas", "villa", "var(--s2)"], ["Townhouses", "townhouse", "var(--s3)"]].map(function (d) { return { name: d[0], color: d[2], points: pick("active_leases_count", q(plain(d[1]))) }; });
    if (lc[0].points.length) add("Homes under lease", "Residential units with a registered lease in the quarter.", lc, function (v) { return num(v); }, { xFmt: quarterX, zero: true });
  }

  // Official headline figures for an emirate (regulator publications), used only where registered deals are not loaded yet.
  function officialKpis(emirate, fd) {
    var os = rows(D.official_stats).filter(function (r) { return r.emirate === emirate; });
    var emi = function (r) { return (!r.location || r.location === emirate) && !r.property_type && !r.market_stage && noSeg(r); };
    var last = function (m, test) { return os.filter(function (r) { return r.metric_code === m && (!test || test(r)); }).sort(function (a, b) { return a.period_end < b.period_end ? 1 : -1; })[0]; };
    var per = function (r) { return periodLabel(r.period_grain, r.period_start, r.period_end); };
    var yearAgo = function (r) { var e = (+r.period_end.slice(0, 4) - 1) + r.period_end.slice(4); return os.find(function (x) { return x.metric_code === r.metric_code && x.period_end === e && x.period_grain === r.period_grain && emi(x) === emi(r) && x.property_type === r.property_type; }); };
    var same = function (a) { return function (r) { return emi(r) && r.period_end === a.period_end && r.period_grain === a.period_grain; }; };
    var sc = last("residential_sales_count", emi);
    var ar = last("avg_annual_rent_aed", emi);
    var o = { sc: sc, sv: (sc && last("residential_sales_value_aed", same(sc))) || last("residential_sales_value_aed", emi), lv: last("lease_value_aed", emi),
              ix: last("sale_price_index", function (r) { return r.property_type === "apartment" && noSeg(r); }), ar: ar,
              ap: ar && last("avg_sale_price_aed", same(ar)), per: per, yearAgo: yearAgo };
    o.base = function (r) { return r.period_grain === "month" ? "Jan 2020 = 100" : "Q1 2020 = 100"; };
    o.src = function (r) { return (r.publisher || ({ adrec_reports: "ADREC", adrec_dashboard_page: "ADREC" })[r.source_code] || "Official") + ", " + per(r) + (r.source_code === "adrec_dashboard_page" ? " (ADREC dashboard)" : ""); };
    o.hist = function (r) { if (!r) return null; var a = os.filter(function (x) { return x.metric_code === r.metric_code && emi(x) && (x.period_grain === r.period_grain || (r.period_grain === "ytd" && x.period_grain === "year")) && (r.period_grain !== "ytd" || x.period_grain === "year" || x === r); }).sort(function (x, y) { return x.period_end < y.period_end ? -1 : 1; }).map(function (x) { return [t(x.period_start), x.value]; }); a.title = "Published periods, as released by the regulator"; return a; };
    var dv = os.filter(function (r) { return r.metric_code === "offplan_primary_sales_aed" && r.segment && r.segment.developer; });
    var lastEnd = dv.map(function (r) { return r.period_end; }).sort().pop(), cur = dv.filter(function (r) { return r.period_end === lastEnd; }).sort(function (x, y) { return y.value - x.value; });
    var me = fd ? cur.findIndex(function (r) { return /^aldar$/i.test(r.segment.developer) && /aldar/i.test(fd.name); }) : -1;
    if (me >= 0) o.dev = { r: cur[me], rank: me + 1, of: cur.length };
    return o;
  }

  PAGES.overview = function (root) {
    var f = S.overview;
    var s = seg(f.emirate, "all", "all");
    var sm = salesSeries({ emirate: f.emirate, district: "all", type: "all", stage: "all" }).filter(function (r) { return t(r.month) < completeMonthCutoff(); });
    var fd = focusDev(), ds = fd && rows(D.developer_summary).find(function (r) { return r.emirate === f.emirate && r.developer_id === fd.developer_id; });

    // 1. the governing thought and the key messages
    var headline;
    if (s && s.deals_12m && enoughDeals(f.emirate)) {
      headline = num(s.deals_12m) + " registered sales worth " + aed(s.value_12m) + " " + periodWords(f.emirate, "sales") +
        (s.median_psf_12m != null ? ", at a median " + psf(s.median_psf_12m) : "") +
        (s.psf_yoy_pct != null ? " (" + signed(s.psf_yoy_pct) + " on a year earlier)." : ".");
    } else {
      var lt = rows(D.official_stats).filter(function (r) { return r.emirate === f.emirate && r.metric_code === "total_transactions_value_aed" && (!r.location || r.location === f.emirate); })
        .sort(function (a, b) { return a.period_end < b.period_end ? 1 : -1; })[0];
      headline = lt ? (lt.publisher || "The regulator") + " recorded " + aed(lt.value) + " of real estate transactions in " + f.emirate + " in " + periodLabel(lt.period_grain, lt.period_start, lt.period_end) +
        ". Figures below are the regulator's published ones."
        : "No validated registered sales for " + f.emirate + " yet.";
    }
    var ph = pageHead(root, "Executive summary · " + f.emirate + " · " + fmtDate(D.as_of), headline);
    ph.querySelector("h1").className = "exec-head";
    filters(ph, [{ key: "emirate", label: "Emirate", options: opt(emirates()) }], f, render);

    var msgs = [];
    function point(head, txt) { msgs.push([head, txt]); }
    var last = sm[sm.length - 1], prevM = sm[sm.length - 2];
    if (last && last.deals != null) {
      var adj = prevM && monthAdd(t(prevM.month), 1) === t(last.month);
      point("Latest month", fmtMonth(last.month) + ": " + num(last.deals) + " deals" + (last.value_aed != null ? " worth " + aed(last.value_aed) : "") +
        (adj && prevM.deals ? ", " + signed(change(last.deals, prevM.deals)) + " on " + fmtMonth(prevM.month) : "") +
        (last.median_psf != null ? "; median " + psf(last.median_psf) : "") + "." +
        (t(last.month) < monthAdd(completeMonthCutoff(), -1) ? " Newer months are not yet in the validated data." : ""));
    }
    var cp = cyclePoints(f.emirate), cnt = {};
    cp.forEach(function (p) { var k = phase(p); cnt[k] = (cnt[k] || 0) + 1; });
    if (cp.length) point("Market cycle", "Across " + cp.length + " districts with enough deals: " + ["Rising", "Peaking", "Easing", "Bottoming"].filter(function (k) { return cnt[k]; }).map(function (k) { return cnt[k] + " " + k.toLowerCase(); }).join(", ") + ".");
    if (ds && ds.share_of_value_pct != null) {
      point((fd ? fd.name : "Focus developer"), pct(ds.share_of_value_pct, 1) + " of registered sales value" +
        (ds.share_of_value_prev_pct != null ? " (" + signed(ds.share_of_value_pct - ds.share_of_value_prev_pct, 1, " pp") + " on the previous 12 months)" : "") + ".");
    } else if (fd) {
      point(fd.name, "No registered deals linked to its projects in " + f.emirate + " yet" + (f.emirate === "Abu Dhabi" ? " (needs ADREC deal data)." : "."));
    }
    var weekAgo = Date.parse(D.generated_at) - 7 * 864e5;
    var recent = rows(D.alerts).filter(function (a) { return (!a.emirate || a.emirate === f.emirate) && catOf(a.event_type) !== "quality" && !/^config_version/.test(a.event_type) && Date.parse(a.detected_at) >= weekAgo; });
    if (recent.length) {
      var strong = recent.filter(function (a) { return a.severity === "alert"; }).length;
      point("Signals", recent.length + " change" + (recent.length > 1 ? "s" : "") + " detected in the last 7 days" + (strong ? ", " + strong + " strong" : "") + ". See Alerts.");
    }
    if (!msgs.length) point("Data", "Nothing else to report from validated data.");
    var ul = h("ol", "messages", null, root);
    ul.setAttribute("aria-label", "Key messages");
    msgs.forEach(function (m, i) { var li = h("li", null, null, ul); h("span", "no", String(i + 1), li); var d = h("div", null, null, li); h("span", "mh", m[0], d); h("span", "mt", m[1], d); });
    ul.style.marginBottom = "26px";
    sinceVisit(root, f.emirate);
    storyMap(root);

    // 2. KPI strip
    // 2. the same key figures for every emirate, in the same order. Each one comes from registered deals when they are loaded,
    //    otherwise from the regulator's published total for the same measure (marked "official"), otherwise n/a with the reason.
    var O = officialKpis(f.emirate, fd), deals = !!(s && s.deals_12m) && enoughDeals(f.emirate);
    var offVs = function (r, note) { return function (d) { var p = O.yearAgo(r); if (p && p.value) delta(d, change(r.value, p.value), "%", "vs " + O.per(p)); d.appendChild(document.createTextNode((p && p.value ? " · " : "") + "official, " + O.src(r) + (note ? " · " + note : ""))); }; };
    var eq = h("div", "equation", null, root); eq.setAttribute("aria-label", "Sales broken down");
    var term = function (v, k, cls) { var e = h("div", "eq-term" + (cls ? " " + cls : "") + (v === "n/a" ? " na" : ""), null, eq); h("div", "eq-v", v, e); h("div", "eq-k", k, e); };
    var op = function (x) { h("div", "eq-op", x, eq).setAttribute("aria-hidden", "true"); };
    var nSales = deals ? s.deals_12m : O.sc && O.sc.value, vSales = deals ? s.value_12m : O.sv && O.sv.value;
    var samePeriod = deals || (O.sc && O.sv && O.sc.period_end === O.sv.period_end && O.sc.period_grain === O.sv.period_grain);
    var share = deals ? s.offplan_share_pct : null;
    term(share != null ? pct(100 - share, 1) : "n/a", "Ready homes"); op("+"); term(share != null ? pct(share, 1) : "n/a", "Off-plan"); op("=");
    term(nSales ? (deals ? "" : "~") + num(nSales) : "n/a", deals ? "Registered sales" : "Sales (official)", "total");
    h("div", "eq-gap", null, eq);
    term(vSales ? aed(vSales) : "n/a", deals ? "Sales value" : "Sales value (official)"); op("÷"); term(nSales ? (deals ? "" : "~") + num(nSales) : "n/a", "Sales"); op("=");
    term(vSales && nSales && samePeriod ? (deals ? "" : "~") + aed(vSales / nSales) : "n/a", "Average sale", "total");
    var eqNote = deals ? "Registered transactions " + (periodWords(f.emirate, "sales") || "") + "." :
      (nSales || vSales ? "Official totals, " + O.src(O.sc || O.sv) + " (~ = the regulator's rounded figure). The ready and off-plan split is not in the official totals; it needs deal-level data." : "Waiting for data: " + waitText(f.emirate, "sales") + ".");
    h("div", "eq-note", eqNote, root);

    var capEl = h("div", "strip-cap", "Key figures · the same six measures for every emirate · " + (deals ? (covText(f.emirate, "sales") || "last 12 months") + " · registered transactions, validated loads only" : "official totals where deal-level data is not loaded yet (marked official), never estimated"), root);
    var tiles = h("div", "tiles kpis", null, root);
    var sm24 = sm.filter(function (r) { return t(r.month) >= monthAdd(completeMonthCutoff(), -24); });
    var rm24 = rentSeries({ emirate: f.emirate, district: "all", type: "all" }).filter(function (r) { var m = t(r.month); return m < completeMonthCutoff() && m >= monthAdd(completeMonthCutoff(), -24); });
    var sp = function (k, list) { return (list || sm24).map(function (r) { return [t(r.month), r[k]]; }); };
    // 1 sales
    if (deals) tile(tiles, "Registered sales", num(s.deals_12m), null, null, null, sp("deals"), ["deals", 1]);
    else if (O.sc) tile(tiles, "Registered sales", "~" + num(O.sc.value), offVs(O.sc), null, null, O.hist(O.sc), ["deals", 1]);
    else tile(tiles, "Registered sales", "n/a", waitText(f.emirate, "sales"), null, null, null, ["deals", 1]);
    // 2 value
    if (deals) tile(tiles, "Sales value", aed(s.value_12m), null, null, null, sp("value_aed"), ["value", 2]);
    else if (O.sv) tile(tiles, "Sales value", aed(O.sv.value), offVs(O.sv), null, null, O.hist(O.sv), ["value", 2]);
    else tile(tiles, "Sales value", "n/a", waitText(f.emirate, "sales"), null, null, null, ["value", 2]);
    // 3 median price
    var ixNote = O.ix ? function (d) { d.textContent = "Needs deal-level data. Official apartment price index: " + num(O.ix.value, 0) + " (" + O.src(O.ix) + ", " + O.base(O.ix) + ")"; var p = O.yearAgo(O.ix); if (p && p.value) { d.appendChild(document.createTextNode(" ")); delta(d, change(O.ix.value, p.value), "%", "on a year earlier"); } } : null;
    if (deals && s.median_psf_12m != null) tile(tiles, "Median price", psf(s.median_psf_12m), function (d) { if (s.psf_yoy_pct != null) delta(d, s.psf_yoy_pct, "%", "vs a year earlier"); else d.textContent = "Change: " + waitText(f.emirate, "yoy"); }, null, null, sp("median_psf"), ["price", 3]);
    else if (O.ap) tile(tiles, "Average sale price (official)", aed(O.ap.value), offVs(O.ap, "average per home, not a median per sqft" + (O.ix ? "; apartment price index " + num(O.ix.value, 0) + " (" + O.base(O.ix) + ")" : "")), null, null, O.hist(O.ap), ["price", 3]);
    else tile(tiles, "Median price", "n/a", ixNote || ("Needs deal-level data: " + waitText(f.emirate, "sales")), null, null, null, ["price", 3]);
    // 4 median rent
    if (deals && s.median_rent_12m != null) tile(tiles, "Median annual rent", aed(s.median_rent_12m), num(s.n_rent_12m) + " registered leases", null, null, sp("median_annual_rent_aed", rm24), ["rent", 4]);
    else if (O.ar) tile(tiles, "Average annual rent (official)", aed(O.ar.value), offVs(O.ar, "average per unit, not a median of registered leases"), null, null, O.hist(O.ar), ["rent", 4]);
    else tile(tiles, "Median annual rent", "n/a", (O.lv ? "Official total lease value " + aed(O.lv.value) + " (" + O.src(O.lv) + "), not a median per lease. " : "") + "Median rent: " + waitText(f.emirate, "rent"), null, null, null, ["rent", 4]);
    // 5 yield
    if (deals && s.gross_yield_pct != null) tile(tiles, "Gross rental yield", pct(s.gross_yield_pct, 2), "median rent ÷ median ready price", null, null, null, ["yield", 5]);
    else if (O.ar && O.ap && O.ap.value) tile(tiles, "Gross rental yield (indicative)", "~" + pct(100 * O.ar.value / O.ap.value, 1),
      "Official average annual rent ÷ official average sale price per unit, " + O.src(O.ar) + ". Indicative: averages, not medians of registered deals.", null, null, null, ["yield", 5]);
    else tile(tiles, "Gross rental yield", "n/a", "Needs median rent and median ready price from registered deals: " + waitText(f.emirate, "yield"), null, null, null, ["yield", 5]);
    // 6 focus developer
    var fdName = fd ? fd.name : "Focus developer";
    if (ds && ds.share_of_value_pct != null) tile(tiles, fdName + " share", pct(ds.share_of_value_pct, 1),
      function (d) { if (ds.share_of_value_prev_pct != null) delta(d, ds.share_of_value_pct - ds.share_of_value_prev_pct, " pp", "vs a year earlier"); else d.textContent = "of registered sales value"; }, null, "focus", null, ["share", 6]);
    else tile(tiles, fdName + " share", "n/a", (O.dev ? "Official: " + aed(O.dev.r.value) + " of off-plan sales, #" + O.dev.rank + " of the top " + O.dev.of + " developers (" + O.src(O.dev.r) + "). " : "") + "Share of all sales: " + waitText(f.emirate, "share"), null, "focus", null, ["share", 6]);

    if (!deals) publishedExhibit(root, f.emirate, fd);

    // 3. trends
    var g = h("div", "grid g2", null, root);
    var pp = sm.map(function (r) { return [t(r.month), r.median_psf]; }), dp = sm.map(function (r) { return [t(r.month), r.deals]; });
    var c1 = card(g, trendTitle(pp, function (v, m) { return "Median price of " + psf(v) + " in " + m; }, "Median price per sqft, " + f.emirate),
      "Median price per sqft, AED, monthly. Registered sales, all property types; months with fewer than 5 deals left empty.", null, sourceText("sales", f.emirate));
    Charts.line(h("div", null, null, c1), { series: [{ name: "Median AED/sqft", color: "var(--s1)", points: pp }], yFmt: function (v) { return num(v); }, valueName: "AED/sqft", height: 250, area: true });
    var c2 = card(g, trendTitle(dp, function (v, m) { return num(v) + " registered sales in " + m; }, "Registered sales per month, " + f.emirate),
      "Number of registered sales per month. Actual transactions, not listings; latest month highlighted.", null, sourceText("sales", f.emirate));
    Charts.bars(h("div", null, null, c2), { points: dp, color: "var(--s1)", yFmt: function (v) { return num(v); }, name: "deals", height: 250, highlightLast: true });
    sheet("Monthly sales " + f.emirate, ["Month", "Deals", "Value AED", "Median AED/sqft", "Median price AED"], sm.map(function (r) { return [r.month, r.deals, r.value_aed, r.median_psf, r.median_price_aed]; }));

    // 4. market cycle and the focus developer against peers
    var g0 = h("div", "grid g-wide", null, root);
    var top = ["Rising", "Peaking", "Easing", "Bottoming"].sort(function (a, b) { return (cnt[b] || 0) - (cnt[a] || 0); })[0];
    var cycTitle = cp.length && cnt[top] ? (cnt[top] === cp.length ? "All " + cp.length + " districts are " + top.toLowerCase() : cnt[top] + " of " + cp.length + " districts are " + top.toLowerCase()) +
      { Rising: ": higher prices on more deals", Peaking: ": prices still up but deals falling", Easing: ": fewer deals at lower prices", Bottoming: ": deals recovering while prices are still down" }[top]
      : "Market cycle: where each district stands";
    var cc = card(g0, cycTitle, "Change in median AED/sqft (vertical) against change in registered deals (horizontal), last 12 months vs the 12 before. Dot size = deals. Districts with fewer than 20 deals in either year are left out.", null, sourceText("sales", f.emirate));
    Charts.cycle(h("div", null, null, cc), { points: cp, xName: "Change in deals", yName: "Change in AED/sqft",
      emptyText: "Needs two full years of registered deals by district. It fills in as history is loaded." });
    sheet("Market cycle " + f.emirate, ["District", "Phase", "Deals last 12m", "Deals change %", "AED/sqft change %"], cp.map(function (p) { return [p.label, phase(p), p.n, +p.x.toFixed(2), +p.y.toFixed(2)]; }));

    var peerIds = devs().filter(function (d) { return d.is_focus || (d.peer_groups || []).indexOf("AD_CORE") >= 0; }).map(function (d) { return d.developer_id; });
    var peers = rows(D.developer_summary).filter(function (r) { return r.emirate === f.emirate && peerIds.indexOf(r.developer_id) >= 0 && r.share_of_value_pct != null; })
      .sort(function (a, b) { return b.share_of_value_pct - a.share_of_value_pct; });
    var sc = card(g0, shareTitle(peers.map(function (r) { return { developer_id: r.developer_id, share: r.share_of_value_pct }; }), fd, f.emirate) || (fd ? fd.name : "Focus developer") + " vs peers",
      "Share of registered sales value, " + periodWords(f.emirate, "sales").replace(/^in /, "") + ". Peers = the Abu Dhabi core set (other sets on Aldar vs competitors).", null, sourceText("sales", f.emirate));
    if (!peers.length) {
      h("div", "chart-empty", f.emirate === "Abu Dhabi" ? "Appears once Abu Dhabi deal-level data (ADREC) is loaded and linked to developers." : "No registered deals linked to these developers in " + f.emirate + " yet.", sc);
    } else {
      var rank = peers.findIndex(function (r) { return fd && r.developer_id === fd.developer_id; });
      if (rank >= 0) { var rk = h("div", "rank", "#" + (rank + 1), sc); h("small", null, "of " + peers.length + " by value", rk); }
      Charts.hbars(h("div", null, null, sc), { items: peers.slice(0, 8).map(function (r) { var me = fd && r.developer_id === fd.developer_id; return { label: devName(r.developer_id), value: r.share_of_value_pct, color: me ? "var(--accent)" : "var(--muted-bar)", strong: me }; }), fmt: function (v) { return pct(v, 1); } });
      var me = fd && peers.find(function (r) { return r.developer_id === fd.developer_id; });
      if (me) {
        var kv = h("dl", "kv score", null, sc);
        [["Price vs " + f.emirate + " median", me.median_psf_12m != null && s && s.median_psf_12m ? signed(change(me.median_psf_12m, s.median_psf_12m)) : "n/a"],
         ["Deals vs previous 12 months", signed(change(me.deals_12m, me.deals_prev_12m))],
         ["Off-plan share", pct(me.offplan_share_pct, 0)]].forEach(function (x) { h("dt", null, x[0], kv); h("dd", null, x[1], kv); });
      }
    }

    // 5. the reader's own watchlist
    watchlistExhibit(root, f.emirate);

    // 6. signals
    var g2 = h("div", "grid g2", null, root);
    var al = rows(D.alerts).filter(function (a) { return !a.emirate || a.emirate === f.emirate; }).filter(function (a) { return catOf(a.event_type) !== "quality" && !/^config_version/.test(a.event_type); })
      .sort(function (a, b) { return (b.severity === "alert") - (a.severity === "alert") || (a.detected_at < b.detected_at ? 1 : -1); });
    var nStrong = al.filter(function (a) { return a.severity === "alert"; }).length;
    var ca = card(g2, al.length ? (nStrong ? nStrong + " strong change" + (nStrong > 1 ? "s" : "") + " in the market flagged by the daily job" : al.length + " notable change" + (al.length > 1 ? "s" : "") + " flagged by the daily job") : "No market changes flagged by the daily job",
      "Market, official-figure and project alerts, strong first. Source and data-quality alerts are on the Alerts and Sources tabs.", null, sourceText("alerts"));
    table(ca, alertCols(), al.slice(0, 6), { emptyText: "No market, official-figure or project alerts in the last 120 days." });
    var seenFig = {};
    var os = rows(D.official_stats).filter(function (r) { return r.emirate === f.emirate && !r.property_type && !r.market_stage && noSeg(r); })
      .sort(function (a, b) { return a.period_end < b.period_end ? 1 : -1; })
      .filter(function (r) { if (seenFig[r.metric_code]) return false; seenFig[r.metric_code] = 1; return true; }).slice(0, 8);
    var co = card(g2, "Official headline figures for " + f.emirate, "Latest publication of each figure, checked against the cited document (by a person, or by Claude where the Developers and Sources tabs say so).", null, sourceText("official"));
    table(co, officialCols(), os, { emptyText: "No verified official figures for " + f.emirate + " yet.", exportName: "Official figures" });
  };

  // Alert text from the daily job can carry raw JSON details and bare URLs: show them as a plain sentence and a link.
  function alertText(c, r) {
    var txt = String(r.text || label(r.event_type)), url = null;
    var j = /\{.*\}/.exec(txt), o = null;
    if (j) { try { o = JSON.parse(j[0]); } catch (e) { o = null; } }
    if (o && r.event_type === "source_failed") {
      var cs = String(o.collector_source || "source").split(":");
      var who = (cs[0] === "open" && cs.length > 2 ? cs.slice(2).join(" ") + " dataset (" + cs[1] + ")" : cs[cs.length - 1]).replace(/_/g, " ");
      who = who.charAt(0).toUpperCase() + who.slice(1);
      txt = o.status === "skipped_robots" ? who + " website: skipped, its robots.txt does not allow automated reading"
        : who + ": collection failed" + (o.detail ? " (" + String(o.detail).replace(/^TimeoutError\(.*$/, "timed out").replace(/https?:\/\/\S+/g, "").replace(/\s+for\s*$/, "").trim() + ")" : "");
    } else if (o) {
      txt = txt.slice(0, j.index).replace(/[:\s]+$/, "") + " (" + Object.keys(o).map(function (k) { return label(k) + " " + o[k]; }).join(", ") + ")";
    }
    txt = txt.replace(/\s*·\s*$/, "").replace(/https?:\/\/\S+/, function (u) { url = u; return ""; }).trim();
    c.textContent = txt.charAt(0).toUpperCase() + txt.slice(1);
    if (url) { c.appendChild(document.createTextNode(" ")); link(url, "open", c); }
  }
  function alertCols() {
    return [
      { key: "detected_at", label: "Detected", cls: "nowrap", fmt: function (v) { return fmtTime(v).replace(/,? \d\d:\d\d UAE$/, ""); } },
      { key: "severity", label: "Level", render: function (c, r) { var s = h("span", "status " + r.severity, null, c); h("span", "ic", r.severity === "alert" ? "!" : "i", s); h("span", null, r.severity === "alert" ? "Strong" : "Notable", s); } },
      { key: "text", label: "What changed", render: function (c, r) { alertText(c, r); if (r.is_focus) { c.appendChild(document.createTextNode(" ")); h("span", "pill focus", "focus developer", c); } } },
      { key: "magnitude_pct", label: "Change", num: true, fmt: function (v) { return signed(v); }, nullText: "–" }
    ];
  }
  function officialCols() {
    return [
      { key: "metric_description", label: "Figure", get: function (r) { return r.metric_description || label(r.metric_code); } },
      { key: "period_end", label: "Period", cls: "nowrap", get: function (r) { return periodLabel(r.period_grain, r.period_start, r.period_end); }, sortVal: function (r) { return r.period_end; } },
      { key: "value", label: "Value", num: true, fmt: function (v, r) { return unitFmt(v, r.unit); }, xGet: function (r) { return r.value; } },
      { key: "first_published_value", label: "First published", num: true, fmt: function (v, r) { return r.n_versions > 1 ? unitFmt(v, r.unit) : "same"; }, xGet: function (r) { return r.first_published_value; } },
      { key: "document_url", label: "Source", render: function (c, r) { link(r.document_url, (r.publisher || r.source_code) + (r.page_ref ? ", " + r.page_ref : ""), c); }, xGet: function (r) { return r.document_url; } }
    ];
  }
  function unitFmt(v, unit) {
    if (unit === "AED") return aed(v); if (unit === "AED/sqft") return psf(v); if (unit === "AED/sqm") return "AED " + num(v) + "/sqm";
    if (unit === "pct") return pct(v); return num(v, unit === "index" ? 1 : 0);
  }
  function periodLabel(grain, s, e) {
    var y = e.slice(0, 4);
    if (grain === "year") return "FY " + y;
    if (grain === "quarter") return "Q" + (Math.floor((+e.slice(5, 7) - 1) / 3) + 1) + " " + y;
    if (grain === "half") return (+e.slice(5, 7) <= 6 ? "H1 " : "H2 ") + y;
    if (grain === "ytd") return (+e.slice(5, 7)) + "M " + y;
    if (grain === "month") return fmtMonth(e);
    return fmtDate(s) + " to " + fmtDate(e);
  }

  // ------------------------------------------------------------------ market trends
  var TYPE_ORDER = ["apartment", "villa", "townhouse", "commercial", "land", "hotel_apartment", "other"];   // colour follows the type, never its rank
  function typeColor(tp) { var i = TYPE_ORDER.indexOf(tp); return i < 0 || tp === "other" ? "var(--other)" : "var(--s" + (i + 1) + ")"; }
  function marketMix(root, f, dl) {
    var geo = f.district === "all" ? "emirate" : "district", where = f.district === "all" ? f.emirate : (dl.find(function (d) { return d[0] === f.district; }) || [0, "district"])[1];
    var segs = rows(D.segment_summary).filter(function (r) { return r.geo_level === geo && r.emirate === f.emirate && (geo === "emirate" || String(r.district_id) === String(f.district)); });
    var all = segs.find(function (r) { return r.property_type === "all"; });
    var per = periodWords(f.emirate, "sales");
    section(root, "Market mix: what sold, and where the money went");
    var g = h("div", "grid g3", null, root);
    // what sold, by property type
    var byType = segs.filter(function (r) { return r.property_type !== "all" && r.deals_12m; }).sort(function (a, b) { return b.deals_12m - a.deals_12m; });
    var top = byType[0];
    var c1 = card(g, top && all && all.deals_12m ? label(top.property_type) + "s were " + pct(top.deals_12m / all.deals_12m * 100, 0) + " of registered sales in " + where : "Registered sales by property type, " + where,
      "Number of registered sales " + per + ", by property type. Actual transactions, not listings.", null, sourceText("sales", f.emirate));
    Charts.donut(h("div", null, null, c1), { items: byType.map(function (r) { return { label: label(r.property_type), value: r.deals_12m, color: typeColor(r.property_type) }; }), fmt: num, centerLabel: "sales",
      emptyText: "No validated registered sales for " + where + " yet." });
    // ready against off-plan
    var sel = f.type === "all" ? all : segs.find(function (r) { return r.property_type === f.type; });
    var ok = sel && sel.deals_12m && sel.offplan_share_pct != null;
    var c2 = card(g, ok ? (sel.offplan_share_pct >= 50 ? "Off-plan" : "Ready homes") + " made up " + pct(Math.max(sel.offplan_share_pct, 100 - sel.offplan_share_pct), 0) + " of sales" + (f.type !== "all" ? " of " + f.type + "s" : "") + " in " + where : "Ready against off-plan",
      "Share of registered sales " + per + ": ready (completed) homes against off-plan (sold before completion). " + where + (f.type !== "all" ? ", " + f.type + "s" : "") + ".", null, sourceText("sales", f.emirate));
    Charts.donut(h("div", null, null, c2), { items: ok ? [{ label: "Ready", value: 100 - sel.offplan_share_pct, color: "var(--s1)" }, { label: "Off-plan", value: sel.offplan_share_pct, color: "var(--s2)" }] : [],
      fmt: function (v) { return pct(v, 1); }, sharesOnly: true, centerValue: ok ? num(sel.deals_12m) : "", centerLabel: "sales", emptyText: "No validated registered sales for this selection yet." });
    // registered sales by year (partial years say so)
    var ym = {};
    salesSeries({ emirate: f.emirate, district: f.district, type: f.type, stage: f.stage }).forEach(function (r) { if (r.deals == null) return; var y = String(r.month).slice(0, 4); ym[y] = ym[y] || { n: 0, m: 0 }; ym[y].n += r.deals; ym[y].m += 1; });
    var years = Object.keys(ym).sort().reverse();
    var c3 = card(g, years.length ? num(ym[years[0]].n) + " registered sales " + (years[0] === String(D.as_of).slice(0, 4) ? "so far " : "") + "in " + years[0] + (ym[years[0]].m < 12 ? " (" + ym[years[0]].m + " month" + (ym[years[0]].m > 1 ? "s" : "") + " loaded)" : "") : "Registered sales by year",
      "Registered sales per calendar year, " + where + (f.type !== "all" ? ", " + f.type + "s" : "") + ". Years with fewer than 12 months loaded say so; missing months are not estimated.", null, sourceText("sales", f.emirate));
    Charts.hbars(h("div", null, null, c3), { items: years.map(function (y, k) { return { label: y + (ym[y].m < 12 ? " (" + ym[y].m + " mo)" : ""), value: ym[y].n, color: k ? "var(--muted-bar)" : "var(--s1)", strong: !k }; }), fmt: num,
      emptyText: "No validated registered sales for this selection yet." });
    sheet("Market mix " + where, ["Property type", "Registered sales", "Off-plan share %"], byType.map(function (r) { return [label(r.property_type), r.deals_12m, r.offplan_share_pct]; }));
    // the projects behind the money, and the best rents
    var P = rows(D.projects).filter(function (p) { return p.emirate === f.emirate && (f.district === "all" || p.district === where); });
    var g2 = h("div", "grid g2", null, root);
    var bv = P.filter(function (p) { return p.value_12m; }).sort(function (a, b) { return b.value_12m - a.value_12m; }).slice(0, 5);
    var c4 = card(g2, bv.length ? bv[0].name + " leads projects with " + aed(bv[0].value_12m) + " of registered sales" : "Top 5 projects by registered sales value",
      "Top 5 projects by value of registered sales " + per + ", " + where + ". All property types.", null, sourceText("projects", f.emirate));
    Charts.hbars(h("div", null, null, c4), { items: bv.map(function (p, k) { return { label: p.name + " · " + num(p.deals_12m) + " deals", value: p.value_12m, color: k ? "var(--muted-bar)" : "var(--s1)", strong: !k }; }), fmt: aedShort,
      emptyText: "No project-level registered sales for this selection yet." });
    var br = P.filter(function (p) { return p.median_rent_12m != null && p.n_rent_12m >= 5; }).sort(function (a, b) { return b.median_rent_12m - a.median_rent_12m; }).slice(0, 5);
    var c5 = card(g2, br.length ? br[0].name + " has the highest median rent at " + aed(br[0].median_rent_12m) + " a year" : "Top 5 projects by median annual rent",
      "Top 5 projects by median annual rent from registered leases, " + where + ". Projects with at least 5 leases.", null, sourceText("rent", f.emirate));
    Charts.hbars(h("div", null, null, c5), { items: br.map(function (p, k) { return { label: p.name + " · " + num(p.n_rent_12m) + " leases", value: p.median_rent_12m, color: k ? "var(--muted-bar)" : "var(--s3)", strong: !k }; }), fmt: aedShort,
      emptyText: "No project has 5 or more registered leases for this selection yet." });
  }
  function allDistricts(cmpCard, f, dl) {        // every district at once: a ranked bar chart (a line chart is unreadable past 6 lines)
    var nm = {}; dl.forEach(function (d) { nm[String(d[0])] = d[1]; });
    var rs = rows(D.segment_summary).filter(function (r) { return r.geo_level === "district" && r.emirate === f.emirate && r.property_type === f.type && r.median_psf_12m != null; })
      .sort(function (a, b) { return b.median_psf_12m - a.median_psf_12m; });
    var em = seg(f.emirate, "all", f.type), avg = em && em.median_psf_12m;
    var h2 = cmpCard.querySelector("h2"), note = cmpCard.querySelector(".note");
    if (rs.length > 1) h2.textContent = (nm[String(rs[0].district_id)] || "A district") + " is the most expensive of " + rs.length + " districts at " + psf(rs[0].median_psf_12m) +
      "; " + (nm[String(rs[rs.length - 1].district_id)] || "the cheapest") + " the least expensive at " + psf(rs[rs.length - 1].median_psf_12m);
    else h2.textContent = "Median price per sqft by district";
    if (note) note.textContent = "Median price per sqft, AED, " + periodWords(f.emirate, "sales").replace(/^in /, "") + (f.type !== "all" ? ", " + f.type + "s" : "") +
      ". Every district with a median (enough registered deals); the emirate median" + (avg != null ? " (" + psf(avg) + ")" : "") + " is highlighted. Ready and off-plan together.";
    var items = rs.map(function (r) { return { label: (nm[String(r.district_id)] || String(r.district_id)) + (r.deals_12m ? " · " + num(r.deals_12m) + " deals" : ""), value: r.median_psf_12m, color: "var(--muted-bar)" }; });
    if (avg != null) { items.push({ label: f.emirate + " median", value: avg, color: "var(--accent)", strong: true }); items.sort(function (a, b) { return b.value - a.value; }); }
    var box = h("div", "all-bars", null, cmpCard);
    Charts.hbars(box, { items: items, fmt: function (v) { return num(v); }, emptyText: "No district has enough registered deals for a median yet." });
    sheet("District prices " + f.emirate, ["District", "Median AED/sqft (12m)", "Deals (12m)"], rs.map(function (r) { return [nm[String(r.district_id)] || r.district_id, r.median_psf_12m, r.deals_12m]; }));
  }
  PAGES.market = function (root) {
    var f = S.market;
    var dl = districts(f.emirate);
    var where0 = f.district === "all" ? f.emirate : (dl.find(function (d) { return d[0] === f.district; }) || [0, "district"])[1];
    var sg0 = seg(f.emirate, f.district, f.type);
    pageHead(root, "Market trends · " + where0 + " · " + fmtDate(D.as_of),
      sg0 && sg0.deals_12m ? where0 + (f.type !== "all" ? " " + f.type + "s" : "") + ": " + num(sg0.deals_12m) + " registered sales " + periodWords(f.emirate, "sales") +
        (sg0.median_psf_12m != null ? " at a median " + psf(sg0.median_psf_12m) : "") + (sg0.psf_yoy_pct != null ? ", " + signed(sg0.psf_yoy_pct) + " on a year earlier" : "") +
        (sg0.gross_yield_pct != null ? "; gross yield " + pct(sg0.gross_yield_pct, 1) : "") + "."
        : "Market trends: " + where0,
      "Registered transactions only. Choose an area, property type and period; every exhibit below follows the selection.");
    filters(root, [
      { key: "emirate", label: "Emirate", options: opt(emirates()) },
      { key: "district", label: "District", options: opt(dl, "All districts") },
      { key: "type", label: "Property type", options: opt(types(f.emirate), "All types") },
      { key: "stage", label: "Market", options: [["all", "Ready and off-plan"], ["ready", "Ready"], ["off_plan", "Off-plan"]] },
      { key: "range", label: "Period", options: [["12", "Last 12 months"], ["36", "Last 3 years"], ["all", "Since 2020"]] }
    ], f, function () { f.compare = f.compare.filter(function (id) { return dl.some(function (d) { return d[0] === id; }); }); render(); });

    var where = f.district === "all" ? f.emirate : (dl.find(function (d) { return d[0] === f.district; }) || [0, "district"])[1];
    var sm = salesSeries(f).filter(function (r) { return inRange(t(r.month), f.range); });
    var rm = rentSeries(f).filter(function (r) { return inRange(t(r.month), f.range); });
    var desc = where + (f.type !== "all" ? ", " + f.type : "") + (f.stage !== "all" ? ", " + label(f.stage) : "");

    if ((!sm.length || !enoughDeals(f.emirate)) && f.district === "all") { officialSeries(root, f.emirate); officialDashboardSeries(root, f.emirate); }

    // compare districts on price
    var cmpCard = card(root, "Median price per sqft: compare districts", "Median price per sqft, AED, monthly. Pick up to 6 districts. Months under 5 deals stay empty; partial current month left out.", null, sourceText("sales", f.emirate));
    var deals = {};
    rows(D.segment_summary).forEach(function (r) { if (r.geo_level === "district" && r.emirate === f.emirate && r.property_type === "all") deals[String(r.district_id)] = r.deals_12m || 0; });
    var byDeals = dl.slice().sort(function (a, b) { return (deals[b[0]] || 0) - (deals[a[0]] || 0) || a[1].localeCompare(b[1]); });
    var quick = h("div", "quick-pick", null, cmpCard);           // one-click choices
    [["all", "All districts", "Rank every district by median price"], ["top", "Top 6 busiest", "Compare the 6 districts with the most deals over time"], ["clear", "Clear", "Remove all districts"]].forEach(function (q) {
      var on = (q[0] === "all" && f.compareAll);
      var b = h("button", "qp" + (on ? " on" : ""), q[1], quick); b.type = "button"; b.title = q[2]; b.setAttribute("aria-pressed", on ? "true" : "false");
      if (q[0] === "clear" && !f.compare.length && !f.compareAll) b.disabled = true;
      b.addEventListener("click", function () {
        if (q[0] === "all") f.compareAll = !f.compareAll;
        else if (q[0] === "top") { f.compareAll = false; f.compare = byDeals.filter(function (d) { return deals[d[0]]; }).slice(0, 6).map(function (d) { return d[0]; }); }
        else { f.compareAll = false; f.compare = []; }
        render();
      });
    });
    if (f.compareAll) { allDistricts(cmpCard, f, dl); }
    else {
    var chips = h("div", "picker", null, cmpCard);
    f.compare.forEach(function (id, i) {               // chosen districts: one removable chip each, in its series colour
      var nm = (dl.find(function (d) { return d[0] === id; }) || [0, id])[1];
      var b = h("button", "chip-on", null, chips); b.type = "button"; b.title = "Remove " + nm;
      h("span", "lg-line", null, b).style.background = "var(--s" + (i + 1) + ")";
      h("span", null, nm, b); h("span", "x", "×", b);
      b.addEventListener("click", function () { f.compare.splice(f.compare.indexOf(id), 1); render(); });
    });
    if (f.compare.length < 6) {                        // the rest in one list, busiest districts first
      var rest = byDeals.filter(function (d) { return f.compare.indexOf(d[0]) < 0; });
      var add = h("select", "add-district", null, chips); add.setAttribute("aria-label", "Add a district to compare");
      h("option", null, f.compare.length ? "+ Add district" : "+ Pick a district to compare", add).value = "";
      rest.forEach(function (d) { h("option", null, d[1] + (deals[d[0]] ? " (" + num(deals[d[0]]) + " deals)" : ""), add).value = d[0]; });
      add.addEventListener("change", function () { if (add.value) { f.compare.push(add.value); render(); } });
    }
    var cmpSeries = [];
    if (f.compare.length) {
      f.compare.forEach(function (id, i) {
        var nm = (dl.find(function (d) { return d[0] === id; }) || [0, id])[1];
        cmpSeries.push({ name: nm, color: "var(--s" + (i + 1) + ")", points: salesSeries({ emirate: f.emirate, district: id, type: f.type, stage: f.stage })
          .filter(function (r) { return inRange(t(r.month), f.range); }).map(function (r) { return [t(r.month), r.median_psf]; }) });
      });
    } else cmpSeries.push({ name: desc, color: "var(--s1)", points: sm.map(function (r) { return [t(r.month), r.median_psf]; }) });
    var ends = cmpSeries.map(function (sr) { var i = lastIdx(sr.points); return i < 0 ? null : { name: sr.name, v: sr.points[i][1], m: sr.points[i][0] }; }).filter(Boolean);
    var cmpH2 = cmpCard.querySelector("h2");
    if (cmpSeries.length === 1) cmpH2.textContent = trendTitle(cmpSeries[0].points, function (v, m) { return "Median price of " + psf(v) + " in " + m; }, cmpH2.textContent);
    else if (ends.length > 1) {
      ends.sort(function (a, b) { return b.v - a.v; });
      cmpH2.textContent = ends[0].name + " is the most expensive of the " + ends.length + " districts compared at " + psf(ends[0].v) + ", " + signed(change(ends[0].v, ends[ends.length - 1].v), 0) + " above " + ends[ends.length - 1].name;
    }
    Charts.line(h("div", null, null, cmpCard), { series: cmpSeries, yFmt: function (v) { return num(v); }, valueName: "AED/sqft", height: 300, area: true });
    }

    marketMix(root, f, dl);

    var g = h("div", "grid g3", null, root);
    var dP = sm.map(function (r) { return [t(r.month), r.deals]; }), vP = sm.map(function (r) { return [t(r.month), r.value_aed]; }), rP = rm.map(function (r) { return [t(r.month), r.median_annual_rent_aed]; });
    var c1 = card(g, trendTitle(dP, function (v, m) { return num(v) + " registered sales in " + m; }, "Registered sales per month"), "Number of registered sales per month. " + desc + ".", null, sourceText("sales", f.emirate));
    Charts.bars(h("div", null, null, c1), { points: dP, color: "var(--s1)", yFmt: function (v) { return num(v); }, name: "deals", height: 220, highlightLast: true });
    var c2 = card(g, trendTitle(vP, function (v, m) { return aed(v) + " of registered sales in " + m; }, "Value of registered sales per month"), "Value of registered sales per month, AED. " + desc + ".", null, sourceText("sales", f.emirate));
    Charts.bars(h("div", null, null, c2), { points: vP, color: "var(--s1)", yFmt: aedShort, name: "AED", height: 220, highlightLast: true });
    var c3 = card(g, trendTitle(rP, function (v, m) { return "Median annual rent of " + aed(v) + " in " + m; }, "Median annual rent (registered leases)"), "Median annual rent, AED, monthly. " + where + (f.type !== "all" ? ", " + f.type : "") + ". Leases have no ready/off-plan split.", null, sourceText("rent", f.emirate));
    Charts.line(h("div", null, null, c3), { series: [{ name: "Median annual rent", color: "var(--s1)", points: rP }], yFmt: aedShort, valueName: "AED a year", height: 220, area: true, emptyText: "No validated registered leases for this selection: " + waitText(f.emirate, "rent") + "." });

    sheet("Monthly trend", ["Month", "Selection", "Deals", "Value AED", "Median AED/sqft", "Median price AED", "Leases", "Median annual rent AED"],
      sm.map(function (r) { var rr = rm.find(function (x) { return x.month === r.month; }); return [r.month, desc, r.deals, r.value_aed, r.median_psf, r.median_price_aed, rr ? rr.contracts : "", rr ? rr.median_annual_rent_aed : ""]; }));

    var dRows = rows(D.segment_summary).filter(function (r) { return r.emirate === f.emirate && r.property_type === f.type && r.geo_level === "district"; });
    var byP = dRows.filter(function (r) { return r.median_psf_12m != null; }).sort(function (a, b) { return b.median_psf_12m - a.median_psf_12m; });
    var byD = dRows.filter(function (r) { return r.deals_12m; }).sort(function (a, b) { return b.deals_12m - a.deals_12m; });
    var dTitle = byP.length ? byP[0].district + " has the highest median price at " + psf(byP[0].median_psf_12m) + (byD.length && byD[0].district !== byP[0].district ? "; " + byD[0].district + " leads on volume with " + num(byD[0].deals_12m) + " deals" : "") : "District scorecard, " + f.emirate;
    var ct = card(root, dTitle, (covText(f.emirate, "sales") || "Registered deals and leases to " + fmtDate(D.as_of)) + ". Registered deals and leases, " + (f.type === "all" ? "all property types" : f.type) +
      ". Price change compares the period with the same dates a year earlier (20 deals needed in each; empty until that history is loaded). Median rent: " + (waitText(f.emirate, "rent") || "registered leases") + ". Gross yield = median rent ÷ median ready sale price. Click a row to chart it.", null, sourceText("both", f.emirate));
    var segs = rows(D.segment_summary).filter(function (r) { return r.emirate === f.emirate && r.property_type === f.type; })
      .sort(function (a, b) { return (a.geo_level === "emirate") - (b.geo_level === "emirate"); });
    table(ct, [
      { key: "district", label: "District", get: function (r) { return r.geo_level === "emirate" ? f.emirate + " (all districts)" : r.district; } },
      { key: "deals_12m", label: "Deals", num: true, fmt: num },
      { key: "value_12m", label: "Value", num: true, fmt: aed, xLabel: "Value AED" },
      { key: "median_psf_12m", label: "Median AED/sqft", num: true, fmt: function (v) { return num(v); }, nullText: function (r) { return r.deals_12m ? "too few deals" : "no deals"; } },
      { key: "psf_yoy_pct", label: "Price change 12m", num: true, fmt: function (v) { return signed(v); }, nullText: function (r) { var cv = covRow(f.emirate, "sales"); return cv && cv.prev_records ? "under 20 deals" : "awaiting year-ago data"; } },
      { key: "offplan_share_pct", label: "Off-plan share", num: true, fmt: function (v) { return pct(v, 0); } },
      { key: "median_rent_12m", label: "Median rent", num: true, fmt: aed, xLabel: "Median annual rent AED", nullText: function (r) { return r.n_rent_12m ? "too few leases" : "awaiting leases"; } },
      { key: "n_rent_12m", label: "Leases", num: true, fmt: num },
      { key: "gross_yield_pct", label: "Gross yield", num: true, fmt: function (v) { return pct(v, 2); }, nullText: function (r) { return r.median_rent_12m ? "no ready-price median" : "awaiting leases"; } }
    ], segs, { sortKey: "value_12m", exportName: "Districts 12m", rowClass: function (r) { return r.geo_level === "emirate" ? "focus" : ""; },
               onClick: function (r) { f.district = r.geo_level === "emirate" ? "all" : String(r.district_id); render(); window.scrollTo(0, 0); } });
  };

  // ------------------------------------------------------------------ developers
  PAGES.developers = function (root) {
    var f = S.developers;
    var groups = uniq([].concat.apply([], devs().map(function (d) { return d.peer_groups || []; }))).sort();
    var fd0 = focusDev(), dsum0 = rows(D.developer_summary).filter(function (r) { return r.emirate === f.emirate && r.share_of_value_pct != null; }).sort(function (a, b) { return b.share_of_value_pct - a.share_of_value_pct; });
    var dph = pageHead(root, "Aldar vs competitors · " + f.emirate + " · " + fmtDate(D.as_of),
      (shareTitle(dsum0.map(function (r) { return { developer_id: r.developer_id, share: r.share_of_value_pct }; }), fd0, f.emirate) || "Developer benchmarking: " + f.emirate) + ".",
      "Registered sales in each developer's projects, set against company-reported figures. The two are never mixed.");
    filters(dph, [
      { key: "emirate", label: "Emirate", options: opt(emirates()) },
      { key: "group", label: "Compare with", options: groups.map(function (g) { return [g, g === "AD_CORE" ? "Abu Dhabi peers (AD_CORE)" : g === "UAE_MAJOR" ? "UAE majors (UAE_MAJOR)" : g]; }).concat([["all", "Every developer with data"]]) }
    ], f, render);
    var fd = focusDev();
    var members = devs().filter(function (d) { return d.is_focus || f.group === "all" || (d.peer_groups || []).indexOf(f.group) >= 0; });
    var ids = members.map(function (d) { return d.developer_id; });
    var sum = rows(D.developer_summary).filter(function (r) { return r.emirate === f.emirate && ids.indexOf(r.developer_id) >= 0; });

    var tcard = card(root, "Developer scorecard: " + f.emirate + ", ranked by value of registered sales", (covText(f.emirate, "sales") || "Last 12 months") + ". Registered sales in each developer's projects (developer entities; a group is the sum of its developers). Share = of all registered sales value in " + f.emirate + ". Developers with no linked deals are listed with n/a: " + waitText(f.emirate, "share") + ".", null, sourceText("sales", f.emirate));
    var tableRows = members.map(function (d) {
      var r = sum.find(function (x) { return x.developer_id === d.developer_id; }) || {};
      return { developer_id: d.developer_id, name: d.name, group: d.group_name !== d.name ? d.group_name : "", is_focus: d.is_focus,
               deals_12m: r.deals_12m, deals_chg: change(r.deals_12m, r.deals_prev_12m), value_12m: r.value_12m, share: r.share_of_value_pct,
               share_chg: r.share_of_value_pct != null && r.share_of_value_prev_pct != null ? r.share_of_value_pct - r.share_of_value_prev_pct : null,
               psf: r.median_psf_12m, psf_chg: change(r.median_psf_12m, r.median_psf_prev_12m), offplan: r.offplan_share_pct };
    });
    table(tcard, [
      { key: "name", label: "Developer", render: function (c, r) { var k = h("span", "lg-rect", null, c); k.style.display = "inline-block"; k.style.background = devColor(r.developer_id); k.style.marginRight = "6px"; c.appendChild(document.createTextNode(r.name)); if (r.group) h("div", "basis-tag", "group: " + r.group, c); }, get: function (r) { return r.name; } },
      { key: "deals_12m", label: "Deals", num: true, fmt: num, nullText: function () { return f.emirate === "Dubai" ? "awaiting DLD register" : "no linked deals"; } },
      { key: "deals_chg", label: "Deals vs prev. 12m", num: true, fmt: function (v) { return signed(v); }, nullText: function (r) { return r.deals_12m ? "awaiting year-ago data" : "–"; } },
      { key: "value_12m", label: "Value", num: true, fmt: aed, xLabel: "Value AED", nullText: "–" },
      { key: "share", label: "Share of value", num: true, fmt: function (v) { return pct(v, 1); }, xLabel: "Share of value %", nullText: "–" },
      { key: "share_chg", label: "Share change", num: true, fmt: function (v) { return signed(v, 1, " pp"); }, xLabel: "Share change pp", nullText: function (r) { return r.deals_12m ? "awaiting year-ago data" : "–"; } },
      { key: "psf", label: "Median AED/sqft", num: true, fmt: function (v) { return num(v); }, nullText: function (r) { return r.deals_12m ? "too few deals" : "–"; } },
      { key: "psf_chg", label: "AED/sqft vs prev. 12m", num: true, fmt: function (v) { return signed(v); }, nullText: function (r) { return r.deals_12m ? "awaiting year-ago data" : "–"; } },
      { key: "offplan", label: "Off-plan share", num: true, fmt: function (v) { return pct(v, 0); }, nullText: "–" }
    ], tableRows, { sortKey: "value_12m", exportName: "Developers 12m", rowClass: function (r) { return r.is_focus ? "focus" : ""; } });

    var g = h("div", "grid g2", null, root);
    var fr = tableRows.find(function (r) { return r.is_focus; });
    var c1 = card(g, fr && fr.share != null ? fr.name + " holds " + pct(fr.share, 1) + " of registered sales value" + (fr.share_chg != null ? ", " + signed(fr.share_chg, 1, " pp") + " on the previous 12 months" : "") : "Share of registered sales value",
      "Share of registered sales value, %, " + f.emirate + ", " + periodWords(f.emirate, "sales").replace(/^in /, "") + ".", null, sourceText("sales", f.emirate));
    Charts.hbars(h("div", null, null, c1), { items: tableRows.filter(function (r) { return r.share != null; }).sort(function (a, b) { return b.share - a.share; })
      .map(function (r) { return { label: r.name, value: r.share, color: r.is_focus ? "var(--accent)" : "var(--muted-bar)", strong: r.is_focus }; }), fmt: function (v) { return pct(v, 1); },
      emptyText: "No registered deals linked to these developers in " + f.emirate + " yet: " + waitText(f.emirate, "share") + "." });

    // monthly share, 3-month rolling, focus + up to 7 largest peers
    var tot = {};
    rows(D.sales_monthly).forEach(function (r) { if (r.geo_level === "emirate" && r.emirate === f.emirate && r.property_type === "all" && r.market_stage === "all") tot[r.month] = r.value_aed; });
    var months = Object.keys(tot).sort().filter(function (m) { return t(m) < completeMonthCutoff(); }).slice(-36);
    var dm = rows(D.developer_monthly).filter(function (r) { return r.emirate === f.emirate && r.market_stage === "all"; });
    var top = tableRows.filter(function (r) { return r.share != null; }).sort(function (a, b) { return (b.is_focus - a.is_focus) || (b.share - a.share); }).slice(0, 8);
    var series = top.map(function (d) {
      var byM = {}; dm.forEach(function (r) { if (r.developer_id === d.developer_id) byM[r.month] = r.value_aed; });
      return { name: d.name, color: devColor(d.developer_id), emphasis: d.is_focus || top.length <= 4 ? true : false, points: months.map(function (m, i) {
        if (i < 2) return [t(m), null];
        var v = 0, tv = 0; for (var k = i - 2; k <= i; k++) { v += byM[months[k]] || 0; tv += tot[months[k]] || 0; }
        return [t(m), tv ? v / tv * 100 : null];
      }) };
    });
    var fs = series.find(function (sr) { return fr && sr.name === fr.name; }), fi = fs ? lastIdx(fs.points) : -1;
    var c2 = card(g, fi >= 0 ? fs.name + " at " + pct(fs.points[fi][1], 1) + " of value in " + fmtMonth(fs.points[fi][0]) + " (3-month rolling)" : "Share of value over time (3-month rolling)",
      "Each developer's registered sales value ÷ all registered sales value in " + f.emirate + ", 3-month rolling, last 3 years.", null, sourceText("sales", f.emirate));
    Charts.line(h("div", null, null, c2), { series: series, yFmt: function (v) { return v.toFixed(0) + "%"; }, zero: true });
    sheet("Share monthly", ["Month"].concat(series.map(function (s) { return s.name + " share % (3m rolling)"; })),
      months.map(function (m, i) { return [m].concat(series.map(function (s) { var v = s.points[i][1]; return v == null ? "" : +v.toFixed(3); })); }));

    // verified disclosures
    var dd = rows(D.developer_disclosures).filter(function (r) { return ids.indexOf(r.developer_id) >= 0; });
    var c3 = card(root, "Company-reported figures (developer disclosures)", "From results releases, checked against the document cited (by a person, or by Claude where the Checked by column says so). Developer-reported, not registered transactions: never mixed with the figures above.", null, sourceText("developer"));
    var metrics = uniq(dd.map(function (r) { return r.metric_code; }));
    if (metrics.length) {
      var mk = { m: metrics.indexOf("development_sales_aed") >= 0 ? "development_sales_aed" : metrics[0] };
      var mf = filters(c3, [{ key: "m", label: "Figure", options: metrics.map(function (m) { var r = dd.find(function (x) { return x.metric_code === m; }); return [m, r.metric_description || label(m)]; }) }], mk, function () { S.developers.metric = mk.m; render(); });
      if (S.developers.metric && metrics.indexOf(S.developers.metric) >= 0) { mk.m = S.developers.metric; mf.querySelector("select").value = mk.m; }
      var sel = dd.filter(function (r) { return r.metric_code === mk.m && r.period_grain === "quarter" && r.scope === "group"; });
      var dids = uniq(sel.map(function (r) { return r.developer_id; }));
      Charts.line(h("div", null, null, c3), { series: dids.map(function (id) { return { name: devName(id), color: devColor(id), points: sel.filter(function (r) { return r.developer_id === id; }).map(function (r) { return [t(r.period_start), r.value]; }) }; }),
        yFmt: function (v) { var u = sel[0] && sel[0].unit; return u === "AED" ? aedShort(v) : num(v); }, xFmt: fmtQuarter });
    }
    table(c3, [
      { key: "developer_id", label: "Developer", get: function (r) { return devName(r.developer_id); } },
      { key: "metric_description", label: "Figure", get: function (r) { return r.metric_description || label(r.metric_code); } },
      { key: "period_end", label: "Period", get: function (r) { return periodLabel(r.period_grain, r.period_start, r.period_end); }, sortVal: function (r) { return r.period_end; } },
      { key: "scope", label: "Scope" },
      { key: "value", label: "Value", num: true, fmt: function (v, r) { return unitFmt(v, r.unit); }, xGet: function (r) { return r.value; } },
      { key: "verified_by", label: "Checked by", get: function (r) { return /^Claude/.test(r.verified_by || "") ? "Claude (not yet initialled)" : r.verified_by; } },
      { key: "document_url", label: "Source", render: function (c, r) { link(r.document_url, (r.document_title || "document") + (r.page_ref ? ", " + r.page_ref : ""), c); }, xGet: function (r) { return r.document_url; } }
    ], dd, { sortKey: "period_end", exportName: "Developer disclosures", emptyText: "No verified developer disclosures yet." });
  };

  // ------------------------------------------------------------------ projects
  PAGES.projects = function (root) {
    var f = S.projects, P = rows(D.projects);
    var pdevs = uniq(P.map(function (p) { return p.developer_id; })).filter(function (x) { return x != null; });
    var withDeals = P.filter(function (p) { return p.deals_12m; }).length;
    pageHead(root, "Projects · " + fmtDate(D.as_of), num(P.length) + " projects tracked" + (withDeals ? ", " + num(withDeals) + " with registered deals " + periodWords(S.projects.emirate === "all" ? "Dubai" : S.projects.emirate, "sales") : "") + ".",
      "Project facts with their source, alongside registered deals, prices and rents. Select a project for its trend and investment case.");
    filters(root, [
      { key: "emirate", label: "Emirate", options: opt(uniq(P.map(function (p) { return p.emirate; }).filter(Boolean)).sort(), "All") },
      { key: "developer", label: "Developer", options: opt(pdevs.map(function (id) { return [String(id), devName(id)]; }).sort(function (a, b) { return a[1].localeCompare(b[1]); }), "All developers") },
      { key: "status", label: "Status", options: opt(uniq(P.map(function (p) { return p.status; }).filter(Boolean)).sort(), "Any status") },
      { key: "q", label: "Search", type: "text", placeholder: "project or district" }
    ], f, render);
    var list = P.filter(function (p) {
      return (f.emirate === "all" || p.emirate === f.emirate) && (f.developer === "all" || String(p.developer_id) === f.developer) &&
             (f.status === "all" || p.status === f.status) &&
             (!f.q || (p.name + " " + (p.district || "")).toLowerCase().indexOf(f.q.toLowerCase()) >= 0);
    });
    var fid = focusDev() && focusDev().developer_id;
    var c = card(root, "Project list: " + num(list.length) + (list.length === 1 ? " project" : " projects") + " match the filters", "Project facts are developer- or registry-reported (shown with their source); empty Status, Handover, Built and Units left mean no official or developer figure has been published for that project yet. Deals, prices and rents are registered transactions in the project " + periodWords(f.emirate || "Dubai", "sales") + ". Click a project for its trend and investment analysis.", null, sourceText("projects"));
    table(c, [
      { key: "watch", label: "", render: function (cl, r) { star(cl, "p", r.project_id, r.name); }, xGet: function (r) { return isWatched("p", r.project_id) ? "watched" : ""; }, xLabel: "Watchlist" },
      { key: "name", label: "Project" },
      { key: "developer_id", label: "Developer", get: function (r) { return r.developer_id ? devName(r.developer_id) : null; }, nullText: function (r) { return r.emirate === "Dubai" ? "awaiting DLD register" : "not linked"; } },
      { key: "district", label: "District" },
      { key: "status", label: "Status", fmt: label, nullText: "not published" },
      { key: "expected_handover", label: "Handover", get: function (r) { return r.actual_completion || r.expected_handover; }, fmt: function (v, r) { return (r.actual_completion ? "done " : "") + fmtMonth(v); }, nullText: "not published" },
      { key: "completion_pct", label: "Built", num: true, fmt: function (v) { return pct(v, 0); }, nullText: "not published" },
      { key: "units_available", label: "Units left", num: true, get: function (r) { return r.units_available; }, fmt: function (v, r) { return num(v) + (r.total_units ? " / " + num(r.total_units) : ""); }, nullText: function (r) { return r.total_units ? num(r.total_units) + " units, availability not published" : "not published"; } },
      { key: "deals_12m", label: "Deals 12m", num: true, fmt: num },
      { key: "median_psf_12m", label: "Median AED/sqft", num: true, fmt: function (v) { return num(v); }, nullText: function (r) { return r.deals_12m ? "too few deals" : "no deals"; } },
      { key: "median_rent_12m", label: "Median rent", num: true, fmt: aed, xLabel: "Median annual rent AED", nullText: "awaiting leases" },
      { key: "gross_yield_pct", label: "Gross yield", num: true, fmt: function (v) { return pct(v, 2); }, nullText: function (r) { return r.median_rent_12m ? "no ready-price median" : "awaiting leases"; } }
    ], list, { sortKey: "deals_12m", exportName: "Projects", rowClass: function (r) { return r.developer_id === fid ? "focus" : ""; },
               onClick: function (r) { f.selected = r.project_id; render(); setTimeout(function () { var d = $("#project-detail"); if (d) d.scrollIntoView({ behavior: "smooth" }); }, 30); } });

    var p = P.find(function (x) { return x.project_id === f.selected; });
    if (!p) return;
    var det = card(root, p.name + (p.median_psf_12m != null ? ": median " + psf(p.median_psf_12m) + " on " + num(p.deals_12m) + " registered deals" : ""), (p.developer_id ? devName(p.developer_id) : "Developer not linked") + " · " + (p.district || "") + ", " + (p.emirate || ""), "detail", sourceText("projects"));
    det.id = "project-detail";
    var b = h("button", "btn primary small", "Analyse this project in the calculator", det._head);
    b.type = "button";
    b.addEventListener("click", function () { prefillFromProject(p); go("calculators"); });
    var g = h("div", "grid g3", null, det);
    var facts = h("div", null, null, g);
    h("div", "section-title", "Project facts (" + (p.state_price_basis === "developer_reported" ? "developer-reported" : label(p.state_price_basis || "no current record")) + ")", facts);
    var kv = h("dl", "kv", null, facts);
    [["Status", label(p.status)], ["Launch", p.launch_date ? fmtMonth(p.launch_date) : "n/a"], ["Expected handover", p.expected_handover ? fmtMonth(p.expected_handover) : "n/a"],
     ["Completed", p.actual_completion ? fmtMonth(p.actual_completion) : "n/a"], ["Construction", pct(p.completion_pct, 0)], ["Units", p.total_units ? num(p.units_available) + " available of " + num(p.total_units) : "n/a"],
     ["Starting price", aed(p.starting_price_aed)], ["Service charge", p.service_charge_aed_sqft != null ? "AED " + p.service_charge_aed_sqft + "/sqft" : "n/a"],
     ["Registry project no.", p.registry_project_no || "n/a"], ["Record date", p.state_valid_from ? fmtDate(p.state_valid_from.slice(0, 10)) : "n/a"]]
      .forEach(function (x) { h("dt", null, x[0], kv); h("dd", null, x[1], kv); });
    h("dt", null, "Source", kv); var dd = h("dd", null, null, kv); link(p.state_url, p.state_source || "n/a", dd);
    var market = h("div", null, null, g);
    h("div", "section-title", "Registered deals and leases, " + periodWords(p.emirate, "sales").replace(/^in /, ""), market);
    var kv2 = h("dl", "kv", null, market);
    [["Deals", num(p.deals_12m)], ["Value", aed(p.value_12m)], ["Median price", aed(p.median_price_12m)], ["Median price per sqft", psf(p.median_psf_12m)],
     ["Off-plan share", pct(p.offplan_share_pct, 0)], ["Ready sales", num(p.n_ready_12m)], ["Median ready price", aed(p.ready_median_price_12m)],
     ["Leases", num(p.n_rent_12m)], ["Median annual rent", aed(p.median_rent_12m)], ["Gross yield", p.gross_yield_pct != null ? pct(p.gross_yield_pct, 2) : "n/a (" + waitText(p.emirate, "yield") + ")"],
     ["First and last deal", p.first_deal ? fmtDate(p.first_deal) + " to " + fmtDate(p.last_deal) : "n/a"]]
      .forEach(function (x) { h("dt", null, x[0], kv2); h("dd", null, x[1], kv2); });
    var cmp = seg(p.emirate, null, "all"), dist = rows(D.segment_summary).find(function (r) { return r.geo_level === "district" && r.district === p.district && r.property_type === "all"; });
    if (dist || cmp) {
      h("div", "section-title", "Against its district and emirate", market);
      var kv3 = h("dl", "kv", null, market);
      [["District median AED/sqft", dist ? psf(dist.median_psf_12m) : "n/a"], ["Project premium vs district", p.median_psf_12m && dist && dist.median_psf_12m ? signed(change(p.median_psf_12m, dist.median_psf_12m)) : "n/a"],
       ["Emirate median AED/sqft", cmp ? psf(cmp.median_psf_12m) : "n/a"], ["District gross yield", dist ? pct(dist.gross_yield_pct, 2) : "n/a"]]
        .forEach(function (x) { h("dt", null, x[0], kv3); h("dd", null, x[1], kv3); });
    }
    var q = rows(D.project_quarterly).filter(function (r) { return r.project_id === p.project_id; }).sort(function (a, b) { return a.quarter < b.quarter ? -1 : 1; });
    var ch = h("div", null, null, g);
    h("div", "section-title", "Median AED/sqft by quarter", ch);
    Charts.line(h("div", null, null, ch), { series: [{ name: p.name, color: devColor(p.developer_id), points: q.map(function (r) { return [t(r.quarter), r.median_psf]; }) }], yFmt: function (v) { return num(v); }, xFmt: fmtQuarter, height: 180, valueName: "AED/sqft" });
    h("div", "section-title", "Registered deals by quarter", ch);
    Charts.bars(h("div", null, null, ch), { points: q.map(function (r) { return [t(r.quarter), r.deals]; }), color: devColor(p.developer_id), yFmt: function (v) { return num(v); }, xFmt: fmtQuarter, height: 150, name: "deals" });
    sheet("Project " + p.project_id + " quarterly", ["Quarter", "Deals", "Value AED", "Median AED/sqft"], q.map(function (r) { return [r.quarter, r.deals, r.value_aed, r.median_psf]; }));
  };

  // ------------------------------------------------------------------ calculators
  function calcDefaults() {
    var rr = rows(D.business_rules).find(function (r) { return r.rule_code === "TRANSFER_FEE_ALLOCATION"; });
    return { emirate: "Abu Dhabi", stage: "ready", price: null, size: null, rent: null, serviceChargePsf: null, buyer: "expatriate", home: "first_home",
             ltvPct: 0, ratePct: null, termYears: 25, mortgageClass: "general", buyerSharePct: rr ? rr.params.buyer_share * 100 : 100,
             agencyPct: 0, bankProcessingPct: 0, bankOtherFees: 0, vacancyPct: 0, mgmtPct: 0, maintenance: 0, rentGrowthPct: 0, priceGrowthPct: 0,
             costGrowthPct: 0, holdYears: 5, exitCommissionPct: 0, prefill: { district: "all", type: "apartment" }, prefillNote: null };
  }
  function prefillFromMarket(c) {
    var s = seg(c.emirate, c.prefill.district, c.prefill.type);
    if (!s) { c.prefillNote = "No validated market data for that selection."; return; }
    var price = s.ready_median_price_12m || null;
    c.price = price; c.rent = s.median_rent_12m || null;
    c.size = price && s.median_psf_12m ? Math.round(price / s.median_psf_12m) : null;
    c.prefillNote = "Prefilled from registered deals and leases " + periodWords(c.emirate || "Dubai", "sales") + ": " +
      (s.geo_level === "emirate" ? c.emirate : s.district) + ", " + (c.prefill.type === "all" ? "all types" : c.prefill.type) +
      ". Price = median ready sale price (" + num(s.n_ready_12m) + " deals); rent = median annual rent (" + num(s.n_rent_12m) + " leases); size = price ÷ median AED/sqft (derived)." +
      (price == null || c.rent == null ? " Some medians are empty because the sample is too small: enter those yourself." : "");
  }
  function prefillFromProject(p) {
    var c = S.calculators = S.calculators || calcDefaults();
    c.emirate = p.emirate === "Dubai" ? "Dubai" : "Abu Dhabi";
    c.stage = p.status === "completed" ? "ready" : "off_plan";
    c.price = p.status === "completed" ? (p.ready_median_price_12m || p.median_price_12m) : (p.starting_price_aed || p.median_price_12m);
    c.rent = p.median_rent_12m;
    c.size = c.price && p.median_psf_12m ? Math.round(c.price / p.median_psf_12m) : null;
    c.serviceChargePsf = p.service_charge_aed_sqft;
    c.prefillNote = "Prefilled from project " + p.name + ": price = " + (p.status === "completed" ? "median registered ready price" : "developer starting price (developer-reported)") +
      ", rent = median registered rent in the project, service charge = developer-reported, size derived from the median AED/sqft. Check every input.";
  }
  PAGES.calculators = function (root) {
    var c = S.calculators;
    if (!c) { c = S.calculators = calcDefaults(); prefillFromMarket(c); }
    var book = new UAECalc.FeeBook(rows(D.gov_fees), rows(D.business_rules));
    var cph = pageHead(root, "Investment calculator · " + c.emirate, "Investment case for one unit: purchase costs, financing, yield and return.",
      "Start from market medians or a project, then adjust. Government fees come from the approved fee table; every other assumption is yours and starts at zero.");
    var wrap = h("div", "calc", null, root);
    var form = h("div", "card form", null, wrap);
    h("h2", null, "Inputs", form);
    h("p", "note", "Government fees come from the approved fee table in force on " + fmtDate(D.as_of) + ". Everything marked 'your assumption' starts at zero: nothing is guessed for you.", form);

    var pf = h("fieldset", null, null, form); h("legend", null, "Start from market data", pf);
    var dl = districts(c.emirate);
    row(pf, "District", "select", c.prefill, "district", opt(dl, "Whole emirate"));
    row(pf, "Property type", "select", c.prefill, "type", opt(types(c.emirate), "All types"));
    var pb = h("button", "btn small", "Use these medians", pf); pb.type = "button";
    pb.addEventListener("click", function () { prefillFromMarket(c); render(); });
    if (c.prefillNote) h("p", "hint", c.prefillNote, pf);

    var f1 = h("fieldset", null, null, form); h("legend", null, "Property", f1);
    row(f1, "Emirate", "select", c, "emirate", [["Abu Dhabi", "Abu Dhabi"], ["Dubai", "Dubai"]]);
    row(f1, "Stage", "select", c, "stage", [["ready", "Ready"], ["off_plan", "Off-plan"]]);
    row(f1, "Price (AED)", "number", c, "price");
    row(f1, "Size (sqft)", "number", c, "size");
    row(f1, "Annual rent (AED)", "number", c, "rent");
    row(f1, "Service charge (AED/sqft a year)", "number", c, "serviceChargePsf");
    if (!c.serviceChargePsf) h("p", "hint", "Service charges are not in registered data: enter the project's rate (a project's developer-reported rate is filled in when you start from the Projects page).", f1);
    var f2 = h("fieldset", null, null, form); h("legend", null, "Buyer and mortgage", f2);
    row(f2, "Buyer", "select", c, "buyer", [["expatriate", "Expatriate"], ["national", "UAE national"]]);
    row(f2, "Home", "select", c, "home", [["first_home", "First home"], ["second_home", "Second or more"]]);
    row(f2, "Loan-to-value (%)", "number", c, "ltvPct");
    row(f2, "Mortgage rate (% a year)", "number", c, "ratePct");
    row(f2, "Term (years)", "number", c, "termYears");
    if (c.emirate === "Abu Dhabi") row(f2, "Mortgage classification", "select", c, "mortgageClass", [["general", "General"], ["housing_loan", "Housing loan"]]);
    row(f2, "Buyer's share of transfer fee (%)", "number", c, "buyerSharePct");
    var f3 = h("fieldset", null, null, form); h("legend", null, "Your assumptions", f3);
    row(f3, "Buyer's agency (%)", "number", c, "agencyPct");
    row(f3, "Bank processing (% of loan)", "number", c, "bankProcessingPct");
    row(f3, "Valuation and other bank fees (AED)", "number", c, "bankOtherFees");
    row(f3, "Vacancy (% of rent)", "number", c, "vacancyPct");
    row(f3, "Management (% of rent collected)", "number", c, "mgmtPct");
    row(f3, "Maintenance and other (AED a year)", "number", c, "maintenance");
    row(f3, "Rent growth (% a year)", "number", c, "rentGrowthPct");
    row(f3, "Cost growth (% a year)", "number", c, "costGrowthPct");
    row(f3, "Price growth (% a year)", "number", c, "priceGrowthPct");
    row(f3, "Hold period (years)", "number", c, "holdYears");
    row(f3, "Selling commission (%)", "number", c, "exitCommissionPct");
    var reset = h("button", "btn small ghost", "Reset all inputs", form); reset.type = "button";
    reset.addEventListener("click", function () { S.calculators = null; render(); });

    var out = h("div", null, null, wrap);
    var o = { emirate: c.emirate, stage: c.stage, price: +c.price || 0, size: +c.size || 0, rent: +c.rent || 0, serviceChargePsf: +c.serviceChargePsf || 0,
              buyer: c.buyer, home: c.home, ltv: (+c.ltvPct || 0) / 100, ratePct: +c.ratePct || 0, termYears: +c.termYears || 25,
              mortgageClass: c.mortgageClass, buyerShare: c.buyerSharePct == null ? null : (+c.buyerSharePct) / 100, agencyPct: +c.agencyPct || 0,
              bankProcessingPct: +c.bankProcessingPct || 0, bankOtherFees: +c.bankOtherFees || 0, vacancyPct: +c.vacancyPct || 0, mgmtPct: +c.mgmtPct || 0,
              maintenance: +c.maintenance || 0, rentGrowthPct: +c.rentGrowthPct || 0, costGrowthPct: +c.costGrowthPct || 0, priceGrowthPct: +c.priceGrowthPct || 0,
              holdYears: +c.holdYears || 5, exitCommissionPct: +c.exitCommissionPct || 0 };
    var miss = [];
    if (!o.price) miss.push("price"); if (!o.rent) miss.push("annual rent");
    if (o.ltv > 0 && !o.ratePct) miss.push("mortgage rate");
    if (miss.length) { var w = h("div", "card", null, out); h("h2", null, "Results", w); h("div", "warn", "Enter " + miss.join(", ") + " to see the results.", w); return; }
    var r = UAECalc.investment(book, o);
    if (r.error) { h("div", "warn", r.error, out); return; }
    cph.querySelector("h1").textContent = "Gross yield of " + pct(r.grossYield * 100, 1) + " and " + (r.irr == null ? "a total return of " + aed(r.totalProfit) : "an IRR of " + pct(r.irr * 100, 1)) +
      " over " + o.holdYears + " years, on " + aed(r.purchase.cashNeeded) + " of cash at purchase.";
    var p = r.purchase;
    var tiles = h("div", "tiles", null, out);
    tile(tiles, "Cash needed at purchase", aed(p.cashNeeded), "down payment + fees", null);
    tile(tiles, "Monthly mortgage payment", p.loan ? aed(p.monthlyPayment) : "none", p.loan ? "loan " + aed(p.loan) : "cash purchase");
    tile(tiles, "Gross yield", pct(r.grossYield * 100, 2), "rent ÷ price");
    tile(tiles, "Net yield on all-in cost", pct(r.netYieldOnCost * 100, 2), "year 1, before financing");
    tile(tiles, "Cash-on-cash, year 1", pct(r.cashOnCashY1 * 100, 2), "after mortgage payments");
    tile(tiles, "Total return over " + o.holdYears + " years", aed(r.totalProfit), function (d) { d.textContent = pct(r.roi * 100, 1) + " on cash, " + pct(r.annualisedRoi * 100, 1) + " a year"; });
    tile(tiles, "IRR", r.irr == null ? "n/a" : pct(r.irr * 100, 2), "on yearly cash flows");
    tile(tiles, "Break-even rent, year 1", aed(r.breakEvenRentY1), "cash flow zero");
    if (p.ltvExceeded) h("div", "warn", "Loan-to-value " + c.ltvPct + "% is above the " + p.ltvCap.note + ". A bank would not lend this much.", out);
    if (p.missing.length) h("div", "warn", "Not included because no approved fee is in force: " + p.missing.join(", ") + ". Results understate costs by these fees.", out);

    // stress test: the same engine re-run over a grid of price growth and rent level
    var PG = [-4, -2, 0, 2, 4], RL = [-20, -10, 0, 10, 20];
    var irrAt = function (dg, dr) { var q = {}; for (var k in o) q[k] = o[k]; q.priceGrowthPct = o.priceGrowthPct + dg; q.rent = o.rent * (1 + dr / 100); var x = UAECalc.investment(book, q); return x.error ? null : x.irr; };
    var cells = PG.map(function (dg) { return RL.map(function (dr) { var v = irrAt(dg, dr); return { v: v, text: v == null ? "n/a" : pct(v * 100, 1) }; }); });
    var be = null, lo = -30, hi = 30, flo = irrAt(lo - o.priceGrowthPct, 0), fhi = irrAt(hi - o.priceGrowthPct, 0);
    if (flo != null && fhi != null && flo < 0 && fhi > 0) {
      for (var it = 0; it < 40; it++) { var mid = (lo + hi) / 2, fm = irrAt(mid - o.priceGrowthPct, 0); if (fm == null) break; if (fm < 0) lo = mid; else hi = mid; }
      be = (lo + hi) / 2;
    }
    var stc = card(out, be != null ? "The return turns negative if prices " + (be < 0 ? "fall more than " + pct(-be, 1) : "grow less than " + pct(be, 1)) + " a year at today's rent" : "Stress test: IRR across price growth and rent",
      "IRR re-computed with the same engine for each cell. Rows: your price growth " + signed(o.priceGrowthPct, 1) + " a year, then ±2 and ±4 points. Columns: your rent, then ±10% and ±20%. Outlined cell = your inputs.", null, sourceText("calc"));
    Charts.heat(h("div", null, null, stc), { rows: PG.map(function (d) { return signed(o.priceGrowthPct + d, 1) + " a year"; }), cols: RL.map(function (d) { return d === 0 ? "your rent" : signed(d, 0); }),
      cells: cells, rowName: "Price growth", colName: "Rent", base: [2, 2],
      colorOf: function (v) { if (v == null) return "var(--surface-2)"; var a = Math.min(55, Math.abs(v) * 100 * 4 + 6); return "color-mix(in srgb, " + (v < 0 ? "var(--neg)" : "var(--accent)") + " " + a.toFixed(0) + "%, var(--surface))"; } });
    sheet("Stress test IRR", ["Price growth % a year"].concat(RL.map(function (d) { return "Rent " + (d === 0 ? "as entered" : signed(d, 0)); })), PG.map(function (dg, i) { return [o.priceGrowthPct + dg].concat(cells[i].map(function (c) { return c.v == null ? "" : +(c.v * 100).toFixed(2); })); }));

    var g = h("div", "grid g2", null, out);
    var c1 = card(g, "Purchase costs: " + aed(p.cashNeeded) + " of cash needed", "Official fees with their source; your assumptions labelled.", null, sourceText("calc"));
    var lines = p.purchaseLines.concat(p.mortgageLines);
    table(c1, costCols(), lines, { exportName: "Purchase costs" });
    var c2 = card(g, "Exit after " + o.holdYears + " years", "Sale at your growth assumption, minus selling costs and the mortgage payoff.", null, sourceText("calc"));
    table(c2, costCols(), r.exitLines, { exportName: "Exit" });
    var c3 = card(out, "Cash flow by year", "Rent grows at your rent growth; service charge and other costs at your cost growth. Service charge includes VAT.", null, sourceText("calc"));
    table(c3, [
      { key: "year", label: "Year", num: true }, { key: "rent", label: "Rent", num: true, fmt: aed }, { key: "effectiveRent", label: "After vacancy", num: true, fmt: aed },
      { key: "management", label: "Management", num: true, fmt: aed }, { key: "serviceCharge", label: "Service charge", num: true, fmt: aed },
      { key: "other", label: "Other", num: true, fmt: aed }, { key: "noi", label: "Net operating income", num: true, fmt: aed },
      { key: "debtService", label: "Mortgage payments", num: true, fmt: aed }, { key: "cashFlow", label: "Cash flow", num: true, fmt: aed }
    ], r.years, { exportName: "Cash flow" });
    sheet("Inputs", ["Input", "Value"], Object.keys(o).map(function (k) { return [k, o[k]]; }).concat([["Prefill", c.prefillNote || ""]]));
    sheet("Results", ["Result", "Value"], [["Cash needed", p.cashNeeded], ["Loan", p.loan], ["Monthly payment", p.monthlyPayment], ["Gross yield", r.grossYield],
      ["Net yield on all-in cost", r.netYieldOnCost], ["Cash-on-cash year 1", r.cashOnCashY1], ["Total profit", r.totalProfit], ["ROI", r.roi], ["Annualised ROI", r.annualisedRoi],
      ["IRR", r.irr == null ? "" : r.irr], ["Break-even rent year 1", r.breakEvenRentY1], ["Fees not included", p.missing.join(", ")]]);
    h("p", "note small", "Formulas: engine specification F-FIN-01/03 (mortgage), F-COST (fees), F-RENT-02 (service charge), net yield on all-in cost (F-MKT). Independent of the original calculator; checked against the Python engine by the test suite.", out);

    function row(parent, lab, type, obj, key, options) {
      var r0 = h("div", "row", null, parent), l = h("label", null, lab, r0), inp;
      var id = "in-" + key + "-" + Math.random().toString(36).slice(2, 7); l.htmlFor = id;
      if (type === "select") { inp = h("select", null, null, r0); options.forEach(function (op) { var e = h("option", null, op[1], inp); e.value = op[0]; }); inp.value = obj[key]; }
      else { inp = h("input", null, null, r0); inp.type = "number"; inp.step = "any"; inp.value = obj[key] == null ? "" : obj[key]; }
      inp.id = id;
      inp.addEventListener("change", function () { obj[key] = type === "select" ? inp.value : (inp.value === "" ? null : +inp.value); render(); });
    }
  };
  function costCols() {
    return [
      { key: "label", label: "Item" },
      { key: "amount", label: "AED", num: true, fmt: function (v) { return num(v); } },
      { key: "basis", label: "Basis", render: function (c, r) { c.textContent = r.basis + (r.note ? " (" + r.note + ")" : ""); if (r.source_url) { c.appendChild(document.createTextNode(" · ")); link(r.source_url, r.authority || "source", c); } }, xGet: function (r) { return r.basis + (r.note ? " (" + r.note + ")" : "") + (r.source_url ? " " + r.source_url : ""); } }
    ];
  }

  // ------------------------------------------------------------------ personal layer: watchlist and "since your last visit"
  // Stored in this browser only. The watchlist holds district and project ids; the visit log holds export times.
  // No figure is ever written to storage, so a signed-out published page keeps nothing readable.
  function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem(k) || "null"); localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } }
  function watch() { var w = store("uae-re-watch") || {}; w.d = w.d || []; w.p = w.p || []; return w; }
  function isWatched(kind, id) { return watch()[kind].indexOf(String(id)) >= 0; }
  function toggleWatch(kind, id) { var w = watch(), k = w[kind], i = k.indexOf(String(id)); if (i >= 0) k.splice(i, 1); else k.push(String(id)); store("uae-re-watch", w); }
  function star(parent, kind, id, name) {
    var on = isWatched(kind, id), b = h("button", "star" + (on ? " on" : ""), on ? "★" : "☆", parent);
    b.type = "button"; b.title = (on ? "Remove " : "Add ") + name + (on ? " from" : " to") + " your watchlist"; b.setAttribute("aria-pressed", on ? "true" : "false");
    b.addEventListener("click", function (e) { e.stopPropagation(); toggleWatch(kind, id); render(); });
    return b;
  }
  var VISIT = null;
  function noteVisit() {                        // remember the export seen on the previous visit, never the figures
    var v = store("uae-re-visit") || {};
    if (v.seen !== D.generated_at) { v = { prev: v.seen || null, prevAt: v.seenAt || null, seen: D.generated_at, seenAt: new Date().toISOString() }; store("uae-re-visit", v); }
    VISIT = v;
  }
  function sinceVisit(root, emirate) {
    if (!VISIT || !VISIT.prev) return;
    var since = Date.parse(VISIT.prev);
    if (!(since < Date.parse(D.generated_at))) return;
    var al = rows(D.alerts).filter(function (a) { return Date.parse(a.detected_at) > since && (!a.emirate || a.emirate === emirate) && catOf(a.event_type) !== "quality"; });
    var of = rows(D.official_stats).filter(function (r) { return r.emirate === emirate && r.verified_at && Date.parse(r.verified_at) > since; });
    var box = h("section", "since", null, root);
    var hd = h("div", "since-head", null, box);
    h("span", "since-k", "Since your last visit", hd);
    h("span", "since-d", "data exported " + fmtTime(VISIT.prev) + " → " + fmtTime(D.generated_at), hd);
    var ul = h("ul", "since-list", null, box);
    function li(v, txt) { var l = h("li", null, null, ul); h("b", null, v, l); l.appendChild(document.createTextNode(" " + txt)); }
    var days = Math.round((Date.parse(D.generated_at) - since) / 864e5);
    li(days >= 1 ? String(days) : "<1", days === 1 ? "day of new collection" : "days of new collection");
    li(String(al.length), "market, figure or project change" + (al.length === 1 ? "" : "s") + (al.filter(function (a) { return a.severity === "alert"; }).length ? ", " + al.filter(function (a) { return a.severity === "alert"; }).length + " strong" : ""));
    if (of.length) li(String(of.length), "new verified official figure" + (of.length === 1 ? "" : "s"));
    var w = watch(), names = rows(D.segment_summary).filter(function (r) { return r.geo_level === "district" && w.d.indexOf(String(r.district_id)) >= 0; }).map(function (r) { return r.district; });
    if (names.length) li(String(al.filter(function (a) { return a.district && names.indexOf(a.district) >= 0; }).length), "of them in your watched districts");
    var b = h("button", "btn small ghost", "Go to alerts", box); b.type = "button";
    b.addEventListener("click", function () { S.alerts.days = days > 30 ? "120" : days > 7 ? "30" : "7"; go("alerts"); });
  }

  // ------------------------------------------------------------------ district screener
  // Transparent, rule-based screen: each signal is a percentile rank among the districts that have it, and the score
  // is the plain average of the signals available. It ranks what already happened in registered data; it is not a forecast.
  function monthlyDistrict(emirate, type) {
    var by = {};
    rows(D.sales_monthly).forEach(function (r) {
      if (r.geo_level !== "district" || r.emirate !== emirate || r.property_type !== (type || "all") || r.market_stage !== "all") return;
      if (t(r.month) >= completeMonthCutoff()) return;
      (by[r.district_id] = by[r.district_id] || []).push(r);
    });
    Object.keys(by).forEach(function (k) { by[k].sort(function (a, b) { return a.month < b.month ? -1 : 1; }); });
    return by;
  }
  function window3(list, endMs) {               // the 3 complete months ending at endMs (exclusive), all present
    var out = [];
    for (var k = 3; k >= 1; k--) { var m = monthAdd(endMs, -k), r = list.find(function (x) { return t(x.month) === m; }); if (!r || r.deals == null) return null; out.push(r); }
    return out;
  }
  function momentum(list) {
    var cut = completeMonthCutoff(), a = window3(list, cut), b = window3(list, monthAdd(cut, -3));
    if (!a || !b) return { vol: null, px: null };
    var da = a.reduce(function (s, r) { return s + r.deals; }, 0), db = b.reduce(function (s, r) { return s + r.deals; }, 0);
    var vol = da >= 20 && db >= 20 ? change(da, db) : null;
    var wavg = function (w) { var n = 0, s = 0; w.forEach(function (r) { if (r.median_psf != null) { s += r.median_psf * r.deals; n += r.deals; } }); return n >= 20 ? s / n : null; };
    var pa = wavg(a), pb = wavg(b);
    return { vol: vol, px: pa != null && pb != null ? change(pa, pb) : null, nA: da, nB: db };
  }
  function pctRank(list, key) {                 // 0..100 among rows that have the value
    var have = list.filter(function (r) { return r[key] != null; }).sort(function (a, b) { return a[key] - b[key]; });
    have.forEach(function (r, i) { r[key + "_rank"] = have.length > 1 ? i / (have.length - 1) * 100 : 50; });
  }
  function last24(r) { return t(r.month) >= monthAdd(completeMonthCutoff(), -24); }
  var SIGNALS = [["px", "Price momentum"], ["vol", "Volume momentum"], ["yield", "Gross yield"]];
  PAGES.screener = function (root) {
    var f = S.screener;
    var ph = pageHead(root, "District screener · " + f.emirate + " · " + fmtDate(D.as_of), "Screener", "Every district scored on what registered data shows now: price and volume momentum over the last 3 complete months against the 3 before, and gross rental yield. Star a district to follow it on the Executive summary.");
    filters(root, [
      { key: "emirate", label: "Emirate", options: opt(emirates()) },
      { key: "type", label: "Property type", options: opt(types(f.emirate), "All types") },
      { key: "only", label: "Show", options: [["all", "All districts"], ["watch", "My watchlist"]] }
    ], f, render);
    var by = monthlyDistrict(f.emirate, f.type);
    var list = rows(D.segment_summary).filter(function (r) { return r.geo_level === "district" && r.emirate === f.emirate && r.property_type === f.type; }).map(function (s) {
      var m = momentum(by[s.district_id] || []);
      return { id: String(s.district_id), name: s.district, deals: s.deals_12m, psf: s.median_psf_12m, yoy: s.psf_yoy_pct, yield: s.gross_yield_pct, offplan: s.offplan_share_pct,
               px: m.px, vol: m.vol, nA: m.nA, spark: (by[s.district_id] || []).filter(last24).map(function (r) { return [t(r.month), r.median_psf]; }) };
    });
    list.sort(function (a, b) { return (b.deals || 0) - (a.deals || 0); });   // ties and unscored districts: busiest first
    SIGNALS.forEach(function (sg) { pctRank(list, sg[0]); });
    list.forEach(function (r) {
      var have = SIGNALS.filter(function (sg) { return r[sg[0] + "_rank"] != null; });
      r.nSig = have.length;
      r.score = have.length ? have.reduce(function (s, sg) { return s + r[sg[0] + "_rank"]; }, 0) / have.length : null;
    });
    if (f.only === "watch") list = list.filter(function (r) { return isWatched("d", r.id); });
    var ranked = list.filter(function (r) { return r.score != null; }).sort(function (a, b) { return b.score - a.score; });
    var withSig = SIGNALS.filter(function (sg) { return list.some(function (r) { return r[sg[0]] != null; }); }).map(function (sg) { return sg[1].toLowerCase(); });
    ph.querySelector("h1").textContent = ranked.length
      ? ranked[0].name + " tops the " + f.emirate + " screen" + (ranked[1] ? ", ahead of " + ranked[1].name + (ranked[2] ? " and " + ranked[2].name : "") : "") + "."
      : "Not enough registered history to screen " + f.emirate + " districts yet.";

    // signal leaders: one small exhibit per signal
    var g = h("div", "grid g3", null, root);
    SIGNALS.forEach(function (sg) {
      var k = sg[0], top = list.filter(function (r) { return r[k] != null; }).sort(function (a, b) { return b[k] - a[k]; });
      var fmt = k === "yield" ? function (v) { return pct(v, 2); } : function (v) { return signed(v); };
      var c = card(g, top.length ? sg[1] + ": " + top[0].name + " leads at " + fmt(top[0][k]) : sg[1] + ": not enough data yet",
        { px: "Change in deal-weighted median AED/sqft, last 3 complete months vs the 3 before. Needs 20 deals in each window.",
          vol: "Change in registered deals, last 3 complete months vs the 3 before. Needs 20 deals in each window.",
          yield: "Median annual rent ÷ median ready sale price, last 12 months." }[k], null, sourceText(k === "yield" ? "both" : "sales", f.emirate));
      if (!top.length) { h("div", "chart-empty", k === "yield" ? "Needs registered leases: " + waitText(f.emirate, "yield") + "." : "Needs 6 complete months of district deals in a row. It fills in as data loads.", c); return; }
      var show = top.slice(0, 5).concat(top.length > 7 ? top.slice(-2) : []);
      Charts.hbars(h("div", null, null, c), { items: show.map(function (r, i) { return { label: (i >= 5 ? "… " : "") + r.name, value: r[k], color: r[k] < 0 ? "var(--neg)" : "var(--accent)", strong: i === 0 }; }), fmt: fmt, signed: k !== "yield" });
    });

    var ct = card(root, ranked.length ? "Screen results: " + num(ranked.length) + " of " + num(list.length) + " districts have at least one signal" : "Screen results",
      "Score = average of the percentile ranks of the signals a district has (0 = lowest, 100 = highest among " + f.emirate + " districts). Signals available now: " + (withSig.join(", ") || "none") +
      ". A rule-based ranking of registered data, not a forecast or advice. Trend = median AED/sqft, last 24 months.", null, sourceText("both", f.emirate));
    table(ct, [
      { key: "watch", label: "", render: function (c, r) { star(c, "d", r.id, r.name); }, xGet: function (r) { return isWatched("d", r.id) ? "watched" : ""; }, xLabel: "Watchlist" },
      { key: "name", label: "District" },
      { key: "score", label: "Score", num: true, render: function (c, r) { if (r.score == null) { c.textContent = "no signal yet"; c.className += " na"; return; } var m = h("span", "meter", null, c); h("span", null, null, m).style.width = r.score.toFixed(0) + "%"; h("b", null, r.score.toFixed(0), c); h("span", "basis-tag", " (" + r.nSig + "/3)", c); }, xGet: function (r) { return r.score == null ? null : +r.score.toFixed(1); } },
      { key: "spark", label: "Trend", render: function (c, r) { Charts.spark(h("span", "spark", null, c), r.spark); }, xGet: function () { return null; }, xLabel: "-" },
      { key: "psf", label: "Median AED/sqft", num: true, fmt: function (v) { return num(v); }, nullText: "too few deals" },
      { key: "px", label: "Price momentum", num: true, fmt: function (v) { return signed(v); }, nullText: "needs 6 months" },
      { key: "vol", label: "Volume momentum", num: true, fmt: function (v) { return signed(v); }, nullText: "needs 6 months" },
      { key: "yield", label: "Gross yield", num: true, fmt: function (v) { return pct(v, 2); }, nullText: "awaiting leases" },
      { key: "deals", label: "Deals 12m", num: true, fmt: num },
      { key: "offplan", label: "Off-plan share", num: true, fmt: function (v) { return pct(v, 0); } }
    ], list, { sortKey: "score", exportName: "District screener", emptyText: f.only === "watch" ? "Your watchlist is empty: star districts in the full list." : "No districts with validated data for this selection.",
               onClick: function (r) { S.market.emirate = f.emirate; S.market.district = r.id; S.market._userEmirate = true; go("market"); } });
  };

  function watchlistExhibit(root, emirate) {
    var w = watch(), segs = rows(D.segment_summary).filter(function (r) { return r.geo_level === "district" && r.property_type === "all" && w.d.indexOf(String(r.district_id)) >= 0; });
    var projs = rows(D.projects).filter(function (p) { return w.p.indexOf(String(p.project_id)) >= 0; });
    var c = card(root, segs.length + projs.length ? "Your watchlist: " + (segs.length ? segs.length + " district" + (segs.length > 1 ? "s" : "") : "") + (segs.length && projs.length ? " and " : "") + (projs.length ? projs.length + " project" + (projs.length > 1 ? "s" : "") : "") : "Your watchlist is empty",
      "Star districts on the Screener and projects on Projects to follow them here. Saved in this browser only.", "watchlist", sourceText("both"));
    if (!segs.length && !projs.length) { h("div", "chart-empty", "Nothing starred yet. Open the Screener and tap ☆ next to a district.", c); return; }
    var by = {};
    rows(D.sales_monthly).forEach(function (r) { if (r.geo_level === "district" && r.property_type === "all" && r.market_stage === "all" && t(r.month) < completeMonthCutoff()) (by[r.district_id] = by[r.district_id] || []).push(r); });
    var items = segs.map(function (s) { return { kind: "d", id: String(s.district_id), name: s.district, where: s.emirate, psf: s.median_psf_12m, yoy: s.psf_yoy_pct, deals: s.deals_12m, yield: s.gross_yield_pct,
      spark: (by[s.district_id] || []).sort(function (a, b) { return a.month < b.month ? -1 : 1; }).filter(last24).map(function (r) { return [t(r.month), r.median_psf]; }) }; })
      .concat(projs.map(function (p) { return { kind: "p", id: String(p.project_id), name: p.name, where: (p.district || "") + (p.emirate ? ", " + p.emirate : ""), psf: p.median_psf_12m, yoy: null, deals: p.deals_12m, yield: p.gross_yield_pct,
      spark: rows(D.project_quarterly).filter(function (r) { return r.project_id === p.project_id; }).sort(function (a, b) { return a.quarter < b.quarter ? -1 : 1; }).map(function (r) { return [t(r.quarter), r.median_psf]; }) }; }));
    var gl = h("div", "watch-grid", null, c);
    items.forEach(function (it) {
      var e = h("div", "watch-item", null, gl), top = h("div", "wi-top", null, e);
      star(top, it.kind, it.id, it.name);
      var nm = h("div", "wi-name", null, top); h("b", null, it.name, nm); h("span", "basis-tag", (it.kind === "d" ? "District · " : "Project · ") + it.where, nm);
      Charts.spark(h("div", "spark wide", null, e), it.spark, { w: 220, h: 38 });
      var kv = h("div", "wi-kv", null, e);
      [["AED/sqft", it.psf == null ? "n/a" : num(it.psf)], ["YoY", it.yoy == null ? "n/a" : signed(it.yoy)], ["Deals 12m", it.deals == null ? "n/a" : num(it.deals)], ["Yield", it.yield == null ? "n/a" : pct(it.yield, 1)]]
        .forEach(function (x) { var d = h("div", null, null, kv); h("span", null, x[0], d); h("b", null, x[1], d); });
      e.tabIndex = 0; e.title = "Open " + it.name;
      var open = function () { if (it.kind === "d") { S.market.emirate = segs.find(function (s) { return String(s.district_id) === it.id; }).emirate; S.market.district = it.id; S.market._userEmirate = true; go("market"); } else { S.projects.selected = +it.id; go("projects"); } };
      e.addEventListener("click", open); e.addEventListener("keydown", function (ev) { if (ev.key === "Enter") open(); });
    });
  }

  // ------------------------------------------------------------------ alerts
  var CATS = { market: ["metric_anomaly", "segment_price_move", "segment_volume_move", "segment_supply_move"],
               official: ["new_official_figure", "new_developer_figure", "new_document", "document_changed", "document_removed"],
               projects: ["new_project", "project_status_changed", "handover_date_changed", "completion_progress", "project_price_changed", "units_available_changed", "project_changed"],
               quality: ["schema_drift", "source_failed", "record_revised", "record_disappeared", "reconciliation_gap", "terms_changed", "source_definition_changed"],
               rules: ["new_regulation", "config_version_activated", "config_version_retired"] };
  function catOf(t) { for (var k in CATS) if (CATS[k].indexOf(t) >= 0) return k; return "other"; }
  PAGES.alerts = function (root) {
    var f = S.alerts, A = rows(D.alerts);
    var aph = pageHead(root, "Alerts · " + fmtDate(D.as_of), "Changes detected", "Market moves need both a large change and an unusual one for that series. Strong = alert level.");
    filters(root, [
      { key: "days", label: "Period", options: [["7", "Last 7 days"], ["30", "Last 30 days"], ["120", "Last 120 days"]] },
      { key: "severity", label: "Level", options: [["all", "Notable and strong"], ["alert", "Strong only"]] },
      { key: "cat", label: "Type", options: [["all", "All types"], ["market", "Market moves"], ["official", "Official and company figures"], ["projects", "Projects"], ["quality", "Data quality and sources"], ["rules", "Rules and fees"]] },
      { key: "emirate", label: "Emirate", options: opt(uniq(A.map(function (a) { return a.emirate; }).filter(Boolean)).sort(), "All") },
      { key: "focus", label: "Focus developer only", type: "check" }
    ], f, render);
    var since = t(D.as_of) - (+f.days - 1) * 864e5;
    var list = A.filter(function (a) {
      return Date.parse(a.detected_at) >= since && (f.severity === "all" || a.severity === f.severity) && (f.cat === "all" || catOf(a.event_type) === f.cat) &&
             (f.emirate === "all" || a.emirate === f.emirate) && (!f.focus || a.is_focus);
    }).sort(function (a, b) { return (b.severity === "alert") - (a.severity === "alert") || (a.detected_at < b.detected_at ? 1 : -1); });
    var nS = list.filter(function (a) { return a.severity === "alert"; }).length;
    aph.querySelector("h1").textContent = list.length ? num(list.length) + " change" + (list.length > 1 ? "s" : "") + " detected in the last " + f.days + " days" + (nS ? ", " + num(nS) + " of them strong." : ".") : "No changes match these filters in the last " + f.days + " days.";
    var c = card(root, "Alert log (" + num(list.length) + ")", "Changes the daily job detected, strong first. Thresholds in plan/PILOT-DEFAULTS.md.", null, sourceText("alerts"));
    var cols = alertCols();
    var CAT_LABEL = { market: "Market move", official: "New figure or report", projects: "Project", quality: "Data quality", rules: "Rules and fees", other: "Other" };
    cols.splice(2, 0, { key: "event_type", label: "Type", get: function (r) { return CAT_LABEL[catOf(r.event_type)]; } });
    cols.splice(4, 0, { key: "emirate", label: "Where", get: function (r) { return [r.emirate, r.district].filter(Boolean).join(", ") || null; }, nullText: "system" });
    table(c, cols, list, { exportName: "Alerts", emptyText: "No alerts match these filters." });
  };

  // ------------------------------------------------------------------ sources
  PAGES.sources = function (root) {
    var srcs = rows(D.sources), on = srcs.filter(function (x) { return x.enabled; }).length, dq0 = D.data_quality || {};
    var held = (dq0.rows_in_unvalidated_runs || 0) + (dq0.official_figures_awaiting_verification || 0) + (dq0.developer_figures_awaiting_verification || 0);
    pageHead(root, "Sources and data quality · " + fmtDate(D.as_of), num(on) + " of " + num(srcs.length) + " sources collected automatically" + (held ? "; " + num(held) + " records held back until validated or verified." : "; nothing is waiting for validation."),
      "Only validated registered data and person-verified figures reach this dashboard. This page shows what is collected, what is held back and why.");
    var g = h("div", "grid g2", null, root);
    var cp = card(g, "Background photos", "Freely licensed photos from Wikimedia Commons, shown behind the dashboard for the emirate being viewed.");
    var kp = h("dl", "kv", null, cp);
    Object.keys(BG).forEach(function (em) { h("dt", null, em, kp); var dd = h("dd", null, null, kp); link(BG[em].url, BG[em].title, dd); dd.appendChild(document.createTextNode(" · " + BG[em].author + " · " + BG[em].license)); });
    var c1 = card(g, "Refresh", "The page checks for a newer export every " + REFRESH_MINUTES + " minutes and updates itself; no file needs replacing.");
    var kv = h("dl", "kv", null, c1);
    [["Data as of", fmtDate(D.as_of)], ["Exported", fmtTime(D.generated_at)], ["Latest month with data", D.latest_fact_month ? fmtMonth(D.latest_fact_month) : "none yet"],
     ["Data mode", D.data_mode === "live" ? "Live (validated)" : "DEMO FIGURES, NOT REAL DATA"], ["Data file", MANIFEST ? MANIFEST.sha256.slice(0, 16) + "…" : "n/a"], ["Schema", D.schema_version + " (exporter " + D.exporter_version + ")"]]
      .forEach(function (x) { h("dt", null, x[0], kv); h("dd", null, x[1], kv); });
    h("div", "section-title", "Daily jobs", c1);
    table(c1, [{ key: "job_name", label: "Job" }, { key: "as_of", label: "Day", fmt: fmtDate }, { key: "status", label: "Status" }, { key: "finished_at", label: "Finished", fmt: fmtTime }],
      rows(D.last_jobs), { exportName: "Daily jobs", emptyText: "No daily job has run yet." });
    var c2 = card(g, "What this dashboard shows", "Applied in the database before anything reaches this page (database/dashboard.sql).");
    var ul = h("ul", "policy", null, c2); D.validation_policy.forEach(function (p) { h("li", null, p, ul); });
    h("div", "section-title", "Data quality", c2);
    var dq = D.data_quality, q = h("dl", "kv", null, c2);
    [["Official figures waiting for verification (not shown)", dq.official_figures_awaiting_verification], ["Developer figures waiting for verification (not shown)", dq.developer_figures_awaiting_verification],
     ["Rows in loads not yet validated (not shown)", dq.rows_in_unvalidated_runs], ["Sales excluded by validation rules", dq.sales_excluded_by_validation],
     ["Duplicate sales linked (counted once)", dq.sales_duplicates_linked], ["Open validation issues", dq.open_validation_issues], ["Reconciliation gaps over 2%", dq.reconciliation_gaps_flagged]]
      .forEach(function (x) { h("dt", null, x[0], q); h("dd", null, num(x[1]), q); });

    var c3 = card(root, "Sources", "Tier 1 = official registered data or official publications, 2 = developer, 3 = advertised. Price bases are never mixed.");
    table(c3, [
      { key: "name", label: "Source", render: function (c, r) { link(r.base_url, r.name, c); if (r.terms_url) { c.appendChild(document.createTextNode(" · ")); link(r.terms_url, "terms", c); } }, xLabel: "Source (URL)", xGet: function (r) { return r.name + (r.base_url ? " (" + r.base_url + ")" : ""); } },
      { key: "emirate", label: "Emirate", nullText: "UAE" }, { key: "price_basis", label: "Basis", fmt: label }, { key: "reliability_tier", label: "Tier", num: true },
      { key: "enabled", label: "Collected", get: function (r) { return r.enabled ? "yes" : "no (" + label(r.access_status) + ")"; } },
      { key: "last_validated_load", label: "Last validated load", fmt: fmtTime, nullText: function (r) { return r.enabled ? "not loaded yet" : "not collected"; } },
      { key: "sales_rows", label: "Sales", num: true, fmt: num }, { key: "rent_rows", label: "Leases", num: true, fmt: num },
      { key: "official_rows_verified", label: "Verified figures", num: true, fmt: num },
      { key: "official_rows_unverified", label: "Awaiting verification", num: true, fmt: num }
    ], rows(D.sources), { exportName: "Sources", sortKey: "reliability_tier", desc: false });
    rows(D.sources).filter(function (s) { return s.disclaimer; }).forEach(function (s) { h("p", "note small", s.name + ": " + s.disclaimer, c3); });

    var c4 = card(root, "Government fees used by the calculators", "Approved and in force on " + fmtDate(D.as_of) + ". A fee without an approved row is never used.");
    table(c4, [
      { key: "emirate", label: "Emirate" }, { key: "description", label: "Fee" }, { key: "variant", label: "Applies to", fmt: label },
      { key: "calc_method", label: "Method", fmt: label },
      { key: "rate_pct", label: "Rate", num: true, get: function (r) { return r.rate_pct != null ? r.rate_pct : r.fixed_aed; }, fmt: function (v, r) { return r.rate_pct != null ? r.rate_pct + "%" + (r.fixed_aed ? " + AED " + num(r.fixed_aed) : "") : r.calc_method === "tiered" ? "tiered" : "AED " + num(v); }, nullText: function (r) { return r.calc_method === "tiered" ? "tiered (see fee rules)" : "n/a"; } },
      { key: "effective_from", label: "From", fmt: fmtDate },
      { key: "source_url", label: "Official source", render: function (c, r) { link(r.source_url, r.authority || "source", c); }, xGet: function (r) { return r.source_url; } }
    ], rows(D.gov_fees), { exportName: "Government fees", emptyText: "No approved fees: the calculators cannot run until fees are approved." });
    var c5 = card(root, "Open government data library", "Free official datasets collected automatically, each with its publisher and licence. Kind tells what a figure is: registered record, official statistic, register entry, or a landlord's listed price (not a registered lease). Personal and contact columns are never stored.");
    var cov = rows(D.coverage);
    if (cov.length) {
      h("div", "section-title", "What the sales and lease figures cover", c5);
      table(c5, [{ key: "emirate", label: "Emirate" }, { key: "basis", label: "Data" },
        { key: "first_date", label: "From (last 12 months)", fmt: fmtDate }, { key: "last_date", label: "To", fmt: fmtDate },
        { key: "days_with_data", label: "Days with data", num: true, fmt: num }, { key: "records", label: "Records", num: true, fmt: num },
        { key: "prev_records", label: "Records a year earlier", num: true, fmt: num }, { key: "earliest_date", label: "Earliest loaded", fmt: fmtDate }],
        cov, { exportName: "Coverage" });
    }
    h("div", "section-title", "Datasets", c5);
    table(c5, [
      { key: "title", label: "Dataset", render: function (c, r) { link(r.page_url, r.title, c); }, xLabel: "Dataset (URL)", xGet: function (r) { return r.title + (r.page_url ? " (" + r.page_url + ")" : ""); } },
      { key: "publisher", label: "Publisher" }, { key: "emirate", label: "Emirate" }, { key: "data_kind", label: "Kind", fmt: label },
      { key: "rows_current", label: "Records", num: true, fmt: num },
      { key: "publisher_modified", label: "Publisher's last update", fmt: fmtDate },
      { key: "update_frequency", label: "Frequency" },
      { key: "complete", label: "Status", get: function (r) { return r.complete === false ? "loading in parts (daily limit)" : "complete"; } },
      { key: "last_loaded_at", label: "Loaded", fmt: fmtTime }
    ], rows(D.open_data_library), { exportName: "Open data library", sortKey: "publisher", desc: false,
      emptyText: "No open dataset loaded yet. They are collected by the daily run (Dubai registers within the Data.Dubai daily request limit)." });
    h("p", "note small", "Not collected automatically: Central Bank of the UAE (bot check on its data pages), SCAD and FCSC/Bayanat (their site rules do not allow automated download), Dubai brokers, offices and valuers registers (personal and company data excluded by the Dubai Open Data Licence). Bayut and Property Finder: terms forbid automated collection.", c5);
  };

  // ================================================================== frame
  function header() {
    var syn = D.data_mode !== "live";
    $("#synthetic-banner").hidden = !syn;
    document.title = (syn ? "[DEMO DATA] " : "") + "UAE Real Estate Intelligence: management dashboard";
    var rl = $("#refresh-line"); rl.textContent = "";
    h("span", "mode " + (syn ? "synthetic" : "live"), syn ? "Demo figures, not real" : "Live, validated", rl);
    rl.appendChild(document.createTextNode("Data as of " + fmtDate(D.as_of) + " · exported " + fmtTime(D.generated_at) + " · "));
    var a = h("a", null, "sources", rl); a.href = "#sources";
    var ageH = (Date.now() - Date.parse(D.generated_at)) / 36e5, st = $("#stale-banner");
    st.hidden = ageH < STALE_HOURS;
    st.textContent = "This data was exported " + Math.floor(ageH / 24) + " days ago. The daily update may have stopped: check the System Health page on the installed computer.";
    $("#print-stamp").textContent = (syn ? "DEMO FIGURES, NOT REAL DATA. " : "") + "UAE Real Estate Intelligence · data as of " + fmtDate(D.as_of) + " · exported " + fmtTime(D.generated_at) + " · printed " + fmtTime(new Date().toISOString());
    $("#foot").textContent = "Registered (actual) transactions, official figures, developer-reported figures and advertised prices are kept apart. Missing values are left out and never estimated. " +
      "Financial engine and calculators are independent of the original Ultimate Real Estate Calculator (© Abdulla Alzarooni), which is credited in engine/README.md.";
  }
  // ------------------------------------------------------------------ the story: the pages read as chapters, each with a plain-words guide
  var STORY = [
    { page: "overview", q: "How is the market doing?", guide: "Start here. The big sentence at the top sums up the last 12 months. The cards under it are the main points, and the numbers below are the key figures, each with a small line showing its recent trend." },
    { page: "market", q: "Where are prices heading?", guide: "The line shows the typical price per square foot month by month; the bars show how many homes were sold. Choose an area, property type or period at the top and every chart follows your choice." },
    { page: "screener", q: "Which areas are moving?", guide: "Every district is scored on what actually sold recently: are prices and sales rising or falling, and what rent does a home earn? Sort the table by any column and star the areas you want to follow." },
    { page: "developers", q: "Who is winning the market?", guide: "Aldar compared with other developers: their share of everything sold, their prices against the market, and what they report to investors." },
    { page: "projects", q: "Which projects are selling?", guide: "Every tracked project with its developer, stage and the sales registered in it. Search or filter to find one, and star it to keep an eye on it." },
    { page: "calculators", q: "Is it a good investment?", guide: "Try a purchase: enter a price, rent and loan, and see the costs, the monthly payment, the yield and the return. The heat map shows how the return changes if prices or rents move." },
    { page: "alerts", q: "What changed recently?", guide: "Unusual moves found by the daily check: a big jump in prices or sales, a new official figure, or a source that changed. Strong alerts are the ones worth a look first." },
    { page: "sources", q: "Can I trust these numbers?", guide: "Where every figure comes from, when it was last collected and what is held back. Only registered deals and checked figures reach this dashboard; nothing is estimated." }
  ];
  function guidesOn() { try { return localStorage.getItem("uae-re-guides") !== "off"; } catch (e) { return true; } }
  function storyFrame(root) {
    var i = STORY.findIndex(function (c) { return c.page === PAGE; });
    if (i < 0) return;
    var c = STORY[i], head = root.querySelector(".page-head");
    var g = h("div", "story-guide" + (guidesOn() ? "" : " closed"), null, null);
    var gt = h("div", "sg-top", null, g);
    h("span", "sg-step", "Chapter " + (i + 1) + " of " + STORY.length, gt);
    h("span", "sg-q", c.q, gt);
    var tg = h("button", "sg-toggle", guidesOn() ? "Hide guide" : "How to read this page", gt); tg.type = "button";
    tg.addEventListener("click", function () { try { localStorage.setItem("uae-re-guides", guidesOn() ? "off" : "on"); } catch (e) { /* ignore */ } render(); });
    h("p", "sg-text", c.guide, g);
    var dots = h("div", "sg-dots", null, g);
    STORY.forEach(function (x, k) { var d = h("button", "sg-dot" + (k === i ? " on" : k < i ? " done" : ""), String(k + 1), dots); d.type = "button"; d.title = x.q; d.setAttribute("aria-label", "Chapter " + (k + 1) + ": " + x.q); d.addEventListener("click", function () { go(x.page); }); });
    if (head && head.nextSibling) root.insertBefore(g, head.nextSibling); else root.insertBefore(g, root.firstChild);
    // next and previous chapter at the foot of the page
    var nav = h("nav", "story-nav", null, root); nav.setAttribute("aria-label", "Story chapters");
    [[STORY[i - 1], "prev", "Previous chapter"], [STORY[i + 1], "next", "Next chapter"]].forEach(function (x) {
      if (!x[0]) { h("span", "sn-gap", null, nav); return; }
      var b = h("button", "sn " + x[1], null, nav); b.type = "button";
      h("span", "sn-k", (x[1] === "prev" ? "← " : "") + x[2] + (x[1] === "next" ? " →" : ""), b);
      h("span", "sn-q", x[0].q, b);
      b.addEventListener("click", function () { go(x[0].page); });
    });
  }
  function storyMap(root) {                      // on the Executive summary: the whole story at a glance
    section(root, "Explore the story");
    var m = h("div", "story-map", null, root);
    STORY.forEach(function (c, k) {
      if (!k) return;
      var b = h("button", "sm-card tone-bg-" + ((k - 1) % 4 + 1), null, m); b.type = "button";
      h("span", "sm-n", String(k + 1), b); h("span", "sm-q", c.q, b); h("span", "sm-go", "Open chapter →", b);
      b.addEventListener("click", function () { go(c.page); });
    });
  }
  function render() {
    if (!D) return;
    SHEETS = []; FILTER_TEXT = ""; EXN = 0;
    var root = $("#page"), y = window.scrollY;
    root.textContent = "";
    Array.prototype.forEach.call(document.querySelectorAll(".tabs button"), function (b) { b.setAttribute("aria-selected", b.dataset.page === PAGE ? "true" : "false"); });
    var sel = $(".tabs button[aria-selected='true']"), mc = $("#menu-current");  // the phone menu button names the open page
    if (mc && sel) mc.textContent = sel.textContent;
    try { if (PAGE !== "calculators" && PAGE !== "sources") dateBar(root); PAGES[PAGE](root); storyFrame(root); hideMissing(root); infoButtons(root); panelize(root); pageBackground(); }
    catch (e) { console.error(e); h("div", "warn", "This page could not be drawn: " + e.message, root); }
    window.scrollTo(0, y);
  }
  // no missing information on screen: anything that has no data for this selection is left out, not shown as n/a or
  // "waiting". It is all decided from the data at draw time, so each piece reappears by itself when its data loads.
  var MISSING = /\bn\/a\b|waiting for|awaiting|not loaded|not yet|no registered|no validated|no project has|history still loading|fills in|needs two full years|appears once/i;
  function hideMissing(root) {
    var drop = function (e) { if (e && e.parentNode) e.parentNode.removeChild(e); };
    // key figures with no value, and "waiting" lines under figures that do have one
    Array.prototype.forEach.call(root.querySelectorAll(".tile"), function (t) {
      if (t.querySelector(".v.na")) return drop(t);
      Array.prototype.forEach.call(t.querySelectorAll(".d, .basis"), function (e) { if (MISSING.test(e.textContent)) drop(e); });
    });
    Array.prototype.forEach.call(root.querySelectorAll(".tiles"), function (g) { if (!g.querySelector(".tile")) drop(g); });
    // an equation is shown only when every term in it has a value (each half separately)
    Array.prototype.forEach.call(root.querySelectorAll(".equation"), function (eq) {
      var seg = [], segs = [seg];
      Array.prototype.slice.call(eq.children).forEach(function (c) { if (c.classList.contains("eq-gap")) { seg = [c]; segs.push(seg); } else seg.push(c); });
      segs.forEach(function (sg) { if (sg.some(function (c) { return c.classList.contains("na"); })) sg.forEach(drop); });
      var first = eq.firstElementChild; if (first && first.classList.contains("eq-gap")) drop(first);
      if (!eq.querySelector(".eq-term")) drop(eq);
    });
    // findings that only say something is missing
    Array.prototype.forEach.call(root.querySelectorAll(".messages li"), function (li) { if (MISSING.test(li.textContent)) drop(li); });
    Array.prototype.forEach.call(root.querySelectorAll(".messages"), function (m) { if (!m.querySelector("li")) drop(m); });
    Array.prototype.forEach.call(root.querySelectorAll(".spark-na"), drop);
    // cards whose exhibit is empty (the watchlist keeps its how-to)
    Array.prototype.forEach.call(root.querySelectorAll(".card:not(.watchlist):not(.form)"), function (c) {
      var empty = c.querySelector(".chart-empty, .table-wrap.all-missing");
      var real = c.querySelector(".chart svg:not(.spark-svg), .table-wrap:not(.all-missing), .donut-wrap, table.heat, .kv, .rank, .watch-grid");
      if (empty && !real) drop(c);
    });
    // empty grids and section titles left with nothing under them
    Array.prototype.forEach.call(root.querySelectorAll(".grid"), function (g) { if (!g.children.length) drop(g); });
    Array.prototype.forEach.call(root.querySelectorAll(".section-title"), function (t) {
      var n = t.nextElementSibling; if (!n || n.classList.contains("section-title") || n.classList.contains("story-nav")) drop(t);
    });
  }
  // less reading: notes, sources and long reasons are folded away behind a small (i) button on each card and figure
  function infoButtons(root) {
    Array.prototype.forEach.call(root.querySelectorAll(".card, .tile"), function (c) {
      if (!c.querySelector(":scope > .note, :scope > .ex-source, :scope > .card-head > div > .note, :scope > .basis, :scope > .d")) return;
      c.classList.add("has-info");
      var b = h("button", "info-btn", "i", c); b.type = "button";
      b.setAttribute("aria-label", "Show details"); b.setAttribute("aria-expanded", "false"); b.title = "Details and source";
      b.addEventListener("click", function () { var on = c.classList.toggle("info-open"); b.setAttribute("aria-expanded", on ? "true" : "false"); b.setAttribute("aria-label", on ? "Hide details" : "Show details"); });
    });
  }
  function go(p) { if (!PAGES[p]) p = "overview"; PAGE = p; if (location.hash !== "#" + p) history.replaceState(null, "", "#" + p); render(); window.scrollTo(0, 0); }

  // ------------------------------------------------------------------ data loading and auto refresh
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement("script"); s.src = src + (src.indexOf("?") < 0 ? "?" : "&") + "v=" + Date.now();
      s.onload = function () { s.remove(); res(); }; s.onerror = function () { s.remove(); rej(new Error("could not load " + src)); };
      document.head.appendChild(s);
    });
  }
  function fetchJson(url) {
    return fetch(url + "?v=" + Date.now(), { cache: "no-store", credentials: "same-origin" }).then(function (r) { if (!r.ok) throw new Error(url + " " + r.status); return r.json(); });
  }
  var API = null, D_SHOWN = false;    // set when served by dashboard/api/serve_dashboard.py
  function getManifest() {
    if (location.protocol.indexOf("http") === 0) return fetchJson(API ? API + "/manifest" : "data/manifest.json").catch(function () { return loadScript("data/manifest.js").then(function () { return window.UAE_RE_DASHBOARD_MANIFEST; }); });
    return loadScript("data/manifest.js").then(function () { return window.UAE_RE_DASHBOARD_MANIFEST; });
  }
  function getData() {
    if (location.protocol.indexOf("http") === 0) return fetchJson(API ? API + "/dashboard" : "data/dashboard-data.json").catch(function () { return loadScript("data/dashboard-data.js").then(function () { return window.UAE_RE_DASHBOARD_DATA; }); });
    return loadScript("data/dashboard-data.js").then(function () { return window.UAE_RE_DASHBOARD_DATA; });
  }
  function accept(doc, man) {
    if (!doc || !doc.schema_version) throw new Error("data file missing or unreadable");
    if (doc.schema_version.split(".")[0] !== "1") throw new Error("data schema " + doc.schema_version + " is newer than this page; update the dashboard files");
    D = doc; MANIFEST = man; COLOR_CACHE = null; window.UAE_RE_DASHBOARD_DATA = null;
    var withData = emirates().filter(function (e) { return rows(D.sales_monthly).some(function (r) { return r.emirate === e; }); });
    ["overview", "market", "developers", "screener"].forEach(function (k) {
      if (!S[k]._userEmirate && withData.length && withData.indexOf(S[k].emirate) < 0) S[k].emirate = withData[0];
    });
    var first = !D_SHOWN; D_SHOWN = true;
    noteVisit(); header(); render();
    if (first) maybeWelcome();
  }
  function start() {
    getManifest().catch(function () { return null; }).then(function (man) {
      return getData().then(function (doc) { accept(doc, man); });
    }).catch(function (e) {
      var root = $("#page"); root.textContent = "";
      var w = h("div", "card", null, root); h("h2", null, "No dashboard data yet", w);
      h("p", null, "The page could not load data/dashboard-data.json (" + e.message + "). The daily workflow's dashboard_export step writes it after the database job. See dashboard/README.md.", w);
      $("#refresh-line").textContent = "No data loaded";
    });
    setInterval(function () {
      getManifest().then(function (man) {
        if (man && (!MANIFEST || man.sha256 !== MANIFEST.sha256)) return getData().then(function (doc) { accept(doc, man); toast("Dashboard updated: data as of " + fmtDate(doc.as_of)); });
      }).catch(function () { /* keep the current data; the stale banner covers long outages */ });
    }, REFRESH_MINUTES * 60 * 1000);
  }

  // ------------------------------------------------------------------ "How to use" guide: four plain steps, shown once on the first visit
  var HELP_STEPS = [     // [icon path, a few words]: pictures first, almost no reading
    ["M3 5h18v4H3zM3 11h8v8H3zM13 11h8v8h-8z", "Pick a tab"],
    ["M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z", "Choose Abu Dhabi or Dubai"],
    ["M4 20V10M10 20V4M16 20v-7M22 20H2", "Tap a chart for exact numbers"],
    ["M5 12h14M13 6l6 6-6 6", "Next chapter, or export to Excel / PDF"]
  ];
  function showHelp() {
    if ($(".help-overlay")) return;
    var back = document.activeElement;
    var ov = h("div", "help-overlay", null, document.body);
    var box = h("div", "help-box", null, ov);
    box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.setAttribute("aria-labelledby", "help-title");
    var t = h("h2", null, "How to use", box); t.id = "help-title";
    var ol = h("ol", "help-steps", null, box);
    HELP_STEPS.forEach(function (st, i) {
      var li = h("li", null, null, ol), NS = "http://www.w3.org/2000/svg";
      var ic = h("span", "help-ic", null, li), sv = document.createElementNS(NS, "svg"), pa = document.createElementNS(NS, "path");
      sv.setAttribute("viewBox", "0 0 24 24"); sv.setAttribute("aria-hidden", "true"); pa.setAttribute("d", st[0]); sv.appendChild(pa); ic.appendChild(sv);
      h("span", "help-n", String(i + 1), li); h("b", null, st[1], li);
    });
    var row = h("div", "help-actions", null, box);
    var ok = h("button", "btn primary", "Start", row); ok.type = "button";
    function close() { document.removeEventListener("keydown", key); ov.remove(); try { localStorage.setItem("uae-re-welcome", "seen"); } catch (e) { /* ignore */ } if (back && back.focus) back.focus(); }
    function key(e) { if (e.key === "Escape") close(); else if (e.key === "Tab") { e.preventDefault(); ok.focus(); } }
    ok.addEventListener("click", close);
    ov.addEventListener("click", function (e) { if (e.target === ov) close(); });
    document.addEventListener("keydown", key);
    ok.focus();
  }
  function maybeWelcome() { var seen = null; try { seen = localStorage.getItem("uae-re-welcome"); } catch (e) { seen = "seen"; } if (!seen) showHelp(); }

  // ------------------------------------------------------------------ wiring
  $("#btn-help").addEventListener("click", showHelp);
  // phones: the page list folds into a menu under the brand; picking a page closes it
  function menu(open) { document.body.classList.toggle("menu-open", open); var mb = $("#btn-menu"); if (mb) { mb.setAttribute("aria-expanded", open ? "true" : "false"); mb.setAttribute("aria-label", open ? "Close menu" : "Open menu"); } }
  if ($("#btn-menu")) $("#btn-menu").addEventListener("click", function () { menu(!document.body.classList.contains("menu-open")); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && document.body.classList.contains("menu-open")) menu(false); });
  Array.prototype.forEach.call(document.querySelectorAll(".tabs button"), function (b) { b.addEventListener("click", function () { menu(false); go(b.dataset.page); }); });
  window.addEventListener("hashchange", function () { var p = location.hash.slice(1); if (p !== PAGE && PAGES[p]) go(p); });
  $("#btn-pdf").addEventListener("click", function () { window.print(); });
  $("#btn-xlsx").addEventListener("click", function () {
    if (!D) return;
    var title = $(".tabs button[aria-selected=true]").textContent;
    var name = "UAE-RE-" + PAGE + "-" + D.as_of + (D.data_mode !== "live" ? "-DEMO-NOT-REAL" : "") + ".xlsx";
    XLSX.download(name, [about(title)].concat(SHEETS));
  });
  $("#btn-theme").addEventListener("click", function () {
    var cur = document.documentElement.getAttribute("data-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    var next = cur === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem("uae-re-theme", next); } catch (e) { /* storage may be blocked */ }
    render();
  });
  var th0 = null; try { th0 = localStorage.getItem("uae-re-theme"); } catch (e) { /* ignore */ }
  document.documentElement.setAttribute("data-theme", th0 === "dark" ? "dark" : "light");   // light is the default look
  var resizeT; window.addEventListener("resize", function () { clearTimeout(resizeT); resizeT = setTimeout(render, 200); });
  var meta = document.querySelector('meta[name="uae-re-api"]'); if (meta) API = meta.content;
  PAGE = PAGES[location.hash.slice(1)] ? location.hash.slice(1) : "overview";
  start();
})();
