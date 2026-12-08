/* FATHOM — Pre-Token Launch Radar: offline dashboard logic.
   Data comes from data.js (window.TOKEN_RADAR), loaded before this file.
   No network use anywhere. */
(function () {
  "use strict";

  var DATA = window.TOKEN_RADAR || null;
  var rows = DATA ? (DATA.rows_data || []) : [];
  var model = DATA ? (DATA.model || {}) : {};
  var scenario = model.farm_scenario || {
    id: "F-1", poolShare: 0.05, crowdShareOfTvl: 0.03, actions: 10,
    hours: 1.5, hourlyUsd: 15, worthItMinUsd: 40
  };
  var DEFAULT_POOL = scenario.poolShare * 100;
  var DEFAULT_HOURLY = scenario.hourlyUsd;

  // ---------- helpers ----------
  function $(id) { return document.getElementById(id); }

  function fmtUsd(v) {
    if (v == null || !isFinite(v)) return "—";
    if (Math.abs(v) >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
    if (Math.abs(v) >= 1e6) return "$" + (v / 1e6).toFixed(1) + "M";
    if (Math.abs(v) >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
    return "$" + Math.round(v);
  }

  function fmtSigned(v) {
    if (v == null || !isFinite(v)) return "—";
    return (v < 0 ? "-$" : "$") + Math.abs(v).toFixed(2);
  }

  function fmtInt(v) { return Math.round(v).toLocaleString("en-US"); }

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
    verdict: "",
    watchlistOnly: params.get("watchlist") === "1",
    minTvl: 0,
    sort: ["implied", "launch", "odds", "tvl", "net", "growth", "age"].indexOf(params.get("sort") || "") >= 0
      ? params.get("sort")
      : "implied",
    pool: DEFAULT_POOL,
    hourly: DEFAULT_HOURLY,
    openSlug: params.get("row") || null,
    shot: params.get("shot") || ""
  };

  function sandboxActive() {
    return state.pool !== DEFAULT_POOL || state.hourly !== DEFAULT_HOURLY;
  }

  // The farm verdict arithmetic, identical to the board's: a pro-rata
  // share of the assumed launch pool, minus gas and time. The sliders
  // re-price the pool share and the hourly rate; everything else stays
  // as scenario F-1 states it.
  function verdictFor(r) {
    var v = r.farm_verdict;
    var gross = (state.pool / 100) * r.implied_value_usd *
      v.principal_usd / (v.principal_usd + v.crowd_usd);
    var cost = v.gas_cost_usd + scenario.hours * state.hourly;
    var net = gross - cost;
    var verdict = net >= scenario.worthItMinUsd ? "WORTH IT" : net >= 0 ? "MARGINAL" : "SKIP";
    return { gross: gross, cost: cost, net: net, perHour: net / scenario.hours, verdict: verdict };
  }

  function chipClass(verdict) {
    return verdict === "WORTH IT" ? "chip chip-worth" : verdict === "MARGINAL" ? "chip chip-marginal" : "chip chip-skip";
  }

  // ---------- header / KPIs / baked sections ----------
  function renderMeta() {
    if (!DATA) return;
    $("snapshot-date").textContent = DATA.snapshot_date || "—";
    $("total-rows").textContent = fmtInt(DATA.rows || rows.length);
    $("watchlist-rows").textContent = fmtInt(DATA.watchlist_rows || 0);
    $("model-formula").textContent = model.formula || "";
    $("method-formula").textContent = model.formula || "";
    $("method-snapshot-date").textContent = DATA.snapshot_date || "—";
    if (DATA.ledger) $("ledger-total").textContent = fmtInt(DATA.ledger.total);
    $("sandbox-scenario").textContent = scenario.id || "F-1";

    $("kpi-total").textContent = fmtInt(rows.length);
    var totalEv = rows.reduce(function (s, r) { return s + r.implied_value_usd; }, 0);
    $("kpi-ev").textContent = fmtUsd(totalEv);
    var odds = rows.map(function (r) { return r.launch_odds; });
    $("kpi-odds").textContent = rows.length ? Math.round(median(odds) * 100) + "%" : "—";
    $("kpi-worth").textContent = fmtInt(
      rows.filter(function (r) { return r.farm_verdict.verdict === "WORTH IT"; }).length
    );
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
      if (state.verdict && verdictFor(r).verdict !== state.verdict) return false;
      if (state.watchlistOnly && !r.watchlist) return false;
      if (state.minTvl && r.tvl_usd < state.minTvl) return false;
      return true;
    });
    var key = state.sort;
    out.sort(function (a, b) {
      if (key === "tvl") return b.tvl_usd - a.tvl_usd;
      if (key === "launch") return b.launch_value_usd - a.launch_value_usd;
      if (key === "odds") return b.launch_odds - a.launch_odds;
      if (key === "net") return verdictFor(b).net - verdictFor(a).net;
      if (key === "growth") {
        var ga = a.change_7d_pct == null ? -Infinity : a.change_7d_pct;
        var gb = b.change_7d_pct == null ? -Infinity : b.change_7d_pct;
        return gb - ga;
      }
      if (key === "age") return a.age_days - b.age_days;
      return b.implied_value_usd - a.implied_value_usd;
    });
    return out;
  }

  // ---------- table ----------
  function renderTable() {
    var list = filteredRows();
    var body = $("board-body");
    $("result-count").textContent =
      "Showing " + fmtInt(list.length) + " of " + fmtInt(rows.length) + " protocols" +
      (sandboxActive() ? " · sandbox scenario applied to farm verdicts" : "");
    if (!list.length) {
      body.innerHTML = "<tr class=\"empty-row\"><td colspan=\"9\">No protocols match the current filters.</td></tr>";
      return;
    }
    body.innerHTML = list.map(function (r) {
      var vf = verdictFor(r);
      return "<tr data-slug=\"" + esc(r.slug) + "\" tabindex=\"0\">" +
        "<td class=\"num\">" + r.rank + "</td>" +
        "<td><div class=\"prot-name\">" + esc(r.name) +
        (r.watchlist ? " <span class=\"star\" title=\"On the snapshot watchlist\">★</span>" : "") +
        "</div><div class=\"prot-slug mono\">" + esc(r.slug) + "</div></td>" +
        "<td>" + esc(r.category) + "</td>" +
        "<td class=\"num\">" + fmtUsd(r.tvl_usd) + "</td>" +
        "<td class=\"num\">" + fmtUsd(r.launch_value_usd) + "</td>" +
        "<td class=\"num\">" + Math.round(r.launch_odds * 100) + "%</td>" +
        "<td class=\"num\">" + fmtUsd(r.implied_value_usd) + "</td>" +
        "<td class=\"num range\">#" + r.rank_range[0] + "–#" + r.rank_range[1] + "</td>" +
        "<td class=\"center\"><span class=\"" + chipClass(vf.verdict) + "\">" + vf.verdict + "</span>" +
        "<div class=\"range\">" + fmtSigned(vf.net) + " net</div></td>" +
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
  function renderSandbox() {
    $("pool-share-val").textContent = state.pool.toFixed(1) + "%";
    $("hourly-rate-val").textContent = "$" + state.hourly + "/h";
    var counts = { "WORTH IT": 0, "MARGINAL": 0, "SKIP": 0 };
    var nets = rows.map(function (r) {
      var vf = verdictFor(r);
      counts[vf.verdict]++;
      return { r: r, vf: vf };
    });
    $("verdict-counts").textContent =
      "Under this scenario: " + counts["WORTH IT"] + " WORTH IT · " + counts.MARGINAL +
      " MARGINAL · " + counts.SKIP + " SKIP of " + rows.length + " rows";
    nets.sort(function (a, b) { return b.vf.net - a.vf.net; });
    $("sandbox-top").innerHTML = nets.slice(0, 5).map(function (e) {
      return "<li>" + esc(e.r.name) + " <span class=\"mono\">" + fmtSigned(e.vf.net) +
        " net · " + fmtSigned(e.vf.perHour) + "/h</span></li>";
    }).join("");
    renderTable();
  }

  // ---------- drawer ----------
  function findRow(slug) {
    for (var i = 0; i < rows.length; i++) if (rows[i].slug === slug) return rows[i];
    return null;
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function curvePlotSvg(r) {
    var plot = DATA.curve_plot || { peers: [], line: [] };
    var W = 400, H = 230, PADL = 8, PADR = 8, PADT = 10, PADB = 18;
    var xs = [], ys = [];
    plot.line.forEach(function (p) { xs.push(p[0]); ys.push(p[1]); });
    plot.peers.forEach(function (p) { xs.push(p[0]); ys.push(p[1]); });
    var cx = Math.log(r.tvl_usd), cy = Math.log(Math.max(1, r.launch_value_usd));
    xs.push(cx); ys.push(cy);
    if (!xs.length) return "";
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    function X(x) { return PADL + (x - x0) / (x1 - x0) * (W - PADL - PADR); }
    function Y(y) { return H - PADB - (y - y0) / (y1 - y0) * (H - PADT - PADB); }
    var s = "<svg viewBox=\"0 0 " + W + " " + H + "\" role=\"img\" aria-label=\"Size curve plot\">";
    s += "<line x1=\"" + PADL + "\" y1=\"" + (H - PADB) + "\" x2=\"" + (W - PADR) + "\" y2=\"" + (H - PADB) + "\" stroke=\"#14586b\" stroke-width=\"1\"/>";
    s += "<line x1=\"" + PADL + "\" y1=\"" + PADT + "\" x2=\"" + PADL + "\" y2=\"" + (H - PADB) + "\" stroke=\"#14586b\" stroke-width=\"1\"/>";
    plot.peers.forEach(function (p) {
      s += "<circle cx=\"" + X(p[0]).toFixed(1) + "\" cy=\"" + Y(p[1]).toFixed(1) + "\" r=\"2\" fill=\"#8fb8ad\" opacity=\"0.55\"/>";
    });
    var d = plot.line.map(function (p, i) {
      return (i === 0 ? "M" : "L") + X(p[0]).toFixed(1) + " " + Y(p[1]).toFixed(1);
    }).join(" ");
    s += "<path d=\"" + d + "\" fill=\"none\" stroke=\"#2fe6c8\" stroke-width=\"2\"/>";
    s += "<circle cx=\"" + X(cx).toFixed(1) + "\" cy=\"" + Y(cy).toFixed(1) + "\" r=\"5\" fill=\"#ffb454\" stroke=\"#03222d\" stroke-width=\"2\"/>";
    s += "<text x=\"" + PADL + "\" y=\"" + (H - 4) + "\" fill=\"#8fb8ad\" font-size=\"9\">TVL " + fmtUsd(Math.exp(x0)) + "</text>";
    s += "<text x=\"" + (W - PADR) + "\" y=\"" + (H - 4) + "\" fill=\"#8fb8ad\" font-size=\"9\" text-anchor=\"end\">" + fmtUsd(Math.exp(x1)) + "</text>";
    s += "<text x=\"" + (PADL + 3) + "\" y=\"" + (PADT + 6) + "\" fill=\"#8fb8ad\" font-size=\"9\">value " + fmtUsd(Math.exp(y1)) + "</text>";
    s += "</svg>";
    return s;
  }

  function openDrawer(slug) {
    var r = findRow(slug);
    if (!r) return;
    var body = $("drawer-body");
    body.innerHTML = "";

    body.appendChild(el("h2", null, r.name));
    var site = el("p", "drawer-site");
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

    var grid = el("div", "stat-grid");
    [
      ["TVL", fmtUsd(r.tvl_usd)],
      ["7d change", fmtPct(r.change_7d_pct)],
      ["Age", fmtInt(r.age_days) + " days"],
      ["Board rank", "#" + r.rank + " (range #" + r.rank_range[0] + "–#" + r.rank_range[1] + ")"]
    ].forEach(function (s) {
      var cell = el("div", "stat");
      cell.appendChild(el("div", "k", s[0]));
      cell.appendChild(el("div", "v mono", s[1]));
      grid.appendChild(cell);
    });
    body.appendChild(grid);

    body.appendChild(el("h3", null, "Where the expected value comes from"));
    var decomp = el("div", "decomp");
    function drow(label, value, total) {
      var row = el("div", "decomp-row" + (total ? " total" : ""));
      row.appendChild(el("span", null, label));
      row.appendChild(el("span", "mono", value));
      decomp.appendChild(row);
    }
    drow("Size curve at this TVL", fmtUsd(r.decomposition.curve_value_usd));
    if (r.decomposition.terms && r.decomposition.terms.length) {
      r.decomposition.terms.forEach(function (t) {
        drow("× " + t.term + " term (admitted)", "×" + Number(t.factor).toFixed(2));
      });
    } else {
      drow("Admitted adjustment terms", "none — every candidate term failed the dual held-out test");
    }
    drow("= Launch value", fmtUsd(r.launch_value_usd));
    drow("× Launch odds", Math.round(r.launch_odds * 100) + "%");
    drow("= Expected value (board figure)", fmtUsd(r.implied_value_usd), true);
    body.appendChild(decomp);
    var band = el("p", "plot-caption",
      "P25–P75 band on the expected value: " + fmtUsd(r.value_band_usd[0]) + " – " +
      fmtUsd(r.value_band_usd[1]) + ". The band's measured coverage on held-out peers is printed in the validation section.");
    body.appendChild(band);

    body.appendChild(el("h3", null, "On the size curve"));
    var plotBox = el("div", "plot-box");
    plotBox.innerHTML = curvePlotSvg(r);
    body.appendChild(plotBox);
    body.appendChild(el("p", "plot-caption",
      "Dots: the snapshot's priced peers (TVL vs actual market cap, log–log). Line: the fitted " +
      (model.curve ? model.curve.kind : "") + " size curve. Amber dot: this protocol's launch value."));

    body.appendChild(el("h3", null, "Launch odds — the cohort record"));
    var od = r.odds_detail || {};
    var oddsText = "Age bucket " + (od.bucket || "—") + " tokenises at " +
      Math.round((od.bucket_rate || 0) * 100) + "%.";
    if (od.cell_rate != null) {
      oddsText += " The " + r.category + " cell inside that bucket (n=" + od.cell_n +
        ") runs at " + Math.round(od.cell_rate * 100) + "% after shrinkage, and that is the rate used.";
    } else {
      oddsText += " No " + r.category + " cell of 12+ protocols exists in that bucket, so the bucket rate is used.";
    }
    body.appendChild(el("p", null, oddsText));

    body.appendChild(el("h3", null, "Farm verdict"));
    var vf = verdictFor(r);
    var v = r.farm_verdict;
    var box = el("div", "verdict-box");
    var chip = el("span", chipClass(vf.verdict), vf.verdict);
    var head = el("p");
    head.appendChild(chip);
    head.appendChild(document.createTextNode(
      " under " + (sandboxActive() ? "your sandbox scenario" : "scenario " + scenario.id)));
    box.appendChild(head);
    box.appendChild(el("p", null,
      "Position " + fmtUsd(v.principal_usd) + " against " + fmtUsd(v.crowd_usd) +
      " of competing farm capital (" + Math.round(scenario.crowdShareOfTvl * 100) + "% of TVL)."));
    box.appendChild(el("p", null,
      "Expected share of the pool: " + fmtSigned(vf.gross) + " · gas " + fmtSigned(v.gas_cost_usd) +
      " · time " + fmtSigned(scenario.hours * state.hourly) + " (" + scenario.hours + " h at $" + state.hourly + "/h)."));
    box.appendChild(el("p", null,
      "Net " + fmtSigned(vf.net) + " · " + fmtSigned(vf.perHour) + "/h."));
    body.appendChild(box);

    body.appendChild(el("h3", null, "Farm plan"));
    var ol = el("ol", "farm-list");
    (r.farm_steps || []).forEach(function (s) {
      ol.appendChild(el("li", null, s));
    });
    body.appendChild(ol);

    body.appendChild(el("h3", null, "Signals — the model's readings"));
    var ul = el("ul", "signal-list");
    (r.signals || []).forEach(function (s) {
      ul.appendChild(el("li", null, s));
    });
    body.appendChild(ul);

    body.appendChild(el("p", "disclaimer",
      "Values and odds are model estimates fitted on one snapshot, not predictions and not financial advice."));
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

  // ---------- CSV export ----------
  function exportCsv() {
    var lines = ["rank,slug,name,category,tvl_usd,launch_value_usd,launch_odds,expected_value_usd,rank_range,farm_verdict,farm_net_usd"];
    rows.forEach(function (r) {
      var vf = verdictFor(r);
      function q(s) { return "\"" + String(s).replace(/"/g, "\"\"") + "\""; }
      lines.push([r.rank, r.slug, q(r.name), q(r.category), r.tvl_usd, r.launch_value_usd,
        r.launch_odds, r.implied_value_usd, r.rank_range[0] + "-" + r.rank_range[1],
        vf.verdict, vf.net.toFixed(2)].join(","));
    });
    var blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "fathom-board.csv";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }

  // ---------- wire up ----------
  function init() {
    if (!DATA) {
      $("board-body").innerHTML = "<tr class=\"empty-row\"><td colspan=\"9\">data.js failed to load — open index.html together with data.js from the same folder.</td></tr>";
      return;
    }
    renderMeta();
    populateFilters();

    $("q").value = state.q;
    $("watchlist-only").checked = state.watchlistOnly;
    $("sort").value = state.sort;
    $("pool-share").value = String(state.pool);
    $("hourly-rate").value = String(state.hourly);

    $("q").addEventListener("input", function () { state.q = $("q").value; renderTable(); });
    $("category").addEventListener("change", function () { state.category = $("category").value; renderTable(); });
    $("chain").addEventListener("change", function () { state.chain = $("chain").value; renderTable(); });
    $("verdict").addEventListener("change", function () { state.verdict = $("verdict").value; renderTable(); });
    $("watchlist-only").addEventListener("change", function () { state.watchlistOnly = $("watchlist-only").checked; renderTable(); });
    $("min-tvl").addEventListener("change", function () { state.minTvl = Number($("min-tvl").value); renderTable(); });
    $("sort").addEventListener("change", function () { state.sort = $("sort").value; renderTable(); });
    $("export-csv").addEventListener("click", exportCsv);

    $("pool-share").addEventListener("input", function () {
      state.pool = Number($("pool-share").value);
      renderSandbox();
    });
    $("hourly-rate").addEventListener("input", function () {
      state.hourly = Number($("hourly-rate").value);
      renderSandbox();
    });
    $("sandbox-reset").addEventListener("click", function () {
      state.pool = DEFAULT_POOL;
      state.hourly = DEFAULT_HOURLY;
      $("pool-share").value = String(DEFAULT_POOL);
      $("hourly-rate").value = String(DEFAULT_HOURLY);
      renderSandbox();
    });

    $("drawer-close").addEventListener("click", closeDrawer);
    $("overlay").addEventListener("click", closeDrawer);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeDrawer();
    });

    renderSandbox();
    if (state.openSlug) openDrawer(state.openSlug);
    if (state.shot) {
      // Screenshot mode: bring the named section to the top of the page
      // so a viewport capture shows it, without depending on scroll
      // timing in headless captures.
      var target = $(state.shot);
      var wrap = target ? target.parentNode : null;
      if (target && wrap) {
        wrap.insertBefore(target, wrap.children[1] || null);
        window.scrollTo(0, 0);
      }
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
