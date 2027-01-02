/* UAE RE Intelligence dashboard: financial calculators (pure functions, no page code).
 *
 * Same formulas as the independent engine (engine/spec/formulas.md); dashboard/tests/test_dashboard.py checks
 * them against the Python engine on random cases. Nothing here is taken from, or calls, the original calculator.
 *   F-FIN-01 level payment, F-FIN-03 balance after k payments, F-COST-01..08 purchase and exit costs,
 *   F-RENT-02 service charge (+VAT), F-MKT net yield on all-in cost, R-LTV-01 / R-LTV-02 loan caps.
 * Government fees are NEVER written here: every fee comes from the exported cfg.gov_fee rows (approved,
 * in force on the data date, with their official source). A fee with no approved row is listed as
 * "not included" rather than guessed. Market assumptions (agency %, bank fees, growth, vacancy) are inputs.
 */
(function (root) {
  "use strict";

  function feeAmount(row, base, vatRate) {             // = fin_engine.govfees.fee_amount
    var m = row.calc_method, rate = (row.rate_pct || 0) / 100, fixed = row.fixed_aed || 0, amt;
    if (m === "pct_of_price" || m === "pct_of_loan") amt = base * rate;
    else if (m === "fixed_aed") amt = fixed;
    else if (m === "pct_plus_fixed") {
      var part = base * rate;
      if (row.max_aed != null) part = Math.min(part, row.max_aed);
      amt = part + fixed;
    } else if (m === "tiered") {
      amt = null;
      for (var i = 0; i < row.tiers.length; i++) {
        var t = row.tiers[i];
        var hit = ("below" in t && base < t.below) ||
                  ("from" in t && base >= t.from && base < ("below" in t ? t.below : Infinity));
        if (hit) { amt = ("fixed_aed" in t) ? +t.fixed_aed : base * t.rate_pct / 100; break; }
      }
      if (amt === null) throw new Error("no tier for " + base + " in " + row.fee_code);
    } else throw new Error("unsupported calc_method " + m);
    if (m !== "pct_plus_fixed" && row.max_aed != null) amt = Math.min(amt, row.max_aed);
    if (row.min_aed != null) amt = Math.max(amt, row.min_aed);
    return row.vat_applies ? amt * (1 + vatRate) : amt;
  }

  function buyerShareOf(row, buyerShare) {             // = fin_engine.govfees.buyer_share_of
    return row.payer === "split" ? buyerShare : 1.0;
  }

  function payment(principal, monthlyRate, months) {  // F-FIN-01
    if (!principal) return 0;
    return monthlyRate ? principal * monthlyRate / (1 - Math.pow(1 + monthlyRate, -months)) : principal / months;
  }

  function balanceAfter(principal, monthlyRate, pay, months) {   // F-FIN-03
    if (monthlyRate) return principal * Math.pow(1 + monthlyRate, months) - pay * (Math.pow(1 + monthlyRate, months) - 1) / monthlyRate;
    return principal - pay * months;
  }

  function serviceCharge(ratePsf, size, vat) {         // F-RENT-02 (total size; balcony split not asked here)
    return ratePsf * size * (1 + vat);
  }

  // ---- fee table access -------------------------------------------------------------------------------
  function FeeBook(rows, rules) {
    this.rows = rows || [];
    this.rules = rules || [];
  }
  FeeBook.prototype.find = function (code, emirate, variant) {
    for (var i = 0; i < this.rows.length; i++) {
      var r = this.rows[i];
      if (r.fee_code === code && r.emirate === emirate && r.variant === (variant || "default")) return r;
    }
    return null;
  };
  FeeBook.prototype.vat = function () {
    var r = this.find("VAT", "UAE", "default");
    return r ? r.rate_pct / 100 : null;
  };
  FeeBook.prototype.rule = function (code) {
    for (var i = 0; i < this.rules.length; i++) if (this.rules[i].rule_code === code) return this.rules[i];
    return null;
  };

  // Which approved fee rows apply (engine/params/fee_code_map.yaml, plus the mortgage rows)
  var PURCHASE_FEES = {
    "Abu Dhabi": { ready: [["TRANSFER_FEE", "default"], ["E_SERVICES_FEE", "ready"]],
                   off_plan: [["TRANSFER_FEE", "off_plan"], ["OFFPLAN_REG_ADMIN", "off_plan"]] },
    "Dubai":     { ready: [["TRANSFER_FEE", "default"], ["TRUSTEE_FEE", "ready"], ["TITLE_DEED_FEE", "ready"]],
                   off_plan: [["TRANSFER_FEE", "off_plan"], ["OQOOD_FEE", "off_plan"]] }
  };
  var MORTGAGE_FEES = {
    "Abu Dhabi": function (cls) { return [["MORTGAGE_REG_FEE", cls === "housing_loan" ? "housing_loan" : "general"], ["MORTGAGE_REG_ESERVICE", "default"]]; },
    "Dubai":     function () { return [["MORTGAGE_REG_FEE", "default"], ["MORTGAGE_TRUSTEE_FEE", "default"]]; }
  };
  var EXIT_FEES = { settle: ["EARLY_SETTLEMENT_FEE", "UAE", "default"],
                    release: { "Abu Dhabi": ["MORTGAGE_RELEASE_FEE", "default"], "Dubai": ["MORTGAGE_RELEASE_FEE", "default"] } };

  function line(label, amount, basis, row, note) {
    return { label: label, amount: amount, basis: basis, source_url: row ? row.source_url : null,
             authority: row ? row.authority : null, note: note || null };
  }

  /** Maximum loan-to-value under the active MORTGAGE_LTV_CAPS rule (R-LTV-01, R-LTV-02). */
  function ltvCap(book, o) {
    var rule = book.rule("MORTGAGE_LTV_CAPS");
    if (!rule) return { cap: null, note: "No approved loan-to-value rule; no cap checked." };
    var p = rule.params, cap;
    if (o.stage === "off_plan") cap = p.off_plan;
    else if (o.home === "second_home") cap = p.second_home[o.buyer];
    else { var pair = p.first_home[o.buyer]; cap = o.price <= p.threshold_aed ? pair[0] : pair[1]; }
    return { cap: cap, note: "CBUAE cap " + Math.round(cap * 100) + "% (" + rule.rule_code + " v" + rule.version + ")",
             source_url: rule.source_url, max_term_years: p.max_term_years };
  }

  /** Purchase: government fees from approved rows, your own market assumptions, mortgage and cash needed. */
  function purchase(book, o) {
    var vat = book.vat(), lines = [], missing = [];
    if (vat === null) return { error: "VAT rate is not approved in the fee table, so costs cannot be calculated." };
    var share = o.buyerShare;
    if (share == null) { var rr = book.rule("TRANSFER_FEE_ALLOCATION"); share = rr ? rr.params.buyer_share : 1.0; }
    var spec = (PURCHASE_FEES[o.emirate] || {})[o.stage] || [];
    spec.forEach(function (s) {
      var r = book.find(s[0], o.emirate, s[1]);
      if (!r) { missing.push(s[0] + " (" + s[1] + ")"); lines.push(line(s[0].replace(/_/g, " ").toLowerCase(), null, "not included: no approved fee", null)); return; }
      var amt = feeAmount(r, o.price, vat) * buyerShareOf(r, share);
      lines.push(line(r.description, amt, "official fee", r, r.payer === "split" ? "buyer share " + Math.round(share * 100) + "%" : null));
    });
    if (o.agencyPct) lines.push(line("Buyer's agency " + o.agencyPct + "% + VAT", o.price * o.agencyPct / 100 * (1 + vat), "your assumption", null));
    var loan = Math.max(0, o.price * (o.ltv || 0));
    var cap = ltvCap(book, o), mort = [];
    if (loan > 0) {
      (MORTGAGE_FEES[o.emirate] ? MORTGAGE_FEES[o.emirate](o.mortgageClass) : []).forEach(function (s) {
        var r = book.find(s[0], o.emirate, s[1]);
        if (!r) { missing.push(s[0] + " (" + s[1] + ")"); mort.push(line(s[0].replace(/_/g, " ").toLowerCase(), null, "not included: no approved fee", null)); return; }
        mort.push(line(r.description, feeAmount(r, loan, vat), "official fee", r));
      });
      if (o.bankProcessingPct) mort.push(line("Bank processing " + o.bankProcessingPct + "% + VAT", loan * o.bankProcessingPct / 100 * (1 + vat), "your assumption", null));
      if (o.bankOtherFees) mort.push(line("Valuation and other bank fees", +o.bankOtherFees, "your assumption", null));
    }
    var sum = function (a) { return a.reduce(function (t, l) { return t + (l.amount || 0); }, 0); };
    var buyFees = sum(lines), mortFees = sum(mort);
    var r = (o.ratePct || 0) / 100 / 12, n = Math.round((o.termYears || 25) * 12);
    var emi = loan ? payment(loan, r, n) : 0;
    return {
      vat: vat, buyerShare: share, loan: loan, downPayment: o.price - loan, purchaseLines: lines, mortgageLines: mort,
      purchaseFees: buyFees, mortgageFees: mortFees, cashNeeded: o.price - loan + buyFees + mortFees,
      monthlyPayment: emi, totalInterest: loan ? emi * n - loan : 0, ltvCap: cap,
      ltvExceeded: cap.cap != null && (o.ltv || 0) > cap.cap + 1e-9, missing: missing
    };
  }

  function irr(flows) {                                  // yearly cash flows, bisection; null if no sign change
    var npv = function (rate) { return flows.reduce(function (t, f, i) { return t + f / Math.pow(1 + rate, i); }, 0); };
    var lo = -0.99, hi = 1.0, flo = npv(lo), fhi = npv(hi);
    if (!isFinite(flo) || !isFinite(fhi) || flo * fhi > 0) return null;
    for (var k = 0; k < 200; k++) {
      var mid = (lo + hi) / 2, fm = npv(mid);
      if (Math.abs(fm) < 1e-7) return mid;
      if (flo * fm < 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
    }
    return (lo + hi) / 2;
  }

  /** Yield, cash flow and hold-period return. Rent and price growth, vacancy and costs are your inputs. */
  function investment(book, o) {
    var p = purchase(book, o);
    if (p.error) return p;
    var vat = p.vat, yrs = Math.max(1, Math.round(o.holdYears || 5));
    var sc = serviceCharge(o.serviceChargePsf || 0, o.size || 0, vat);
    var equity = p.cashNeeded + (o.extraCapital || 0);
    var r = (o.ratePct || 0) / 100 / 12, n = Math.round((o.termYears || 25) * 12);
    var flows = [-equity], years = [], cum = 0;
    for (var y = 1; y <= yrs; y++) {
      var rent = o.rent * Math.pow(1 + (o.rentGrowthPct || 0) / 100, y - 1);
      var eff = rent * (1 - (o.vacancyPct || 0) / 100);
      var mgmt = eff * (o.mgmtPct || 0) / 100;
      var scY = sc * Math.pow(1 + (o.costGrowthPct || 0) / 100, y - 1);
      var other = (o.maintenance || 0) * Math.pow(1 + (o.costGrowthPct || 0) / 100, y - 1);
      var noi = eff - mgmt - scY - other;
      var debt = p.loan ? Math.min(12, Math.max(0, n - (y - 1) * 12)) * p.monthlyPayment : 0;
      var cf = noi - debt;
      cum += cf;
      years.push({ year: y, rent: rent, effectiveRent: eff, management: mgmt, serviceCharge: scY, other: other, noi: noi, debtService: debt, cashFlow: cf });
      flows.push(cf);
    }
    var sale = o.price * Math.pow(1 + (o.priceGrowthPct || 0) / 100, yrs);
    var months = Math.min(yrs * 12, n);
    var bal = p.loan ? Math.max(0, balanceAfter(p.loan, r, p.monthlyPayment, months)) : 0;
    var exitLines = [];
    exitLines.push(line("Sale price after " + yrs + " years at " + (o.priceGrowthPct || 0) + "% a year", sale, "your assumption", null));
    if (o.exitCommissionPct) exitLines.push(line("Selling commission " + o.exitCommissionPct + "% + VAT", -sale * o.exitCommissionPct / 100 * (1 + vat), "your assumption", null));
    if (bal > 0) {
      exitLines.push(line("Mortgage balance repaid", -bal, "calculated", null));
      var sr = book.find(EXIT_FEES.settle[0], EXIT_FEES.settle[1], EXIT_FEES.settle[2]);
      exitLines.push(sr ? line(sr.description, -feeAmount(sr, bal, vat), "official fee", sr)
                        : line("early settlement fee", null, "not included: no approved fee", null));
      var rel = EXIT_FEES.release[o.emirate], rr = rel ? book.find(rel[0], o.emirate, rel[1]) : null;
      exitLines.push(rr ? line(rr.description, -feeAmount(rr, bal, vat), "official fee", rr)
                        : line("mortgage release fee", null, "not included: no approved fee", null));
    }
    var netSale = exitLines.reduce(function (t, l) { return t + (l.amount || 0); }, 0);
    flows[flows.length - 1] += netSale;
    var profit = cum + netSale - equity;
    var allIn = o.price + p.purchaseFees;
    var y1 = years[0];
    return {
      purchase: p, equity: equity, serviceChargeYear1: sc, years: years, exitLines: exitLines, saleProceedsNet: netSale,
      grossYield: o.rent / o.price,
      netYieldOnCost: (y1.effectiveRent - y1.management - y1.serviceCharge - y1.other) / allIn,   // unlevered, F-MKT
      cashOnCashY1: y1.cashFlow / equity, totalProfit: profit, roi: profit / equity,
      annualisedRoi: Math.pow(Math.max(1 + profit / equity, 0), 1 / yrs) - 1, irr: irr(flows), flows: flows,
      // year-1 rent at which cash flow is zero, given vacancy, management, service charge, other costs and debt
      breakEvenRentY1: (y1.serviceCharge + y1.other + y1.debtService) /
                       Math.max(1e-9, (1 - (o.vacancyPct || 0) / 100) * (1 - (o.mgmtPct || 0) / 100))
    };
  }

  var api = { feeAmount: feeAmount, buyerShareOf: buyerShareOf, payment: payment, balanceAfter: balanceAfter,
              serviceCharge: serviceCharge, FeeBook: FeeBook, ltvCap: ltvCap, purchase: purchase,
              investment: investment, irr: irr };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.UAECalc = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
