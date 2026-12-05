/* Token Launch Radar — offline dashboard logic.
   Data comes from data.js (window.TOKEN_RADAR), loaded before this file.
   No network use anywhere. */
(function () {
  "use strict";

  var DATA = window.TOKEN_RADAR || null;
  var DEFAULT_GROWTH_W = 0.8;
  var DEFAULT_MATURITY_S = 0.6;

  // ---------- helpers ----------
  function $(id) { return document.getElementById(id); }

  function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }

  function fmtUsd(v) {
    if (v == null || !isFinite(v)) return "—";
    if (v >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
    if (v >= 1e6) return "$" + (v / 1e6).toFixed(1) + "M";
    if (v >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
    return "$" + Math.round(v);
  }

  function fmtInt(v) {
    return Math.round(v).toLocaleString("en-US");
  }

  function fmtPct(p) {
    if (p == null || !isFinite(p)) return "—";
    return (p > 0 ? "+" : "") + p.toFixed(1) + "%";
  }

  function median(values) {
    if (!values.length) return NaN;
    var s = values.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  function esc(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ---------- state ----------
  var params = new URLSearchParams(window.location.search);
  var state = {
    q: params.get("q") || "",
    category: "",
    chain: "",
    watchlistOnly: params.get("watchlist") === "1",
    minTvl: 0,
    sort: ["implied", "tvl", "growth", "age"].indexOf(params.get("sort") || "") >= 0
      ? params.get("sort")
      : "implied",
    growthW: DEFAULT_GROWTH_W,
    maturityS: DEFAULT_MATURITY_S,
    openSlug: params.get("row") || null
  };

  function sandboxActive() {
    return state.growthW !== DEFAULT_GROWTH_W || state.maturityS !== DEFAULT_MATURITY_S;
  }

  // Recompute implied value with the sandbox weights.
  // growth' = 1 + w * clamp(g, -0.8, 2.0); maturity' = 0.55 + s * min(age, 1460) / 1460.
  // With the defaults (w = 0.8, s = 0.6) this reproduces the board values.
  function sandboxImplied(row) {
    var g = row.change_7d_pct == null ? null : row.change_7d_pct / 100;
    var growth = g == null ? 1 : 1 + state.growthW * clamp(g, -0.8, 2.0);
    var maturity = 0.55 + state.maturityS * Math.min(row.age_days, 1460) / 1460;
    var m = row.multipliers;
    return row.tvl_usd * m.size * m.category * growth * maturity * m.chain;
  }

  function displayImplied(row) {
    return sandboxActive() ? sandboxImplied(row) : row.implied_value_usd;
  }

  // ---------- data ----------
  var rows = DATA ? (DATA.rows_data || []) : [];
  var model = DATA ? (DATA.model || {}) : {};

  // ---------- header / KPIs / methodology ----------
  function renderMeta() {
    if (!DATA) return;
    $("snapshot-date").textContent = DATA.snapshot_date || "—";
    $("total-rows").textContent = fmtInt(DATA.rows || rows.length);
    $("watchlist-rows").textContent = fmtInt(DATA.watchlist_rows || 0);
    $("model-formula").textContent = model.formula || "";
    $("method-formula").textContent = model.formula || "";
    $("method-snapshot-date").textContent = DATA.snapshot_date || "—";

    $("kpi-total").textContent = fmtInt(rows.length);
    $("kpi-watchlist").textContent = fmtInt(rows.filter(function (r) { return r.watchlist; }).length);
    var values = rows.map(function (r) { return r.implied_value_usd; });
    $("kpi-max").textContent = values.length ? fmtUsd(Math.max.apply(null, values)) : "—";
    $("kpi-median").textContent = values.length ? fmtUsd(median(values)) : "—";

    $("desc-size").textContent = model.size_multiple || "";
    $("desc-category").textContent = model.category_multiple || "";
    $("desc-growth").textContent = model.growth_multiplier || "";
    $("desc-maturity").textContent = model.maturity_multiplier || "";
    $("desc-chain").textContent = model.chain_multiplier || "";
    $("cat-global").textContent =
      model.category_multiple_global != null ? Number(model.category_multiple_global).toFixed(4) : "—";
    $("cat-peers").textContent =
      model.category_peers_with_mcap != null ? fmtInt(model.category_peers_with_mcap) : "—";

    var fitted = model.category_multiples_fitted || {};
    var cats = Object.keys(fitted).sort(function (a, b) { return fitted[b] - fitted[a]; });
    $("cat-table-body").innerHTML = cats.map(function (c) {
      return "<tr><td>" + esc(c) + "</td><td class=\"num\">" +
        Number(fitted[c]).toFixed(4) + "</td></tr>";
    }).join("");
  }

  // ---------- filters ----------
  function populateFilters() {
    var cats = [];
    var chains = [];
    rows.forEach(function (r) {
      if (cats.indexOf(r.category) < 0) cats.push(r.category);
      (r.chains || [r.chain]).forEach(function (c) {
        if (chains.indexOf(c) < 0) chains.push(c);
      });
    });
    cats.sort();
    chains.sort();
    $("category").innerHTML = "<option value=\"\">All categories</option>" +
      cats.map(function (c) { return "<option value=\"" + esc(c) + "\">" + esc(c) + "</option>"; }).join("");
    $("chain").innerHTML = "<option value=\"\">All chains</option>" +
      chains.map(function (c) { return "<option value=\"" + esc(c) + "\">" + esc(c) + "</option>"; }).join("");
  }

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    var out = rows.filter(function (r) {
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      if (state.category && r.category !== state.category) return false;
      if (state.chain && (r.chains || [r.chain]).indexOf(state.chain) < 0) return false;
      if (state.watchlistOnly && !r.watchlist) return false;
      if (state.minTvl && r.tvl_usd < state.minTvl) return false;
      return true;
    });
    var key = state.sort;
    out.sort(function (a, b) {
      if (key === "tvl") return b.tvl_usd - a.tvl_usd;
      if (key === "growth") {
        var ga = a.change_7d_pct == null ? -Infinity : a.change_7d_pct;
        var gb = b.change_7d_pct == null ? -Infinity : b.change_7d_pct;
        return gb - ga;
      }
      if (key === "age") return a.age_days - b.age_days;
      return displayImplied(b) - displayImplied(a);
    });
    return out;
  }

  // ---------- table ----------
  function renderTable() {
    var list = filteredRows();
    var body = $("board-body");
    $("result-count").textContent =
      "Showing " + fmtInt(list.length) + " of " + fmtInt(rows.length) + " protocols" +
      (sandboxActive() ? " · sandbox weights applied to implied values" : "");
    if (!list.length) {
      body.innerHTML = "<tr class=\"empty-row\"><td colspan=\"8\">No protocols match the current filters.</td></tr>";
      return;
    }
    var tag = sandboxActive() ? "<span class=\"sandbox-tag\">sandbox</span>" : "";
    body.innerHTML = list.map(function (r) {
      var pct = r.change_7d_pct;
      var pctCls = pct == null ? "" : pct > 0 ? "up" : pct < 0 ? "down" : "";
      var extra = (r.chains && r.chains.length > 1) ? " +" + (r.chains.length - 1) : "";
      return "<tr data-slug=\"" + esc(r.slug) + "\" tabindex=\"0\">" +
        "<td class=\"num\">" + r.rank + "</td>" +
        "<td><div class=\"prot-name\">" + esc(r.name) + "</div>" +
        "<div class=\"prot-slug mono\">" + esc(r.slug) + "</div></td>" +
        "<td>" + esc(r.category) + "</td>" +
        "<td>" + esc(r.chain) + esc(extra) + "</td>" +
        "<td class=\"num\">" + fmtUsd(r.tvl_usd) + "</td>" +
        "<td class=\"num " + pctCls + "\">" + fmtPct(pct) + "</td>" +
        "<td class=\"num\">" + fmtUsd(displayImplied(r)) + tag + "</td>" +
        "<td class=\"center\">" + (r.watchlist
          ? "<span class=\"star\" title=\"Watchlist\">★</span>"
          : "<span class=\"star-off\" title=\"Not on watchlist\">☆</span>") + "</td>" +
        "</tr>";
    }).join("");

    Array.prototype.forEach.call(body.querySelectorAll("tr[data-slug]"), function (tr) {
      tr.addEventListener("click", function () { openDrawer(tr.getAttribute("data-slug")); });
      tr.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDrawer(tr.getAttribute("data-slug")); }
      });
    });
  }

  // ---------- sandbox ----------
  var MULT_MAX = { size: 0.4, category: 1.5, growth: 2.6, maturity: 1.15, chain: 1.12 };

  function renderSandbox() {
    $("growth-weight-val").textContent = state.growthW.toFixed(2);
    $("maturity-spread-val").textContent = state.maturityS.toFixed(2);
    var ranked = rows.slice().sort(function (a, b) { return sandboxImplied(b) - sandboxImplied(a); }).slice(0, 5);
    $("sandbox-top").innerHTML = ranked.map(function (r) {
      return "<li>" + esc(r.name) + " <span class=\"mono\">" + fmtUsd(sandboxImplied(r)) + "</span></li>";
    }).join("");
    renderTable();
  }

  // ---------- drawer ----------
  var MULT_DEFS = [
    { key: "size", label: "Size multiple" },
    { key: "category", label: "Category multiple" },
    { key: "growth", label: "Growth multiplier" },
    { key: "maturity", label: "Maturity multiplier" },
    { key: "chain", label: "Chain multiplier" }
  ];
  var MULT_TEXT = {
    size: "Log-tiered by TVL: a larger protocol earns a smaller multiple (0.40 at $5M down to 0.15 at $100B).",
    category: "Fitted from same-category protocols whose token already trades (median mcap / TVL, clamped 0.30–1.50).",
    growth: "Rewards recent momentum: 1 + 0.8 × 7-day TVL change, clamped to −80%…+200%.",
    maturity: "Rewards listing age: 0.55 rising to 1.15 over up to 1,460 days since listing.",
    chain: "Rewards multi-chain reach: +0.03 per extra chain, capped at 1.12."
  };

  function findRow(slug) {
    for (var i = 0; i < rows.length; i++) if (rows[i].slug === slug) return rows[i];
    return null;
  }

  function openDrawer(slug) {
    var r = findRow(slug);
    if (!r) return;
    var body = $("drawer-body");
    body.innerHTML = "";

    var h = document.createElement("h2");
    h.textContent = r.name;
    body.appendChild(h);

    var site = document.createElement("p");
    site.className = "drawer-site";
    if (r.url) {
      var a = document.createElement("a");
      a.href = r.url;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = r.url;
      site.appendChild(a);
    } else {
      site.textContent = "No official site listed in the snapshot.";
    }
    body.appendChild(site);

    var grid = document.createElement("div");
    grid.className = "stat-grid";
    var stats = [
      ["TVL", fmtUsd(r.tvl_usd)],
      ["7d change", fmtPct(r.change_7d_pct)],
      ["Age", fmtInt(r.age_days) + " days"],
      ["Implied value", fmtUsd(r.implied_value_usd)]
    ];
    stats.forEach(function (s) {
      var cell = document.createElement("div");
      cell.className = "stat";
      var k = document.createElement("div");
      k.className = "k";
      k.textContent = s[0];
      var v = document.createElement("div");
      v.className = "v mono";
      v.textContent = s[1];
      cell.appendChild(k);
      cell.appendChild(v);
      grid.appendChild(cell);
    });
    body.appendChild(grid);

    var mh = document.createElement("h3");
    mh.textContent = "Multiplier breakdown";
    body.appendChild(mh);
    MULT_DEFS.forEach(function (d) {
      var val = r.multipliers[d.key];
      var wrap = document.createElement("div");
      wrap.className = "mult-row";
      var head = document.createElement("div");
      head.className = "mult-head";
      var lab = document.createElement("span");
      lab.textContent = d.label;
      var num = document.createElement("span");
      num.className = "mono";
      num.textContent = "×" + Number(val).toFixed(4);
      head.appendChild(lab);
      head.appendChild(num);
      wrap.appendChild(head);
      var bar = document.createElement("div");
      bar.className = "mbar";
      var fill = document.createElement("div");
      fill.style.width = Math.max(2, Math.min(100, (val / MULT_MAX[d.key]) * 100)) + "%";
      bar.appendChild(fill);
      wrap.appendChild(bar);
      var p = document.createElement("p");
      p.textContent = MULT_TEXT[d.key];
      wrap.appendChild(p);
      body.appendChild(wrap);
    });

    var fh = document.createElement("h3");
    fh.textContent = "Farm plan";
    body.appendChild(fh);
    var ol = document.createElement("ol");
    ol.className = "farm-list";
    (r.farm_steps || []).forEach(function (s) {
      var li = document.createElement("li");
      li.textContent = s;
      ol.appendChild(li);
    });
    body.appendChild(ol);

    var sh = document.createElement("h3");
    sh.textContent = "Signals";
    body.appendChild(sh);
    var ul = document.createElement("ul");
    ul.className = "signal-list";
    (r.signals || []).forEach(function (s) {
      var li = document.createElement("li");
      li.textContent = s;
      ul.appendChild(li);
    });
    body.appendChild(ul);

    var dis = document.createElement("p");
    dis.className = "disclaimer";
    dis.textContent = "Implied values are model estimates, not predictions and not financial advice.";
    body.appendChild(dis);

    $("drawer").hidden = false;
    $("overlay").hidden = false;
    try {
      var u = new URL(window.location.href);
      u.searchParams.set("row", slug);
      window.history.replaceState(null, "", u.toString());
    } catch (e) { /* file:// or old engine: ignore */ }
  }

  function closeDrawer() {
    $("drawer").hidden = true;
    $("overlay").hidden = true;
    try {
      var u = new URL(window.location.href);
      u.searchParams.delete("row");
      window.history.replaceState(null, "", u.toString());
    } catch (e) { /* ignore */ }
  }

  // ---------- wire up ----------
  function init() {
    if (!DATA) {
      $("board-body").innerHTML = "<tr class=\"empty-row\"><td colspan=\"8\">data.js failed to load — open index.html together with data.js from the same folder.</td></tr>";
      return;
    }
    renderMeta();
    populateFilters();

    $("q").value = state.q;
    $("watchlist-only").checked = state.watchlistOnly;
    $("sort").value = state.sort;

    $("q").addEventListener("input", function () { state.q = $("q").value; renderTable(); });
    $("category").addEventListener("change", function () { state.category = $("category").value; renderTable(); });
    $("chain").addEventListener("change", function () { state.chain = $("chain").value; renderTable(); });
    $("watchlist-only").addEventListener("change", function () { state.watchlistOnly = $("watchlist-only").checked; renderTable(); });
    $("min-tvl").addEventListener("change", function () { state.minTvl = Number($("min-tvl").value); renderTable(); });
    $("sort").addEventListener("change", function () { state.sort = $("sort").value; renderTable(); });

    $("growth-weight").addEventListener("input", function () {
      state.growthW = Number($("growth-weight").value);
      renderSandbox();
    });
    $("maturity-spread").addEventListener("input", function () {
      state.maturityS = Number($("maturity-spread").value);
      renderSandbox();
    });
    $("sandbox-reset").addEventListener("click", function () {
      state.growthW = DEFAULT_GROWTH_W;
      state.maturityS = DEFAULT_MATURITY_S;
      $("growth-weight").value = String(DEFAULT_GROWTH_W);
      $("maturity-spread").value = String(DEFAULT_MATURITY_S);
      renderSandbox();
    });

    $("drawer-close").addEventListener("click", closeDrawer);
    $("overlay").addEventListener("click", closeDrawer);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeDrawer();
    });

    renderSandbox();
    if (state.openSlug) openDrawer(state.openSlug);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
