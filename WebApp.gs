// ============================================================
// WEB APP (HTML DASHBOARD) - file "WebApp.gs"
// The old code must not be changed. This file uses getRawData(), C,
// and RAW_SHEET exactly as they are in the old code.
//
// This version: server cache (faster loading) + job detail pop-up
// via getJobExtra().
// ============================================================

const WEB_CACHE_KEY = "wt_web_data2";
const WEB_CACHE_TTL = 600; // seconds (10 min). A manual "Refresh data" bypasses the cache. (warmWebCache keeps it fresh every 5 min)

// Serves Index.html when the page is opened
function doGet() {
  return HtmlService.createHtmlOutputFromFile("Index")
    .setTitle("WT Master ERP")
    .addMetaTag("viewport", "width=device-width, initial-scale=1")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// The browser calls this function to get the RAW_Data data.
// force = true  -> ignore the cache and read fresh data from the Sheet
function getWebData(force) {
  aclRead_(arguments);
  if (!force) {
    const cached = webCacheGet_();
    if (cached) return cached;
  }
  const fresh = buildWebData_();
  webCachePut_(fresh);
  return fresh;
}

function buildWebData_() {
  const tz = Session.getScriptTimeZone();
  const data = getRawData();

  const clean = v => {
    if (v instanceof Date) return Utilities.formatDate(v, tz, "yyyy-MM-dd");
    if (v === null || v === undefined) return "";
    return v;
  };

  // The order is the same as H (headers) in Index.html
  const rows = data.map(r => [
    clean(r[C.DATE]),     // 0
    clean(r[C.WT]),       // 1
    clean(r[C.LOT]),      // 2
    clean(r[C.CLIENT]),   // 3
    clean(r[C.JOB]),      // 4
    clean(r[C.CATEGORY]), // 5
    clean(r[C.MACHINE]),  // 6
    clean(r[C.PAPER_DET]),// 7
    clean(r[C.PAPER_Q]),  // 8
    clean(r[C.PAPER_QTY]),// 9
    clean(r[C.JOB_SIZE]), // 10
    clean(r[C.PAGES]),    // 11
    clean(r[C.COLOURS]),  // 12
    clean(r[C.PLATE_QTY]),// 13
    clean(r[C.PLATES]),   // 14
    clean(r[C.PRINT_RUN]),// 15
    clean(r[C.QTY_FORME]),// 16
    clean(r[C.WASTAGE]),  // 17
    clean(r[C.DEL_QTY]),  // 18
    clean(r[C.BALANCE]),  // 19
    clean(r[C.STATUS]),   // 20
    dlogDate_(r[C.DEL_DATE], tz) // 21: delivery date (yyyy-MM-dd or "") - used by the Dashboard alerts
  ]);

  try { zcachePutB64_(RAWIDX_KEY, zEncode_(rawIndexFrom_(data)), WEB_CACHE_TTL); } catch (e) { Logger.log("rawidx cache: " + e); }
  return {
    rows: rows,
    updated: Utilities.formatDate(new Date(), tz, "dd/MM/yyyy HH:mm:ss")
  };
}

// ─── CACHE (gzip + base64, in 90 KB chunks) ───────────────
const RAWIDX_KEY = "wt_rawidx2";   // v2: also keeps every lot of a WT

// JSON -> gzip -> base64 text (small enough to send to the page as it is)
function zEncode_(obj) {
  return Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(JSON.stringify(obj), "application/json")).getBytes());
}
function zDecode_(b64) {
  return JSON.parse(Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(b64), "application/x-gzip")).getDataAsString());
}
function zcachePutB64_(key, b64, ttl) {
  const SZ = 90000, parts = {};
  let n = 0;
  for (let i = 0; i < b64.length; i += SZ) { parts[key + "_" + n] = b64.substring(i, i + SZ); n++; }
  parts[key + "_n"] = String(n);
  CacheService.getScriptCache().putAll(parts, ttl || WEB_CACHE_TTL);
}
// cached base64 text, or null (it is NOT decoded, so a cache hit is very fast)
function zcacheGetB64_(key) {
  try {
    const cache = CacheService.getScriptCache();
    const n = parseInt(cache.get(key + "_n"), 10);
    if (!n) return null;
    const keys = [];
    for (let i = 0; i < n; i++) keys.push(key + "_" + i);
    const parts = cache.getAll(keys);
    let b64 = "";
    for (let i = 0; i < n; i++) {
      const p = parts[keys[i]];
      if (p == null) return null;      // one piece expired
      b64 += p;
    }
    return b64;
  } catch (e) {
    Logger.log("cache get: " + e);
    return null;
  }
}

function webCacheGet_() {
  try {
    const b = zcacheGetB64_(WEB_CACHE_KEY);
    return b ? zDecode_(b) : null;
  } catch (e) {
    Logger.log("cache get: " + e);
    return null;
  }
}

// returns the compressed base64 text (even if saving to the cache fails)
function webCachePut_(obj) {
  let b64 = null;
  try {
    b64 = zEncode_(obj);
    zcachePutB64_(WEB_CACHE_KEY, b64, WEB_CACHE_TTL);
  } catch (e) {
    Logger.log("cache put: " + e);    // the page keeps working even if the cache fails
  }
  return b64;
}

// FAST path for the page: sends the already-compressed data (about 10x smaller than the plain JSON)
// together with the saved settings, so the page needs only ONE call to start.
function getWebDataZ(force) {
  aclRead_(arguments);
  let z = force ? null : zcacheGetB64_(WEB_CACHE_KEY);
  if (!z) {
    const fresh = buildWebData_();
    z = webCachePut_(fresh) || zEncode_(fresh);
  }
  return { z: z, prefs: userPrefs_() };
}

// All saved settings of this user in one go (key -> value)
function userPrefs_() {
  const out = {};
  try {
    const all = PropertiesService.getUserProperties().getProperties();
    Object.keys(all).forEach(k => { if (k.indexOf("wt_") === 0) out[k.substring(3)] = all[k]; });   // same "wt_" prefix as setUserPref / getUserPref
  } catch (e) { Logger.log("prefs: " + e); }
  return out;
}

// Keeps the cache warm: run installWebCacheTrigger() ONCE from the editor.
// After that the cache is rebuilt every 5 minutes in the background, so users almost never wait for the sheet.
function warmWebCache() {
  webCachePut_(buildWebData_());
  try { prodnPut_(); } catch (e) { Logger.log("prodn warm: " + e); }          // Production sheet kept ready for Day View / Production
  try { mpAutoComplete_(true); } catch (e) { Logger.log("mp auto: " + e); }
  try { mpAutoRoll_(true); } catch (e) { Logger.log("mp roll: " + e); }
}
function installWebCacheTrigger() {
  maintOk_(arguments);
  ScriptApp.getProjectTriggers().forEach(t => { if (t.getHandlerFunction() === "warmWebCache") ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("warmWebCache").timeBased().everyMinutes(5).create();
}

// To clear the cache immediately (optional).
// If you like, call this from the old onEditInstallable whenever RAW_Data is edited.
function clearWebCache() {
  CacheService.getScriptCache().removeAll([WEB_CACHE_KEY + "_n", RAWIDX_KEY + "_n", PRODN_CACHE_KEY + "_n"]);
}

// ─── JOB DETAIL POP-UP: the remaining columns of one WT ───────────────
// Labels can be edited here.
function getJobExtra(wt) {
  aclRead_(arguments);
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(RAW_SHEET);
  if (!sheet) return [];
  const last = sheet.getLastRow();
  if (last < 2) return [];

  const key = String(wt).trim();
  const wtCol = sheet.getRange(2, C.WT + 1, last - 1, 1).getValues();
  let idx = -1;
  for (let i = 0; i < wtCol.length; i++) {
    if (String(wtCol[i][0]).trim() === key) { idx = i; break; }
  }
  if (idx < 0) return [];

  const tz = Session.getScriptTimeZone();
  const r = sheet.getRange(idx + 2, 1, 1, Math.min(sheet.getLastColumn(), 45)).getValues()[0];
  const f = v => v instanceof Date ? Utilities.formatDate(v, tz, "dd/MM/yyyy") : (v == null ? "" : v);

  const fields = [
    ["Sub Client", C.SUBCLIENT], ["PO No.", C.PO], ["Unit of Qty", C.UOQ],
    ["Bill No.", C.BILL_NO], ["Challan", C.CHALLAN], ["Qty Dispatched", C.QTY_DISPATCH],
    ["Lamination", C.LAM], ["Varnish", C.VARNISH], ["Dummy", C.DUMMY],
    ["Paper Stock", C.PAPER_STOCK], ["Paper Entry", C.PAPER_ENTRY], ["Paper Cut", C.PAPER_CUT],
    ["Paper Rate", C.PAPER_RATE], ["Production Status", C.PROD_STATUS], ["Target", C.TARGET],
    ["Ferro Date", C.FERRO_DATE], ["FRML", C.FRML], ["Leaf", C.LEAF],
    ["Remarks", C.REMARKS]
  ];
  return fields.map(x => [x[0], f(r[x[1]])]);
}

// The page asks for its own link, to print it inside the QR code on the job ticket / job card (scan -> Update Work with the WT filled)
function getAppUrl() {
  aclRead_(arguments);
  return ScriptApp.getService().getUrl() || "";
}

// To see the web page link from the menu
function showWebAppLink() {
  const url = ScriptApp.getService().getUrl();
  const ui = SpreadsheetApp.getUi();
  if (!url) {
    ui.alert("First do Deploy > New deployment > Web app, then the link will be available.");
    return;
  }
  ui.alert("🌐 Web Dashboard Link:\n\n" + url);
}


// ============================================================
// DELIVERY FORM  ->  sheet "DELIVERY_LOG"
// A WT can have MANY delivery entries (one row each: Delivery Date + Delivery Qty + its own Delivered mark).
//   Delivered Qty (total) = sum of the Delivery Qty of all entries of that WT (+ Lot)
//   Balance = Order Qty - Delivered Qty (total)      <- automatic
// Client, Job, Category, Order Qty, Delivered, Balance, Status:
// Everything can be edited in the form. Any field you change is listed in the "Edited Fields"
// column and that value is shown; the other fields come live from RAW_Data.
// (To change a field value directly in the sheet, also write its name in "Edited Fields":
//  client, job, cat, oq, dq, bal, status  - separated by commas.)
// ============================================================
// ============================================================
// SHEET LAYOUT  (the order of the columns you SEE in each sheet)
// ------------------------------------------------------------
// The program works with the fixed "code order" of each *_HDR list, so nothing else had to change.
// The sheet itself is created with the headings in the order below (related columns together).
// A heading is found by its NAME, so an older sheet that still has the old order keeps working too.
// To add a column later: add its name to the *_HDR list AND to the place you want it in SHEET_LAYOUT.
// ============================================================
const SHEET_LAYOUT = {
  DELIVERY_LOG: ["WT NO","Lot No","Client Name","Job Name","Job Product Category","Delivery Date","Executive","Order Qty","Delivery Qty","Delivered Qty","Balance","Job Ticket Status","Remarks","Delivered On","Challan No","Previous Date","Edited Fields","Last Updated","Updated By"],
  MACHINE_LOG: ["Date & Time","Type","WT NO","Lot","Client Name","Job Name","Machine","Previous Machine","Status","Previous Status","Remark","Updated By","User Email"],
  OPERATOR_LOG: ["Run ID","WT NO","Lot","Client Name","Job Name","Machine","Operator","Supervisor","Shift","Timing","Start","Start Counter","End","End Counter","Job Counter","Total Print Run","Time (min)","Status","Manual","Remark","Ended By","Entered By Email","Start (ms)"],
  WT_FORM: ["WT No","Date","Machine","Client","Contact / Tel","Job Name","Product Category Type","Print Run","Wastage","No. of Pages","No. of Col.","No. of Pantone Col.","Front Col.","Back Col.","Front Pantone Col.","Back Pantone Col.","Plates","Plates Qty","Notes","Paper GSM","Paper Quality","Paper Size","Paper Quantity","Job Size to Print","Paper","Paper Location","Binding","Lamination","Varnish / UV","Other Finishing","Dummy / Ferro / Block Size","Delivery Date","Remarks","Printed By","WT Prepared By","Saved At","Saved By"],
  PROCESS_LOG: ["Entry ID","WT Number","Lot Number","Plan Job Ref","Process","Sheets Processed","Pieces Produced","Waste Qty","Machine","Operator","Remarks","Entry Timestamp","Entered By","Source","Submit Token","Last Edited","Edit Log","Deleted On","Deleted By"],
  SALES_RECORDS: ["Enquiry ID","Created Date","Customer ID","Customer Type","Company Name","Contact Person","Mobile","Product Category","Job Name","PO No.","WT No","Job Description","Required Qty","Unit","Paper / Material","Paper GSM","Printing","Lamination","Binding","Varnish / UV","Other Finishing","Expected Delivery","Artwork / Reference Link","Remarks","Sales Executive ID","Sales Executive","Current Status","Status Code","Next Follow-up","Next Action","Created By","Updated At","Updated By","Deleted At","Deleted By","Quote No","Quote Rev","Quote Rate","Quote Per","GST %","Quote Amount","Quote Total","Quote Date","Quote Valid Until","Advance Received","Finished Size","Pages","Colours Front","Colours Back","Pantone / Spot","Sheet Size","Ups","Wastage %","Artwork Status","Sample Status"],
  MACHINE_PLAN: ["Job Ref","Plan Date","Time","Machine","Shift","WT No","Lot No","Job Name","Order Qty","Plate / Set","Process","Priority","Status","Hold Reason","Moved From","Remarks","Submitted By","Created At","Created By","Updated At","Updated By","Removed At","Removed By"],
  ACCESS_CONTROL: ["Login ID","Name","Admin","Can Delete","Access","Active","PIN Hash","Updated At","Updated By"],
  ERP_NOTIFICATIONS: ["No","Time","Tab","Form","Action","Details","Changes","By","Ref"]
};
// the headings in the order the sheet shows them (falls back to the code order if the list does not match)
function layoutHdr_(name, hdr) {
  const L = SHEET_LAYOUT[name];
  if (!L || L.length !== hdr.length || L.some(x => hdr.indexOf(x) < 0) || new Set(L).size !== L.length) return hdr;
  return L;
}
// number formats / widths / hidden columns by HEADING NAME (works whatever the column order is)
function sheetHead_(sh) {
  const n = sh.getLastColumn();
  return n ? sh.getRange(1, 1, 1, n).getValues()[0].map(x => String(x).trim()) : [];
}
function fmtByName_(sh, fm) {
  const head = sheetHead_(sh);
  Object.keys(fm).forEach(n => { const i = head.indexOf(n); if (i >= 0) sh.getRange(slsCol_(i + 1) + ":" + slsCol_(i + 1)).setNumberFormat(fm[n]); });
}
function widthByName_(sh, wd) {
  const head = sheetHead_(sh);
  Object.keys(wd).forEach(n => { const i = head.indexOf(n); if (i >= 0) sh.setColumnWidth(i + 1, wd[n]); });
}
// reads the sheet's own heading row and works out where each code column really is (null = same order as the code)
const PERM_MEMO_ = {};
function permOf_(sh, name, hdr) {
  if (Object.prototype.hasOwnProperty.call(PERM_MEMO_, name)) return PERM_MEMO_[name];
  const head = sheetHead_(sh), perm = [];
  let ok = true;
  for (let i = 0; i < hdr.length && ok; i++) {
    const p = head.indexOf(hdr[i]);
    if (p < 0 || head.indexOf(hdr[i], p + 1) >= 0) ok = false; else perm.push(p);
  }
  return (PERM_MEMO_[name] = (!ok || perm.every((p, i) => p === i)) ? null : perm);
}
// The program keeps using the code order; this translates to / from the real column order of the sheet.
function wrapSheet_(sh, name, hdr) {
  const perm = permOf_(sh, name, hdr);
  if (!perm) return sh;
  const P = i => i < perm.length ? perm[i] : i;
  const mk = (row, col, nr, nc) => {
    const ps = []; for (let i = 0; i < nc; i++) ps.push(P(col - 1 + i));
    const lo = Math.min.apply(null, ps), hi = Math.max.apply(null, ps), box = () => sh.getRange(row, lo + 1, nr, hi - lo + 1);
    const R = {
      getValues: () => box().getValues().map(r => ps.map(p => r[p - lo])),
      getValue: () => R.getValues()[0][0],
      setValues: v => {
        const ord = ps.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]);
        for (let s = 0; s < ord.length;) {                         // each run of neighbouring sheet columns is written in one call
          let e = s; while (e + 1 < ord.length && ord[e + 1][0] === ord[e][0] + 1) e++;
          const cols = ord.slice(s, e + 1).map(x => x[1]);
          sh.getRange(row, ord[s][0] + 1, nr, e - s + 1).setValues(v.map(r => cols.map(ci => r[ci])));
          s = e + 1;
        }
        return R;
      },
      setValue: x => { if (nr * nc === 1) sh.getRange(row, ps[0] + 1).setValue(x); else R.setValues(Array.from({ length: nr }, () => Array(nc).fill(x))); return R; },
      getRow: () => row, getNumRows: () => nr, getNumColumns: () => nc, getColumn: () => lo + 1
    };
    return new Proxy(R, { get(t, k) { if (k in t) return t[k]; const raw = box(), f = raw[k]; return typeof f === "function" ? f.bind(raw) : f; } });
  };
  return new Proxy(sh, { get(t, k) {
    if (k === "getRange") return function (a, b, c, d) { return typeof a === "string" ? t.getRange(a) : mk(a, b, c || 1, d || 1); };
    if (k === "appendRow") return arr => { const out = []; arr.forEach((x, i) => { out[P(i)] = x; }); for (let i = 0; i < out.length; i++) if (out[i] === undefined) out[i] = ""; return t.appendRow(out); };
    const f = t[k]; return typeof f === "function" ? f.bind(t) : f;
  } });
}

const DLOG_SHEET = "DELIVERY_LOG";
const DLOG_HDR = ["WT NO","Delivery Date","Executive","Remarks","Client Name","Job Name",
  "Job Product Category","Order Qty","Delivered Qty","Balance","Job Ticket Status",
  "Previous Date","Last Updated","Updated By","Edited Fields","Delivered On","Lot No","Delivery Qty","Challan No"];

function dlogSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(DLOG_SHEET);
  if (sh && isReady_(DLOG_SHEET, DLOG_HDR.length)) return wrapSheet_(sh, DLOG_SHEET, DLOG_HDR);
  if (!sh) {
    sh = ss.insertSheet(DLOG_SHEET);
    const H = layoutHdr_(DLOG_SHEET, DLOG_HDR);                                 // headings in the sheet's own (logical) order
    if (sh.getMaxColumns() < H.length) sh.insertColumnsAfter(sh.getMaxColumns(), H.length - sh.getMaxColumns());
    sh.getRange(1, 1, 1, H.length).setValues([H])
      .setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
    widthByName_(sh, { "WT NO": 110, "Lot No": 90, "Client Name": 200, "Job Name": 220, "Delivery Date": 110, "Executive": 130, "Remarks": 260, "Delivered On": 140, "Last Updated": 140 });
  }
  // an older sheet without the last column: add it
  const fc = DLOG_HDR.length;
  if (sh.getMaxColumns() < fc) sh.insertColumnsAfter(sh.getMaxColumns(), fc - sh.getMaxColumns());
  if (String(sh.getRange(1, fc).getValue()).trim() === "") {
    sh.getRange(1, fc).setValue(DLOG_HDR[fc - 1])
      .setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setColumnWidth(fc, 140);
  }
  fmtByName_(sh, { "Delivery Date": "dd/MM/yyyy", "Previous Date": "dd/MM/yyyy", "Last Updated": "dd/MM/yyyy HH:mm", "Delivered On": "dd/MM/yyyy HH:mm" });
  markReady_(DLOG_SHEET, DLOG_HDR.length);
  return wrapSheet_(sh, DLOG_SHEET, DLOG_HDR);
}

function dlogDate_(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, "yyyy-MM-dd");
  const s = String(v == null ? "" : v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return m[1] + "-" + m[2] + "-" + m[3];
  m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/.exec(s);
  if (m) return m[3] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[1]).slice(-2);
  return "";
}

// Live details from RAW_Data (WT -> info)
function rawIndexFrom_(data) {
  const map = {};
  data.forEach(r => {
    const w = String(r[C.WT]).trim().toUpperCase();
    if (!w) return;
    const lot = String(r[C.LOT] == null ? "" : r[C.LOT]).trim();
    const info = {
      client: r[C.CLIENT], job: r[C.JOB], cat: r[C.CATEGORY],
      oq: r[C.PRINT_RUN], dq: r[C.DEL_QTY], bal: r[C.BALANCE], status: r[C.STATUS], lot: lot
    };
    if (!map[w]) map[w] = Object.assign({ lots: [] }, info);          // WT only = its first row, plus the list of lots
    if (lot && map[w].lots.indexOf(lot) < 0) map[w].lots.push(lot);
    const k = w + "|" + lot;                                          // WT + lot = that lot's own row
    if (!map[k]) map[k] = info;
  });
  return map;
}

// fresh = true -> read RAW_Data again (used while saving); otherwise the cached copy (fast)
function rawIndex_(fresh) {
  if (!fresh) {
    try { const b = zcacheGetB64_(RAWIDX_KEY); if (b) return zDecode_(b); } catch (e) { Logger.log("rawidx get: " + e); }
  }
  const map = rawIndexFrom_(getRawData());
  try { zcachePutB64_(RAWIDX_KEY, zEncode_(map), WEB_CACHE_TTL); } catch (e) { Logger.log("rawidx put: " + e); }
  return map;
}

// one DELIVERY_LOG row (as read from the sheet) -> what the page expects, or null for an empty row
const dlogKey_ = (wt, lot) => String(wt == null ? "" : wt).trim().toUpperCase() + "|" + String(lot == null ? "" : lot).trim();

// total Delivery Qty of every WT|Lot: {key: total}
function dlogTotals_(vals) {
  const t = {};
  vals.forEach(v => {
    const wt = String(v[0]).trim();
    if (!wt) return;
    const q = dlogNum_(v[17]);
    if (typeof q !== "number") return;
    const k = dlogKey_(wt, v[16]);
    t[k] = (t[k] || 0) + q;
  });
  return t;
}
function dlogTotalsSheet_(sh) {
  const last = sh.getLastRow();
  return last < 2 ? {} : dlogTotals_(sh.getRange(2, 1, last - 1, DLOG_HDR.length).getValues());
}

function dlogOne_(v, rowNum, live, tz, totals) {
  const s = x => (x instanceof Date) ? Utilities.formatDate(x, tz, "dd/MM/yyyy") : (x == null ? "" : x);
  const wt = String(v[0]).trim();
  // WT can be blank; skip only a completely empty row
  if (!wt && !String(v[4]).trim() && !String(v[5]).trim() && !dlogDate_(v[1], tz)) return null;
  const lot = String(v[16] == null ? "" : v[16]).trim();
  const j = lot ? live[wt.toUpperCase() + "|" + lot] : live[wt.toUpperCase()];   // the lot's own RAW_Data row
  const ed = String(v[14] || "").split(",").map(x => x.trim());
  // an edited field (or a WT that is not in RAW_Data) keeps the saved value, everything else comes live from RAW_Data
  const pick = (f, i) => (j && ed.indexOf(f) < 0) ? j[f] : s(v[i]);
  // "Delivered On" (set by the Delivered button): text for display + yyyy-MM-dd for late / early maths
  const dv = v[15];
  const dvText = (dv instanceof Date) ? Utilities.formatDate(dv, tz, "dd/MM/yyyy HH:mm") : String(dv == null ? "" : dv).trim();
  const oqv = pick("oq", 7);
  let dqv = pick("dq", 8), balv = pick("bal", 9);
  // Received qty (DELIVERY_HISTORY) decides "Delivered" and "Balance" of the WT; every planned entry of the WT shows the same totals
  if (totals && wt) {
    const hk = dlogKey_(wt, lot);
    if (Object.prototype.hasOwnProperty.call(totals, hk)) {
      dqv = totals[hk];
      const on = dlogNum_(oqv);
      if (typeof on === "number") balv = on - dqv;
    }
  }
  return [
    wt, dlogDate_(v[1], tz), String(v[2] || "").trim(), String(v[3] || ""),
    pick("client", 4), pick("job", 5), pick("cat", 6),
    oqv, dqv, balv, pick("status", 10),
    (v[12] instanceof Date) ? Utilities.formatDate(v[12], tz, "dd/MM/yyyy HH:mm") : s(v[12]),
    rowNum,   // sheet row number (to recognise entries that have a blank WT)
    dvText,   // 13: Delivered On (text, "" = not delivered yet)
    dvText ? dlogDate_(dv, tz) : "",  // 14: Delivered On as yyyy-MM-dd
    lot,                               // 15: Lot No
    dlogNum_(v[17]),                   // 16: Delivery Qty of THIS entry ("" = not entered)
    String(v[18] == null ? "" : v[18]).trim()   // 17: Challan No ("" = none; it is optional)
  ];
}

function dlogRows_() {
  const tz = Session.getScriptTimeZone();
  const sh = dlogSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const vals = sh.getRange(2, 1, last - 1, DLOG_HDR.length).getValues();
  const live = rawIndex_();
  const totals = dlogTotals_(vals);
  const out = [];
  vals.forEach((v, idx) => { const r = dlogOne_(v, idx + 2, live, tz, totals); if (r) out.push(r); });
  return out;
}

// The browser gets all DELIVERY_LOG rows from this
function getDeliveryData() {
  aclRead_(arguments);
  return { rows: dlogRows_() };
}

// lot === undefined -> match by WT only; otherwise WT + Lot must both match (blank lot = blank lot)
function dlogFindRow_(sh, wt, lot) {
  const last = sh.getLastRow();
  if (last < 2) return -1;
  const col = sh.getRange(2, 1, last - 1, DLOG_HDR.length).getValues();
  const key = String(wt).trim().toUpperCase();
  const l = lot === undefined ? null : String(lot).trim();
  for (let i = 0; i < col.length; i++) {
    if (String(col[i][0]).trim().toUpperCase() !== key) continue;
    if (l !== null && String(col[i][16] == null ? "" : col[i][16]).trim() !== l) continue;
    return i + 2;
  }
  return -1;
}

// Form se Save / Update of ONE PLANNED DELIVERY. p = {wt, lot, rid, date:"yyyy-MM-dd", exec, remarks, info}
// A WT can have MANY planned entries (one row each, each with its own Delivered mark).
// rid = the row being edited; without rid a NEW row is always added.
// Delivery Qty (this delivery) is saved with the entry; totals and balance are calculated from all entries of the WT.
function saveDelivery_impl_(p) {
  acl_("dlv", true, arguments);
  let wt = String((p && p.wt) || "").trim();
  let lot = String((p && p.lot) || "").trim();
  const date = String((p && p.date) || "").trim();
  const exec = String((p && p.exec) || "").trim();
  const remarks = String((p && p.remarks) || "").trim().substring(0, 500);
  const challanIn = (p && p.challan !== undefined && p.challan !== null) ? String(p.challan).trim().substring(0, 60) : null;   // null = keep what is saved
  const deliverNow = !!(p && p.deliver);                      // Delivered button: save + mark delivered (Challan No is optional)
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const manual = !!(p && p.manual) || !wt;   // if the WT is blank, the details come only from the form
  const info = (p && p.info) || {};
  if (!dm) throw new Error("Delivery date is not valid");
  if (!exec) throw new Error("Enter the executive name");
  const qtyRaw = String((p && p.qty) == null ? "" : p.qty).trim();
  let qty = "";
  if (qtyRaw !== "") {
    qty = dlogNum_(qtyRaw);
    if (typeof qty !== "number" || !(qty > 0)) throw new Error("Delivery Qty must be a number greater than 0");
  }

  let target = -1, outRow = null;
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const tz = Session.getScriptTimeZone();
    const sh = dlogSheet_();
    let live = rawIndex_();                                  // cached copy (fast)
    let wi = wt ? live[wt.toUpperCase()] : null;             // the WT with the list of its lots
    if (wt && !wi) { live = rawIndex_(true); wi = live[wt.toUpperCase()]; }   // not found -> read RAW_Data once to be sure
    if (wi && !lot) {
      if (wi.lots.length > 1) throw new Error("WT " + wt + " has several lots (" + wi.lots.join(", ") + "). Enter the Lot No.");
      if (wi.lots.length === 1) lot = wi.lots[0];            // only one lot: use it
    }
    let raw = wt ? (lot ? live[wt.toUpperCase() + "|" + lot] : wi) : null;
    if (wi && lot && !raw) throw new Error("Lot " + lot + " was not found for WT " + wt + " in RAW_Data (lots: " + wi.lots.join(", ") + ").");
    const edited = [];
    let j;
    if (raw) {
      // WT exists in RAW_Data: save only the fields changed in the form and list them in "Edited Fields"
      // (delivered qty / balance are never typed here: they come from RAW_Data / DELIVERY_HISTORY)
      j = {};
      ["client", "job", "cat", "oq", "status"].forEach(f => {
        const sub = info[f] == null ? "" : String(info[f]).trim();
        if (sub === "" || dlogEq_(sub, raw[f])) {
          j[f] = raw[f];
        } else {
          j[f] = (f === "oq") ? dlogNum_(sub) : sub;
          edited.push(f);
        }
      });
      j.dq = raw.dq; j.bal = raw.bal;
    } else {
      // WT is not in RAW_Data -> manual entry
      if (!manual) throw new Error("WT " + wt + " was not found in RAW_Data. Fill in the details yourself.");
      const client = String(info.client || "").trim();
      const job = String(info.job || "").trim();
      if (!client || !job) throw new Error("Client and Job Name are required");
      const oq = dlogNum_(info.oq);
      j = { client: client, job: job, cat: String(info.cat || "").trim(),
            oq: oq, dq: "", bal: "", status: String(info.status || "").trim() || "Pending" };
    }
    // Only an entry that is being EDITED (rid) is updated. Everything else is a NEW planned entry.
    let row = -1;
    const rid = parseInt(p && p.rid, 10);
    if (rid >= 2 && rid <= sh.getLastRow()) {
      const cur = String(sh.getRange(rid, 1).getValue()).trim();
      if (cur && cur.toUpperCase() !== wt.toUpperCase())
        throw new Error("This entry has changed. Refresh the page and try again.");
      row = rid;
    }
    const newDate = new Date(+dm[1], +dm[2] - 1, +dm[3]);
    let prev = "", deliveredOn = "", oldQty = "", oldChallan = "", chg = qty === "" ? "" : "Qty " + qty + " · Date " + date.split("-").reverse().join("/");
    if (row > 0) {
      const old = sh.getRange(row, 1, 1, DLOG_HDR.length).getValues()[0];
      oldQty = old[17] == null ? "" : old[17];
      oldChallan = String(old[18] == null ? "" : old[18]).trim();
      chg = ntfDiff_([["Qty", old[17], qty], ["Date", old[1], newDate], ["Executive", old[2], exec], ["Remarks", old[3], remarks],
                      ["Challan", oldChallan, challanIn === null ? oldChallan : challanIn]]);
      deliveredOn = old[15] == null ? "" : old[15];          // THIS entry's own Delivered mark stays with this entry
      const oldStr = dlogDate_(old[1], tz);
      prev = (oldStr && oldStr !== date) ? new Date(+oldStr.slice(0,4), +oldStr.slice(5,7) - 1, +oldStr.slice(8,10)) : old[11];
    }
    // Delivery Qty is needed (only an old entry that never had a qty may stay without one)
    if (qty === "" && !(row > 0 && String(oldQty).trim() === "")) throw new Error("Enter the Delivery Qty");
    if (deliverNow && !deliveredOn) deliveredOn = new Date();                       // mark delivered now (an entry already delivered keeps its own time)
    const challan = challanIn === null ? oldChallan : challanIn;
    const rec = [wt, newDate, exec, remarks, j.client, j.job, j.cat, j.oq, j.dq, j.bal, j.status,
                 prev, new Date(), Session.getActiveUser().getEmail() || "", edited.join(","), deliveredOn, lot, qty, challan];
    target = row > 0 ? row : Math.max(sh.getLastRow(), 1) + 1;
    sh.getRange(target, 1, 1, rec.length).setValues([rec]);
    outRow = dlogOne_(rec, target, live, tz, dlogTotalsSheet_(sh));
    ntf_("dlv", "Delivery Schedule Plan", deliverNow ? (row > 0 ? "entry updated and marked Delivered" : "new entry, marked Delivered") : (row > 0 ? "entry updated" : "new entry"),
         ["WT " + wt, j.client], null, { k: "dlv", rid: target, wt: wt, lot: lot }, chg);
  } finally {
    lock.releaseLock();
  }
  return { rows: dlogRows_(), row: outRow, wt: wt, rid: target };   // all rows: the other entries of this WT show the new total / balance
}

function dlogEq_(a, b) {
  return String(dlogNum_(a)) === String(dlogNum_(b));
}

// "1,200" -> 1200 ; keep text as it is
function dlogNum_(v) {
  const s = String(v == null ? "" : v).trim().replace(/,/g, "");
  if (s === "") return "";
  const n = Number(s);
  return isNaN(n) ? String(v).trim() : n;
}


// "Delivered" button: p = {wt, rid, undo}. Writes the current time in "Delivered On" (undo = clears it).
// RAW_Data is NOT changed. The page then treats the entry as complete (no more alerts) and shows
// whether the delivery was on time, late or early compared with the planned Delivery Date.
function markDelivered_impl_(p) {
  acl_("dlv", true, arguments);
  const wt = String((p && p.wt) || "").trim();
  const rid = parseInt(p && p.rid, 10);
  const undo = !!(p && p.undo);
  if (!(rid >= 2)) throw new Error("Entry not found. Refresh the page and try again.");
  let outRow = null;
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const tz = Session.getScriptTimeZone();
    const sh = dlogSheet_();
    if (rid > sh.getLastRow()) throw new Error("Entry not found. Refresh the page and try again.");
    const v = sh.getRange(rid, 1, 1, DLOG_HDR.length).getValues()[0];
    if (String(v[0]).trim().toUpperCase() !== wt.toUpperCase())
      throw new Error("This entry has changed. Refresh the page and try again.");
    const now = new Date();
    v[15] = undo ? "" : now;                                  // Delivered On
    if (!undo && p && p.challan !== undefined && p.challan !== null) v[18] = String(p.challan).trim().substring(0, 60);   // Challan No (optional)
    v[12] = now;                                              // Last Updated
    v[13] = Session.getActiveUser().getEmail() || "";         // Updated By
    sh.getRange(rid, 1, 1, DLOG_HDR.length).setValues([v]);
    outRow = dlogOne_(v, rid, rawIndex_(), tz, dlogTotalsSheet_(sh));
    ntf_("dlv", "Delivery Schedule Plan", undo ? "Delivered mark removed" : "marked Delivered", ["WT " + wt, v[4]], null, { k: "dlv", rid: rid, wt: wt, lot: String(v[16] || "") });
  } finally {
    lock.releaseLock();
  }
  return { row: outRow };
}

function deleteDelivery_impl_(wt, rid) {
  aclDel_("dlv", arguments);
  let removed = -1;
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = dlogSheet_();
    const key = String(wt == null ? "" : wt).trim().toUpperCase();
    const r = parseInt(rid, 10);
    let row = -1;
    if (r >= 2 && r <= sh.getLastRow()) {
      if (String(sh.getRange(r, 1).getValue()).trim().toUpperCase() !== key)
        throw new Error("This entry has changed. Refresh the page and try again.");
      row = r;
    } else if (key) {
      row = dlogFindRow_(sh, wt);
    }
    if (row > 0) { sh.deleteRow(row); removed = row; }
    if (removed > 0) ntf_("dlv", "Delivery Schedule Plan", "entry deleted", ["WT " + key]);
  } finally {
    lock.releaseLock();
  }
  return { removed: removed, rows: dlogRows_() };
}


// ============================================================
// MACHINE LOG  ->  sheet "MACHINE_LOG"
//   The operator's Start / Cancel entries are also written here (kept for reference;
//   the page no longer shows a live machine status). RAW_Data is NEVER changed.
//   Each entry has a "Type": Start = job put on the machine, Undo = a wrong start was cancelled.
//   (There is no End any more. Old End rows, if any, stay in the sheet.)
//   A job is identified by WT + Lot.
// ============================================================
const MLOG_SHEET = "MACHINE_LOG";
const MLOG_HDR = ["Date & Time","WT NO","Lot","Client Name","Job Name","Machine","Previous Machine",
  "Status","Previous Status","Remark","Updated By","User Email","Type"];
const MACH_SET_STATUS = "Printed";
// Only jobs with these statuses can be put on a machine (so a Delivered/Billed job is not changed by mistake)
const MACH_ALLOW_FROM = ["", "Pending", "Printed"];

function mlogSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(MLOG_SHEET);
  if (sh && isReady_(MLOG_SHEET, MLOG_HDR.length)) return wrapSheet_(sh, MLOG_SHEET, MLOG_HDR);
  if (!sh) {
    sh = ss.insertSheet(MLOG_SHEET);
    const H = layoutHdr_(MLOG_SHEET, MLOG_HDR);
    sh.getRange(1, 1, 1, H.length).setValues([H])
      .setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
    fmtByName_(sh, { "Date & Time": "dd/MM/yyyy HH:mm:ss" });
    widthByName_(sh, { "Date & Time": 150, "Client Name": 200, "Job Name": 220, "Remark": 260 });
  }
  // an older sheet without the "Type" column: add it
  const fc = MLOG_HDR.length;
  if (sh.getMaxColumns() < fc) sh.insertColumnsAfter(sh.getMaxColumns(), fc - sh.getMaxColumns());
  if (String(sh.getRange(1, fc).getValue()).trim() === "") {
    sh.getRange(1, fc).setValue(MLOG_HDR[fc - 1])
      .setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
  }
  markReady_(MLOG_SHEET, MLOG_HDR.length);
  return wrapSheet_(sh, MLOG_SHEET, MLOG_HDR);
}

const mlogFmt_ = (d, tz) => (d instanceof Date) ? Utilities.formatDate(d, tz, "dd/MM/yyyy HH:mm:ss") : (d == null ? "" : String(d));

// Newest entries first (13 columns: 11 = email (sent blank), 12 = Type)
function mlogRows_(limit) {
  const tz = Session.getScriptTimeZone();
  const sh = mlogSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const n = Math.min(limit || 200, last - 1);
  const vals = sh.getRange(last - n + 1, 1, n, MLOG_HDR.length).getValues();
  return vals.reverse().map(r => r.map((x, i) =>
    i === 0 ? mlogFmt_(x, tz) : i === 11 ? "" : i === 12 ? (String(x || "Start").trim() || "Start") : (x == null ? "" : x)));
}

// Replays the log from oldest to newest and builds a list of "actions" for each job (WT|Lot).
// Undo = remove the previous action.
function mlogState_(lg, win) {
  const last = lg.getLastRow();
  const st = {};
  if (last < 2) return st;
  const start = Math.max(2, last - ((win || 5000) - 1));
  const vals = lg.getRange(start, 1, last - start + 1, MLOG_HDR.length).getValues();
  vals.forEach(r => {
    const k = String(r[1]).trim().toUpperCase() + "|" + String(r[2]).trim();
    const t = String(r[12] || "Start").trim() || "Start";
    const a = st[k] || (st[k] = []);
    if (t === "Undo") { a.pop(); return; }
    a.push({ t: t, wt: String(r[1]).trim(), lot: String(r[2]).trim(), client: r[3], job: r[4],
             machine: String(r[5]).trim(), by: r[10], remark: r[9],
             ms: (r[0] instanceof Date) ? r[0].getTime() : 0 });
  });
  return st;
}

// Build "runs" from the actions: every Start is a run (an End after it completes that run)
function mlogRuns_(acts) {
  const runs = [];
  acts.forEach(a => {
    if (a.t === "Start") runs.push({ machine: a.machine, wt: a.wt, lot: a.lot, client: a.client, job: a.job,
                                     by: a.by, remark: a.remark, startMs: a.ms, endMs: 0 });
    else if (a.t === "End" && runs.length && !runs[runs.length - 1].endMs) runs[runs.length - 1].endMs = a.ms;
  });
  return runs;
}

// Current state of each job (recent starts):
// [machine, wt, lot, client, job, startText, endText, by, remark, startMs, endMs]
function mlogActive_(st, tz) {
  const out = [];
  const cutoff = Date.now() - 3 * 24 * 3600 * 1000;   // show jobs from the last 3 days
  const f = ms => Utilities.formatDate(new Date(ms), tz, "dd/MM/yyyy HH:mm:ss");
  Object.keys(st).forEach(k => {
    const runs = mlogRuns_(st[k]);
    if (!runs.length) return;
    const x = runs[runs.length - 1];
    if ((x.endMs || x.startMs) < cutoff) return;
    out.push([x.machine, x.wt, x.lot, x.client, x.job, f(x.startMs), x.endMs ? f(x.endMs) : "",
              x.by, x.remark, x.startMs, x.endMs]);
  });
  return out;
}

function mlogPack_(lg) {
  const tz = Session.getScriptTimeZone();
  return { rows: mlogRows_(200), active: mlogActive_(mlogState_(lg), tz) };
}

function getMachineLog() {
  aclRead_(arguments);
  return mlogPack_(mlogSheet_());
}

// ============================================================
// SAVED SETTINGS (compact mode, hidden columns, etc.)
// If "Execute as: User accessing the web app" is set, each user has their own,
// if "Execute as: Me" is set, everybody shares one setting.
// ============================================================
function setUserPref(k, v) {
  aclRead_(arguments);
  if (!/^[A-Za-z0-9_]{1,40}$/.test(String(k))) throw new Error("Bad setting name");
  PropertiesService.getUserProperties().setProperty("wt_" + k, String(v == null ? "" : v).slice(0, 8000));
  return true;
}
function getUserPref(k) {
  aclRead_(arguments);
  return PropertiesService.getUserProperties().getProperty("wt_" + k) || "";
}


// ============================================================
// MACHINE SCHEDULE PLAN (operator job start)  ->  sheet "OPERATOR_LOG"
//
// When putting a job on a machine, the operator enters: name, machine, WT No (the job details
// come from RAW_Data) or, if the WT is unknown, Client + Job Name,
// Start time and Total Print Run (up front). There is no End any more.
// RAW_Data is NEVER changed (it is only read).
// Start / Cancel are also written to MACHINE_LOG (with the operator's start time),
// so the job and its Start time are recorded there too.
//
// The page calls these 3 functions:
//   getOperatorLog()           -> {rows}
//   saveOperatorStart(p)       -> {rows}
//   cancelOperatorRun(p)       -> {rows}
//   saveOperatorEdit(p)        -> {rows}   (edit a saved run)
//   deleteOperatorRun(p)       -> {rows}   (remove a run row)
// 17 columns of each row go to the page (in the order of OPLOG_HDR below).
// ============================================================
const OPLOG_SHEET = "OPERATOR_LOG";
const OPLOG_HDR = ["Run ID","WT NO","Lot","Client Name","Job Name","Machine","Operator",
  "Start","Start Counter","End","End Counter","Job Counter","Time (min)","Status","Manual",
  "Remark","Start (ms)","Ended By","Entered By Email","Total Print Run",
  "Supervisor","Shift","Timing"];
const OPLOG_SHOW = 23;      // the page needs all columns (except the email); 19 = Total Print Run, 20..22 = Supervisor, Shift, Timing
const OP_FUTURE_MIN = 15;   // a time up to this many minutes in the future is accepted (clock difference)

// Checking columns / formats / hidden columns costs many sheet calls. Do it once per 6 hours, not on every save.
function isReady_(name, ver) { try { return CacheService.getScriptCache().get("rdy_" + name + "_" + ver) === "1"; } catch (e) { return false; } }
function markReady_(name, ver) { try { CacheService.getScriptCache().put("rdy_" + name + "_" + ver, "1", 21600); } catch (e) {} }

// one OPERATOR_LOG row -> what the page expects (dates as text, e-mail hidden)
function oplogFmtRow_(r, tz) {
  return r.slice(0, OPLOG_SHOW).map((x, i) => (i === 7 || i === 9) ? opFmt_(x, tz) : i === 18 ? "" : (x == null ? "" : x));
}

function oplogSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(OPLOG_SHEET);
  if (sh && isReady_(OPLOG_SHEET, OPLOG_HDR.length)) return wrapSheet_(sh, OPLOG_SHEET, OPLOG_HDR);
  if (!sh) {
    sh = ss.insertSheet(OPLOG_SHEET);
    const H = layoutHdr_(OPLOG_SHEET, OPLOG_HDR);
    if (sh.getMaxColumns() < H.length) sh.insertColumnsAfter(sh.getMaxColumns(), H.length - sh.getMaxColumns());
    sh.getRange(1, 1, 1, H.length).setValues([H])
      .setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
    fmtByName_(sh, { "Start": "dd/MM/yyyy HH:mm", "End": "dd/MM/yyyy HH:mm", "WT NO": "@", "Lot": "@" });
    widthByName_(sh, { "Run ID": 150, "Client Name": 200, "Job Name": 220, "Start": 130, "End": 130, "Remark": 240 });
  }
  // an older sheet: add the newer columns (Total Print Run, Supervisor, Shift, Timing)
  const fc = OPLOG_HDR.length;
  if (sh.getMaxColumns() < fc) sh.insertColumnsAfter(sh.getMaxColumns(), fc - sh.getMaxColumns());
  for (let c = 20; c <= fc; c++) {
    if (String(sh.getRange(1, c).getValue()).trim() === "") {
      sh.getRange(1, c).setValue(OPLOG_HDR[c - 1])
        .setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    }
  }
  if (String(sh.getRange(1, 20).getValue()).trim() === "Print Run Counter") sh.getRange(1, 20).setValue(OPLOG_HDR[19]);
  fmtByName_(sh, { "Start": "dd/MM/yyyy HH:mm", "End": "dd/MM/yyyy HH:mm" });
  // Start Counter / End Counter / Job Counter are no longer asked for: hide these columns (old data, if any, stays)
  const head = sheetHead_(sh), at = n => head.indexOf(n) + 1;
  ["Start Counter", "End Counter", "Job Counter"].forEach(n => { const c = at(n); if (c) try { if (!sh.isColumnHiddenByUser(c)) sh.hideColumns(c); } catch (e) {} });
  // End and Time (min) are used by the "End" button, so make sure they are visible
  ["End", "Time (min)"].forEach(n => { const c = at(n); if (c) try { if (sh.isColumnHiddenByUser(c)) sh.showColumns(c); } catch (e) {} });
  markReady_(OPLOG_SHEET, OPLOG_HDR.length);
  return wrapSheet_(sh, OPLOG_SHEET, OPLOG_HDR);
}

// "1,200" -> 1200 ; if it is not a number keep it as text
function opNum_(v) {
  const s = String(v == null ? "" : v).trim().replace(/,/g, "");
  if (s === "") return "";
  const n = Number(s);
  return isNaN(n) ? String(v).trim() : n;
}

// the page's "yyyy-MM-ddTHH:mm" -> Date (in the script's timezone)
function opDate_(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(s || "").trim());
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0) : null;
}

const opFmt_ = (d, tz) => (d instanceof Date) ? Utilities.formatDate(d, tz, "dd/MM/yyyy HH:mm") : (d == null ? "" : String(d));

// Newest runs first
function oplogRows_(limit) {
  const tz = Session.getScriptTimeZone();
  const sh = oplogSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const n = Math.min(limit || 300, last - 1);
  const vals = sh.getRange(last - n + 1, 1, n, OPLOG_SHOW).getValues();
  return vals.reverse().map(r => oplogFmtRow_(r, tz));
}

function getOperatorLog() {
  aclRead_(arguments);
  return { rows: oplogRows_(300) };
}

// Find the WT (+Lot) in RAW_Data. If Lot is empty, use the first row of that WT (same as the page's jobFind)
function opRawFind_(wt, lot) {
  const raw = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(RAW_SHEET);
  if (!raw) return null;
  const last = raw.getLastRow();
  if (last < 2) return null;
  const w = String(wt).trim().toUpperCase(), l = String(lot || "").trim();
  // only the WT and Lot columns (2 narrow columns instead of ~25 wide ones)
  const c1 = Math.min(C.WT, C.LOT), cols = Math.abs(C.LOT - C.WT) + 1;
  const key = raw.getRange(2, c1 + 1, last - 1, cols).getValues();
  const wi = C.WT - c1, li = C.LOT - c1;
  let firstRow = -1, hitRow = -1;
  const lotSet = {};
  for (let i = 0; i < key.length; i++) {
    if (String(key[i][wi]).trim().toUpperCase() !== w) continue;
    if (firstRow < 0) firstRow = i + 2;
    lotSet[String(key[i][li]).trim()] = 1;
    if (l && String(key[i][li]).trim() === l) { hitRow = i + 2; break; }
  }
  const row = hitRow > 0 ? hitRow : (l ? -1 : firstRow);
  if (row < 0) return null;
  const nc = Math.max(C.WT, C.LOT, C.CLIENT, C.JOB, C.STATUS, C.MACHINE) + 1;
  const v = raw.getRange(row, 1, 1, nc).getValues()[0];
  const lots = Object.keys(lotSet).filter(x => x !== "");
  return { lots: lots, ambiguous: !l && lots.length > 1, wt: String(v[C.WT]).trim(), lot: String(v[C.LOT]).trim(),
           client: String(v[C.CLIENT]).trim(), job: String(v[C.JOB]).trim(),
           status: String(v[C.STATUS]).trim(), machine: String(v[C.MACHINE]).trim() };
}

// Also writes the operator's Start / Cancel to MACHINE_LOG, so that the
// job and its Start time are recorded there.
// The Date & Time is what the operator entered (start time). RAW_Data is not changed.
// o = {wt, lot, client, job, machine, operator, when:Date, remark, rawM, rawS, startMs}
function opMachineLog_(type, o) {
  const lg = mlogSheet_();
  const st = mlogState_(lg, 1500);   // the newest 1500 rows are enough (and much faster)
  const k = String(o.wt).trim().toUpperCase() + "|" + String(o.lot || "").trim();
  const runs = mlogRuns_(st[k] || []);
  const top = runs.length ? runs[runs.length - 1] : null;
  const running = !!(top && !top.endMs);
  const email = Session.getActiveUser().getEmail() || "";
  let row;
  if (type === "Start") {
    row = [o.when, o.wt, o.lot || "", o.client, o.job, o.machine, top ? top.machine : (o.rawM || ""),
           MACH_SET_STATUS, top ? MACH_SET_STATUS : (o.rawS || ""), o.remark, o.operator, email, "Start"];
  } else if (type === "End") {
    // only when the run being ended is the newest start of that job on that machine
    if (!running || top.machine !== o.machine || (o.startMs && top.startMs !== o.startMs)) return "";
    row = [o.when, o.wt, o.lot || "", o.client, o.job, top.machine, top.machine,
           MACH_SET_STATUS, MACH_SET_STATUS, o.remark, o.operator, email, "End"];
  } else {                                                    // Undo (run cancel)
    // only when the run being cancelled is the newest start (cancelling an older run does not change the log)
    if (!running || top.machine !== o.machine || (o.startMs && top.startMs !== o.startMs)) return "";
    row = [o.when, o.wt, o.lot || "", o.client, o.job, o.machine, "", "", "", o.remark, o.operator, email, "Undo"];
  }
  lg.getRange(lg.getLastRow() + 1, 1, 1, MLOG_HDR.length).setValues([row]);
  return "";
}

function oplogFindRow_(sh, id) {
  const last = sh.getLastRow();
  if (last < 2) return -1;
  const col = sh.getRange(2, 1, last - 1, 1).getValues();
  const key = String(id || "").trim();
  for (let i = 0; i < col.length; i++) {
    if (String(col[i][0]).trim() === key) return i + 2;
  }
  return -1;
}

// p = {operator, machine, wt, lot, client, job, start:"yyyy-MM-ddTHH:mm", printed (Total Print Run), remark}
function saveOperatorStart_impl_(p) {
  acl_("opr", true, arguments);
  const operator = String((p && p.operator) || "").trim().substring(0, 60);
  const machine = String((p && p.machine) || "").trim().substring(0, 40);
  const wt = String((p && p.wt) || "").trim();
  const lot = String((p && p.lot) || "").trim();
  const remark = String((p && p.remark) || "").trim().substring(0, 300);
  const start = opDate_(p && p.start);
  const pr = opNum_(p && p.printed);                       // Total Print Run (up front)
  const supervisor = String((p && p.supervisor) || "").trim().substring(0, 60);
  const shift = String((p && p.shift) || "").trim().substring(0, 20);
  const timing = String((p && p.timing) || "").trim().substring(0, 40);
  if (!operator) throw new Error("Enter the operator name");
  if (!machine) throw new Error("Select a machine");
  if (!start) throw new Error("Start time is not valid");
  if (start.getTime() > Date.now() + OP_FUTURE_MIN * 60000) throw new Error("Start time cannot be in the future");
  if (pr === "") throw new Error("Enter the Total Print Run");
  if (typeof pr !== "number" || pr < 0) throw new Error("Enter the Total Print Run as a number");
  if (!shift) throw new Error("Select a shift (DAY / NIGHT)");

  let outRow = null;
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const tz = Session.getScriptTimeZone();
    let client = String((p && p.client) || "").trim().substring(0, 120);
    let job = String((p && p.job) || "").trim().substring(0, 200);
    let manual = "Yes", wtOut = wt, lotOut = lot, rawM = "", rawS = "";

    if (wt) {
      const f = opRawFind_(wt, lot);
      if (f && f.ambiguous) throw new Error("WT " + wt + " has several lots (" + f.lots.join(", ") + "). Enter the Lot No.");
      if (f) {
        // Job found in RAW_Data: details come from there, plus a status check (same as the page)
        if (MACH_ALLOW_FROM.indexOf(f.status) < 0)
          throw new Error("This job's status is \"" + f.status + "\", so it cannot be put on a machine");
        client = f.client; job = f.job; wtOut = f.wt; lotOut = f.lot; manual = "No"; rawM = f.machine; rawS = f.status;
      }
    }
    if (manual === "Yes" && (!client || !job)) throw new Error("Client and Job Name are required");

    const sh = oplogSheet_();
    const last = sh.getLastRow();
    const id = "OP-" + Utilities.formatDate(new Date(), tz, "yyMMdd-HHmmss") + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
    const rowVals = [id, wtOut, lotOut, client, job, machine, operator, start, "", "", "", "", "",
      "Started", manual, remark, start.getTime(), "", Session.getActiveUser().getEmail() || "", pr,
      supervisor, shift, timing];
    sh.getRange(last + 1, 1, 1, rowVals.length).setValues([rowVals]);
    outRow = rowVals;
    // Also record the Start in MACHINE_LOG (with the operator's start time)
    try {
      opMachineLog_("Start", { wt: wtOut || id, lot: lotOut, client: client, job: job, machine: machine,
        operator: operator, when: start, rawM: rawM, rawS: rawS,
        remark: "Operator Start · total print run " + pr + " · " + shift + (remark ? " · " + remark : "") });
    } catch (e) { Logger.log("machine log sync (start): " + e); }
    ntf_("opr", "Machine Schedule Plan", "run started", ["WT " + (wtOut || id), machine, operator], null, wtOut ? { k: "wt", wt: String(wtOut) } : null);
  } finally {
    lock.releaseLock();
  }
  return { row: oplogFmtRow_(outRow, Session.getScriptTimeZone()) };
}

// p = {id, operator}. The End time is the server's current time (the operator does not type it).
// The run becomes "Completed"; Start time stays, End time and Time (min) are saved.
function saveOperatorEnd_impl_(p) {
  acl_("opr", true, arguments);
  const id = String((p && p.id) || "").trim();
  const operator = String((p && p.operator) || "").trim().substring(0, 60);
  if (!id) throw new Error("Run ID not found");
  let minutes = 0, outRow = null;
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = oplogSheet_();
    const row = oplogFindRow_(sh, id);
    if (row < 0) throw new Error("Run not found. Refresh the page and try again");
    const v = sh.getRange(row, 1, 1, OPLOG_HDR.length).getValues()[0];
    const status = String(v[13]).trim();
    if (status !== "Started" && status !== "Running")
      throw new Error("This run is already " + status + ". Refresh the page");
    const startMs = Number(v[16]) || (v[7] instanceof Date ? v[7].getTime() : 0);
    let end = atOr_(p);
    if (end.getTime() < startMs) end = new Date(startMs);       // the start time was set slightly ahead
    minutes = Math.max(0, Math.round((end.getTime() - startMs) / 60000));
    const nv = v.slice();                                                       // one write instead of four
    nv[9] = end; nv[12] = minutes; nv[13] = "Completed"; nv[17] = operator || String(v[6]).trim();   // End, Time (min), Status, Ended By
    sh.getRange(row, 1, 1, OPLOG_HDR.length).setValues([nv]);
    outRow = nv;
    // Also record the End in MACHINE_LOG (with the same End time)
    try {
      opMachineLog_("End", { wt: String(v[1]).trim() || id, lot: String(v[2]).trim(), client: v[3], job: v[4],
        machine: String(v[5]).trim(), operator: operator || String(v[6]).trim(), when: end,
        remark: "Operator End · total print run " + String(v[19]) + " · " + minutes + " min", startMs: startMs });
    } catch (e) { Logger.log("machine log sync (end): " + e); }
    ntf_("opr", "Machine Schedule Plan", "run ended", ["WT " + v[1], v[5], operator || v[6]], null, String(v[1]).trim() ? { k: "wt", wt: String(v[1]).trim() } : null);
  } finally {
    lock.releaseLock();
  }
  return { row: oplogFmtRow_(outRow, Session.getScriptTimeZone()), minutes: minutes };
}

// p = {id, operator}  -> a run started by mistake becomes "Cancelled" (the row stays in the sheet)
function cancelOperatorRun_impl_(p) {
  acl_("opr", true, arguments);
  const id = String((p && p.id) || "").trim();
  const operator = String((p && p.operator) || "").trim().substring(0, 60);
  if (!id) throw new Error("Run ID not found");
  let outRow = null;
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = oplogSheet_();
    const row = oplogFindRow_(sh, id);
    if (row < 0) throw new Error("Run not found. Refresh the page and try again");
    const v = sh.getRange(row, 1, 1, OPLOG_HDR.length).getValues()[0];
    const status = String(v[13]).trim();
    if (status !== "Started" && status !== "Running") throw new Error("Only a Started run can be cancelled (current: " + status + ")");
    const nv = v.slice();
    const old = String(v[15] || "").trim();
    nv[13] = "Cancelled";
    nv[15] = (old ? old + " | " : "") + "Cancelled" + (operator ? " by " + operator : "");
    if (operator) nv[17] = operator;
    sh.getRange(row, 1, 1, OPLOG_HDR.length).setValues([nv]);
    outRow = nv;
    // Also undo that Start in the machine log
    try {
      opMachineLog_("Undo", { wt: String(v[1]).trim() || id, lot: String(v[2]).trim(), client: v[3], job: v[4],
        machine: String(v[5]).trim(), operator: operator, when: new Date(), remark: "Operator ne run cancel ki",
        startMs: Number(v[16]) || 0 });
    } catch (e) { Logger.log("machine log sync (cancel): " + e); }
    ntf_("opr", "Machine Schedule Plan", "run cancelled", ["WT " + v[1], v[5]]);
  } finally {
    lock.releaseLock();
  }
  return { row: oplogFmtRow_(outRow, Session.getScriptTimeZone()) };
}


// ============================================================
// EDIT / DELETE a run (from the "Operator runs" table)
// ============================================================
// p = {id, operator, machine, wt, lot, client, job, start, printed, remark, supervisor, shift}
function saveOperatorEdit_impl_(p) {
  acl_("opr", true, arguments);
  const id = String((p && p.id) || "").trim();
  const operator = String((p && p.operator) || "").trim().substring(0, 60);
  const machine = String((p && p.machine) || "").trim().substring(0, 40);
  const wt = String((p && p.wt) || "").trim();
  const lot = String((p && p.lot) || "").trim();
  const remark = String((p && p.remark) || "").trim().substring(0, 300);
  const start = opDate_(p && p.start);
  const pr = opNum_(p && p.printed);
  const supervisor = String((p && p.supervisor) || "").trim().substring(0, 60);
  const shift = String((p && p.shift) || "").trim().substring(0, 20);
  if (!id) throw new Error("Run ID not found");
  if (!operator) throw new Error("Enter the operator name");
  if (!machine) throw new Error("Select a machine");
  if (!start) throw new Error("Start time is not valid");
  if (start.getTime() > Date.now() + OP_FUTURE_MIN * 60000) throw new Error("Start time cannot be in the future");
  if (pr === "") throw new Error("Enter the Total Print Run");
  if (typeof pr !== "number" || pr < 0) throw new Error("Enter the Total Print Run as a number");
  if (!shift) throw new Error("Select a shift (DAY / NIGHT)");

  let outRow = null;
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = oplogSheet_();
    const row = oplogFindRow_(sh, id);
    if (row < 0) throw new Error("Run not found. Refresh the page and try again");
    const v = sh.getRange(row, 1, 1, OPLOG_HDR.length).getValues()[0];
    const status = String(v[13]).trim();
    const oldWt = String(v[1]).trim(), oldLot = String(v[2]).trim(), oldM = String(v[5]).trim(), oldMs = Number(v[16]) || 0;

    let client = String((p && p.client) || "").trim().substring(0, 120);
    let job = String((p && p.job) || "").trim().substring(0, 200);
    let manual = "Yes", wtOut = wt, lotOut = lot;
    if (wt) {
      const f = opRawFind_(wt, lot);
      if (f && f.ambiguous) throw new Error("WT " + wt + " has several lots (" + f.lots.join(", ") + "). Enter the Lot No.");
      if (f) {
        const jobChanged = oldWt.toUpperCase() !== String(f.wt).trim().toUpperCase() || oldLot !== String(f.lot || "").trim();
        if (jobChanged && MACH_ALLOW_FROM.indexOf(f.status) < 0)
          throw new Error("This job's status is \"" + f.status + "\", so it cannot be put on a machine");
        client = f.client; job = f.job; wtOut = f.wt; lotOut = f.lot; manual = "No";
      }
    }
    if (manual === "Yes" && (!client || !job)) throw new Error("Client and Job Name are required");
    const endV = v[9];
    if (endV instanceof Date && start.getTime() > endV.getTime()) throw new Error("Start time cannot be after the End time");

    const nv = v.slice();                                                       // one write instead of seven
    nv[1] = wtOut; nv[2] = lotOut; nv[3] = client; nv[4] = job; nv[5] = machine; nv[6] = operator;
    nv[7] = start; nv[14] = manual; nv[15] = remark; nv[16] = start.getTime();
    nv[19] = pr; nv[20] = supervisor; nv[21] = shift;
    if (endV instanceof Date) nv[12] = Math.max(0, Math.round((endV.getTime() - start.getTime()) / 60000));   // Time (min)
    sh.getRange(row, 1, 1, OPLOG_HDR.length).setValues([nv]);
    outRow = nv;

    // Keep MACHINE_LOG in step: only for a run that is still open and whose job / machine / start changed
    const open = status === "Started" || status === "Running";
    const changed = oldWt.toUpperCase() !== String(wtOut).trim().toUpperCase() || oldLot !== String(lotOut).trim() ||
                    oldM !== machine || oldMs !== start.getTime();
    if (open && changed) {
      try {
        opMachineLog_("Undo", { wt: oldWt || id, lot: oldLot, client: v[3], job: v[4], machine: oldM, operator: operator,
          when: new Date(), remark: "Run edited (old entry removed)", startMs: oldMs });
        opMachineLog_("Start", { wt: wtOut || id, lot: lotOut, client: client, job: job, machine: machine,
          operator: operator, when: start, rawM: "", rawS: "",
          remark: "Operator Start (edited) · total print run " + pr + " · " + shift + (remark ? " · " + remark : "") });
      } catch (e) { Logger.log("machine log sync (edit): " + e); }
    }
    ntf_("opr", "Machine Schedule Plan", "run edited", ["WT " + wt, machine, operator], null, wtOut ? { k: "wt", wt: String(wtOut) } : null,
      ntfDiff_([["Operator", v[6], operator], ["Machine", oldM, machine], ["WT", oldWt, wtOut], ["Lot", oldLot, lotOut], ["Start", v[7], start], ["Print run", v[19], pr], ["Shift", v[21], shift], ["Supervisor", v[20], supervisor], ["Remark", v[15], remark]]));
  } finally {
    lock.releaseLock();
  }
  return { row: oplogFmtRow_(outRow, Session.getScriptTimeZone()) };
}

// p = {id, operator}. The row is removed from OPERATOR_LOG. A run that is still open is also undone in MACHINE_LOG.
function deleteOperatorRun_impl_(p) {
  aclDel_("opr", arguments);
  const id = String((p && p.id) || "").trim();
  const operator = String((p && p.operator) || "").trim().substring(0, 60);
  if (!id) throw new Error("Run ID not found");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = oplogSheet_();
    const row = oplogFindRow_(sh, id);
    if (row < 0) throw new Error("Run not found. Refresh the page and try again");
    const v = sh.getRange(row, 1, 1, OPLOG_HDR.length).getValues()[0];
    const status = String(v[13]).trim();
    if (status === "Started" || status === "Running") {
      try {
        opMachineLog_("Undo", { wt: String(v[1]).trim() || id, lot: String(v[2]).trim(), client: v[3], job: v[4],
          machine: String(v[5]).trim(), operator: operator, when: new Date(), remark: "Run deleted",
          startMs: Number(v[16]) || 0 });
      } catch (e) { Logger.log("machine log sync (delete): " + e); }
    }
    sh.deleteRow(row);
    ntf_("opr", "Machine Schedule Plan", "run deleted", ["WT " + v[1], v[5]]);
  } finally {
    lock.releaseLock();
  }
  return { id: id };
}


// ============================================================
// PRODUCTION  ->  reads the sheet "Production" (read-only; nothing is written)
// The columns are found by their HEADER NAME, so their order in the sheet does not matter.
// Rows that only contain formula results (Month / Year / AVG) and no real data are skipped.
// ============================================================
const PRODN_SHEET = "Production";
const PRODN_COLS = ["DATE","Machine","WT. NO","REF","CLIENT NAME","JOB NAME","Farma No","SET","Printed Qty",
  "TOTAL PRODUCTION","Front/Back","Colour","REMARK","SHIFT","Month","Year","Job Status","AVG/SHIFT"];
const PRODN_REAL = [0, 1, 2, 4, 5, 8, 9];   // a row counts only if one of these is filled
const prodnNorm_ = s => String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, "");

// Reads the "Production" sheet and builds the rows the page needs (this is the slow part: it reads the whole sheet).
// Only the columns that are really used are read from the sheet, not the full width.
function prodnBuild_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(PRODN_SHEET);
  if (!sh) {
    const names = ss.getSheets().map(s => s.getName()).slice(0, 12).join(", ");
    throw new Error('Sheet "' + PRODN_SHEET + '" not found. Sheets in this file: ' + names);
  }
  const tz = Session.getScriptTimeZone();
  const updated = Utilities.formatDate(new Date(), tz, "dd/MM/yyyy HH:mm:ss");
  const last = sh.getLastRow(), lastCol = sh.getLastColumn();
  if (last < 2 || lastCol < 1) return { rows: [], missing: [], updated: updated };

  const head = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(prodnNorm_);
  const idx = PRODN_COLS.map(c => head.indexOf(prodnNorm_(c)));
  const missing = PRODN_COLS.filter((c, i) => idx[i] < 0);
  // OPTIONAL column: if the sheet has a "LOT NO" (or "LOT") column it is sent as the 19th value of every row; no warning if it is absent
  const lotIdx = head.findIndex(h => h === "lotno" || h === "lot" || h === "lotnumber");

  const used = idx.filter(i => i >= 0);
  if (lotIdx >= 0) used.push(lotIdx);
  if (!used.length) return { rows: [], missing: missing, hasLot: false, updated: updated };
  const lo = Math.min.apply(null, used), hi = Math.max.apply(null, used);
  const vals = sh.getRange(2, lo + 1, last - 1, hi - lo + 1).getValues();   // data rows only, from the first to the last used column

  const clean = (v, k) => {
    if (v instanceof Date) return Utilities.formatDate(v, tz, "yyyy-MM-dd");
    if (v == null) return "";
    if (typeof v !== "string") return v;
    v = v.trim();
    if (k === 0) {                                   // DATE typed as text: 21/09/2026 -> 2026-09-21
      const m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/.exec(v);
      if (m) return m[3] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[1]).slice(-2);
    }
    return v;
  };
  const rows = [];
  for (let r = 0; r < vals.length; r++) {
    const row = PRODN_COLS.map((c, k) => idx[k] >= 0 ? clean(vals[r][idx[k] - lo], k) : "");
    row.push(lotIdx >= 0 ? clean(vals[r][lotIdx - lo], -1) : "");
    if (PRODN_REAL.some(k => row[k] !== "" && row[k] !== 0)) rows.push(row);
  }
  return { rows: rows, missing: missing, hasLot: lotIdx >= 0, updated: updated };
}

// Old way (plain JSON, no cache). The page uses it only if the fast way below is not available.
function getProductionData() {
  aclRead_(arguments);
  return prodnBuild_();
}

// FAST way: the Production data is kept compressed (gzip + base64) in the server cache, like the main data.
// The cache is refreshed every 5 minutes by warmWebCache(), so the page almost never waits for the sheet.
// force = true (the Refresh button) ignores the cache and reads the sheet again.
const PRODN_CACHE_KEY = "wt_prodn1";
function prodnPut_() {
  const o = prodnBuild_();
  delete o.updated;                       // keeps the text identical while the data does not change, so the page can skip the redraw
  const z = zEncode_(o);
  try { zcachePutB64_(PRODN_CACHE_KEY, z, WEB_CACHE_TTL); } catch (e) { Logger.log("prodn cache: " + e); }
  return z;
}
function getProductionDataZ(force) {
  aclRead_(arguments);
  let z = force === true ? null : zcacheGetB64_(PRODN_CACHE_KEY);
  if (!z) z = prodnPut_();
  return { z: z };
}


// ============================================================
// WT FORM: the Print Job Work Ticket. One row per WT in the sheet "WT_FORM".
// (RAW_Data is NOT changed.) Page: tab "WT Form".
// ============================================================
const WTF_SHEET = "WT_FORM";
const WTF_HDR = ["WT No","Date","Machine","Client","Contact / Tel","Job Name","Product Category Type","Print Run","Wastage","No. of Col.",
  "Plates","Plates Qty","Notes","Paper GSM","Paper Quality","Paper Quantity","Job Size to Print","Paper","Paper Location",
  "Binding","Lamination","Varnish / UV","Dummy / Ferro / Block Size","Delivery Date","Remarks","Printed By","WT Prepared By","Saved At","Saved By",
  "No. of Pantone Col.","Front Col.","Back Col.","Front Pantone Col.","Back Pantone Col.","No. of Pages","Paper Size","Other Finishing"];   // added LAST so the existing tickets / columns stay exactly as they are (the page shows it next to "No. of Col.")

function wtfSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(WTF_SHEET);
  if (sh && isReady_(WTF_SHEET, WTF_HDR.length)) return wrapSheet_(sh, WTF_SHEET, WTF_HDR);
  if (!sh) {
    sh = ss.insertSheet(WTF_SHEET);
    const H = layoutHdr_(WTF_SHEET, WTF_HDR);
    if (sh.getMaxColumns() < H.length) sh.insertColumnsAfter(sh.getMaxColumns(), H.length - sh.getMaxColumns());
    sh.getRange(1, 1, 1, H.length).setValues([H])
      .setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
    widthByName_(sh, { "WT No": 90, "Client": 180, "Job Name": 240, "Notes": 260, "Remarks": 240 });
  }
  if (sh.getMaxColumns() < WTF_HDR.length) sh.insertColumnsAfter(sh.getMaxColumns(), WTF_HDR.length - sh.getMaxColumns());
  for (let c = 1; c <= WTF_HDR.length; c++) {
    if (String(sh.getRange(1, c).getValue()).trim() === "")
      sh.getRange(1, c).setValue(WTF_HDR[c - 1]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
  }
  fmtByName_(sh, { "WT No": "@", "Date": "dd/MM/yyyy", "Delivery Date": "dd/MM/yyyy", "Saved At": "dd/MM/yyyy HH:mm" });   // WT numbers stay text (no lost zeros)
  markReady_(WTF_SHEET, WTF_HDR.length);
  return wrapSheet_(sh, WTF_SHEET, WTF_HDR);
}

function wtfRow_(v, rowNum, tz) {
  const t = x => (x == null ? "" : String(x));
  const o = v.slice(0, 29).map(t);
  o[1] = dlogDate_(v[1], tz);
  o[23] = dlogDate_(v[23], tz);
  o[27] = (v[27] instanceof Date) ? Utilities.formatDate(v[27], tz, "dd/MM/yyyy HH:mm") : t(v[27]);
  o.push(rowNum);        // index 29 = sheet row (unchanged)
  o.push(t(v[29]), t(v[30]), t(v[31]), t(v[32]), t(v[33]), t(v[34]), t(v[35]), t(v[36]));   // 37 = Other Finishing (added last); 30 = Pantone, 31 = Front Col., 32 = Back Col., 33 = Front Pantone, 34 = Back Pantone, 35 = No. of Pages, 36 = Paper Size
  return o;
}

// newest first
function getWtForms() {
  aclRead_(arguments);
  const tz = Session.getScriptTimeZone();
  const sh = wtfSheet_();
  const last = sh.getLastRow();
  if (last < 2) return { rows: [] };
  const vals = sh.getRange(2, 1, last - 1, WTF_HDR.length).getValues();
  const rows = [];
  for (let i = vals.length - 1; i >= 0 && rows.length < 1000; i--) {
    if (!String(vals[i][0]).trim() && !String(vals[i][3]).trim() && !String(vals[i][5]).trim()) continue;
    try { rows.push(wtfRow_(vals[i], i + 2, tz)); } catch (e) {}      // one damaged row must not hide all the other tickets
  }
  return { rows: rows };
}

function wtfDate_(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "").trim());
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : "";
}

// p = {rid, f:{wt,date,machine,client,contact,job,type,print_run,wastage,colours,plates,plates_qty,notes,
//      paper_details,paper_quality,paper_qty,job_size,paper_src,paper_loc,binding,lamination,varnish,dummy,
//      delivery,remarks,printed_by,prepared_by,pantone,col_front,col_back,pan_front,pan_back,pages,paper_size}}
function saveWtForm_impl_(p) {
  acl_("wtf", true, arguments);
  const f = (p && p.f) || {};
  const s = (k, n) => String(f[k] == null ? "" : f[k]).trim().substring(0, n || 300);
  const wt = s("wt", 40);
  if (!wt) throw new Error("Enter the WT No");
  if (!wtfDate_(s("date"))) throw new Error("Select the date");
  if (!s("client")) throw new Error("Enter the Client name");
  if (!s("job", 300)) throw new Error("Enter the Job's name");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  let outRow = null, target = -1;
  try {
    const tz = Session.getScriptTimeZone();
    const sh = wtfSheet_();
    const last = sh.getLastRow();
    // one ticket per WT
    const col = last >= 2 ? sh.getRange(2, 1, last - 1, 1).getValues() : [];
    const key = wt.toUpperCase();
    let dup = -1;
    for (let i = 0; i < col.length; i++) { if (String(col[i][0]).trim().toUpperCase() === key) { dup = i + 2; break; } }
    const rid = parseInt(p && p.rid, 10);
    if (rid >= 2 && rid <= last) {
      if (dup > 0 && dup !== rid) throw new Error("WT " + wt + " already has a ticket (row " + dup + "). Open it with Edit.");
      target = rid;
    } else {
      if (dup > 0) throw new Error("WT " + wt + " already has a ticket (row " + dup + "). Open it with Edit.");
      target = Math.max(last, 1) + 1;
    }
    const oldRow = (rid >= 2 && rid <= last) ? sh.getRange(target, 1, 1, WTF_HDR.length).getValues()[0] : null;      // for "what changed"
    const rec = [wt, wtfDate_(s("date")), s("machine", 60), s("client", 200), s("contact", 120), s("job", 300), s("type", 60),
      s("print_run", 80), s("wastage", 80), s("colours", 60), s("plates", 40), s("plates_qty", 80), s("notes", 3000),
      s("paper_details", 300), s("paper_quality", 200), s("paper_qty", 120), s("job_size", 120), s("paper_src", 40), s("paper_loc", 120),
      s("binding", 200), s("lamination", 200), s("varnish", 200), s("dummy", 200), wtfDate_(s("delivery")), s("remarks", 1000),
      s("printed_by", 1500), s("prepared_by", 120), new Date(), Session.getActiveUser().getEmail() || "", s("pantone", 60),
      s("col_front", 60), s("col_back", 60), s("pan_front", 60), s("pan_back", 60), s("pages", 60), s("paper_size", 60), s("other_fin", 200)];
    sh.getRange(target, 1, 1, rec.length).setValues([rec]);
    outRow = wtfRow_(rec, target, tz);
    ntf_("wtf", "WT Form", rid >= 2 && rid <= last ? "ticket updated" : "new ticket", ["WT " + wt, s("client"), s("job", 60)], null, { k: "wtf", wt: wt },
      oldRow ? ntfDiff_(rec.map((nv, i) => [WTF_HDR[i], oldRow[i], nv]).filter((x, i) => i !== 27 && i !== 28), 6) : "");
  } finally {
    lock.releaseLock();
  }
  return { row: outRow, rid: target };
}

// p = {rid, wt}
function deleteWtForm_impl_(p) {
  aclDel_("wtf", arguments);
  const rid = parseInt(p && p.rid, 10);
  const wt = String((p && p.wt) || "").trim().toUpperCase();
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  let removed = -1;
  try {
    const sh = wtfSheet_();
    if (!(rid >= 2 && rid <= sh.getLastRow())) throw new Error("Ticket not found. Refresh the page and try again.");
    if (String(sh.getRange(rid, 1).getValue()).trim().toUpperCase() !== wt)
      throw new Error("This ticket has changed. Refresh the page and try again.");
    sh.deleteRow(rid);
    removed = rid;
    ntf_("wtf", "WT Form", "ticket deleted", ["WT " + wt]);
  } finally {
    lock.releaseLock();
  }
  return { removed: removed };
}


// ============================================================
// DROPDOWN LISTS of the WT Form  ->  sheet "DROPDOWN_LISTS"
// One row per option: Field | Option | Updated At | Updated By.  The page edits it with "Manage lists",
// and it can also be edited directly in the sheet (add / rename / delete / re-order the rows).
// A field that has no rows yet shows the page's own suggestions. The form always still accepts a typed value.
// ============================================================
const DDL_SHEET = "DROPDOWN_LISTS";
const DDL_HDR = ["Field", "Option", "Updated At", "Updated By"];
// field keys used by the page: machine, client, type, colours, pantone, paper_quality, binding, lamination, varnish, operator (Production Process Tracking)
const DDL_FIELDS = ["machine", "client", "type", "colours", "pantone", "paper_gsm", "paper_quality", "paper_size", "binding", "lamination", "varnish", "other_finishing", "operator", "process"];

function ddlSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(DDL_SHEET);
  if (!sh) {
    sh = ss.insertSheet(DDL_SHEET);
    sh.getRange(1, 1, 1, DDL_HDR.length).setValues([DDL_HDR])
      .setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
    sh.setColumnWidth(1, 130); sh.setColumnWidth(2, 260); sh.setColumnWidth(3, 140); sh.setColumnWidth(4, 200);
  }
  sh.getRange("A:B").setNumberFormat("@");                 // options such as 4 or 1/2 stay text
  sh.getRange("C:C").setNumberFormat("dd/MM/yyyy HH:mm");
  return sh;
}

// first-time default options: written ONCE per field, and only for a field that has no rows yet.
// After that the sheet / "Manage lists" is the master (a deleted or edited list is never re-created).
const DDL_SEED = {
  binding: ["Perfect Binding", "Saddle Stitching", "Section Sewing", "Case Binding (Hardcover)", "Spiral Binding", "Wire-O Binding (Wiro)", "Centre Pin Binding", "Other"],
  lamination: ["Gloss", "Matte", "Thermal Gloss", "Thermal Matte", "Soft Touch", "Anti-Scratch Matte", "Holographic", "Metallic Gold", "Metallic Silver", "Velvet", "Textured", "Other"],
  varnish: ["Gloss Varnish", "Matt Varnish", "Gloss UV", "Matt UV", "Spot UV", "Texture UV", "Hybrid UV", "Other"],
  paper_size: ["12x18", "13x19", "18x23", "19x25", "20x30", "22x28", "22x30", "23x36", "24x36", "25x36", "25x38", "27x39", "28x40", "30x40", "31x43", "36x46"],   // sheet sizes (inches) used in offset printing; the form also accepts any typed size
  other_finishing: ["None", "Die-cutting", "Foil Stamping", "Embossing", "Pasting", "Window Patching", "Gumming"],   // same options as the Sales form
  paper_gsm: ["54", "60", "70", "80", "90", "100", "115", "120", "130", "150", "170", "200", "210", "230", "250", "270", "300", "350", "400", "450"]   // paper GSM used in offset printing (the form also accepts any typed value)
};
function ddlSeed_(sh) {
  const props = PropertiesService.getScriptProperties();
  const readDone = function () {
    let d = [];
    try { d = JSON.parse(props.getProperty("ddl_seeded") || "[]"); } catch (e) { d = []; }
    if (props.getProperty("ddl_seed_v1")) { ["binding", "lamination"].forEach(function (f) { if (d.indexOf(f) < 0) d.push(f); }); }   // seeded by the first version
    return d;
  };
  if (Object.keys(DDL_SEED).every(function (f) { return readDone().indexOf(f) >= 0; })) return;
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const done = readDone();
    const todo = Object.keys(DDL_SEED).filter(function (f) { return done.indexOf(f) < 0; });
    if (!todo.length) return;
    const last = sh.getLastRow();
    const have = {};
    if (last >= 2) sh.getRange(2, 1, last - 1, 1).getValues().forEach(function (r) { have[String(r[0]).trim()] = 1; });
    const now = new Date(), by = Session.getActiveUser().getEmail() || "", rows = [];
    todo.forEach(function (f) {
      if (!have[f]) DDL_SEED[f].forEach(function (o) { rows.push([f, o, now, by]); });
      done.push(f);
    });
    if (rows.length) sh.getRange(Math.max(last, 1) + 1, 1, rows.length, 4).setValues(rows);
    props.setProperty("ddl_seeded", JSON.stringify(done));
  } finally {
    lock.releaseLock();
  }
}

// -> { lists: { machine: [...], client: [...], ... } }   (only fields that have rows; an empty list is allowed)
function getDropdownLists() {
  aclRead_(arguments);
  const sh = ddlSheet_();
  ddlSeed_(sh);
  const last = sh.getLastRow();
  const lists = {};
  if (last < 2) return { lists: lists };
  const vals = sh.getRange(2, 1, last - 1, 2).getValues();
  vals.forEach(function (r) {
    const f = String(r[0]).trim();
    if (DDL_FIELDS.indexOf(f) < 0) return;
    if (!lists[f]) lists[f] = [];
    const o = String(r[1]).trim();
    if (o && lists[f].indexOf(o) < 0) lists[f].push(o);
  });
  return { lists: lists };
}

// p = {field, values:[...]}  -> replaces the whole list of that field (order kept, duplicates / blanks removed)
function saveDropdownList_impl_(p) {
  aclAny_(["wtf", "opr", "ppt"], true, arguments);
  const field = String((p && p.field) || "").trim();
  if (DDL_FIELDS.indexOf(field) < 0) throw new Error("Unknown list: " + field);
  const seen = {}, out = [];
  ((p && p.values) || []).forEach(function (v) {
    let t = String(v == null ? "" : v).trim().substring(0, 120);
    if (field === "process") t = t.toUpperCase();       // process names are saved in capitals
    if (!t) return;
    const k = t.toLowerCase();
    if (seen[k]) return;
    seen[k] = 1; out.push(t);
  });
  if (out.length > 3000) throw new Error("A list can have at most 3000 options.");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = ddlSheet_();
    const last = sh.getLastRow();
    const all = last >= 2 ? sh.getRange(2, 1, last - 1, 4).getValues() : [];
    const keep = all.filter(function (r) { return String(r[0]).trim() !== field; });
    const now = new Date(), by = Session.getActiveUser().getEmail() || "";
    const mine = (out.length ? out : [""]).map(function (o) { return [field, o, now, by]; });   // an emptied list keeps one blank row so it stays "managed"
    const rows = keep.concat(mine);
    if (last >= 2) sh.getRange(2, 1, last - 1, 4).clearContent();
    sh.getRange(2, 1, rows.length, 4).setValues(rows);
  } finally {
    lock.releaseLock();
  }
  return { field: field, values: out };
}


// ============================================================
// PRODUCTION PROCESS TRACKING  ->  sheet "PROCESS_LOG"
// Every process entry (WT + Lot + Process + Sheets + Pieces + Machine + Operator) is its OWN row.
// New entries are only added. An entry can be EDITED (what changed is written in "Edit Log")
// or DELETED (the row is really deleted from the sheet).
// RAW_Data, DELIVERY_LOG, OPERATOR_LOG, MACHINE_LOG and Production are only READ (never changed) by this module.
// Page: tab "PRODUCTION PROCESS TRACKING".
// ============================================================
const PLOG_SHEET = "PROCESS_LOG";
const PLOG_HDR = ["Entry ID","WT Number","Lot Number","Process","Sheets Processed","Pieces Produced",
  "Machine","Operator","Remarks","Entry Timestamp","Entered By","Submit Token",
  "Last Edited","Edit Log","Deleted On","Deleted By","Plan Job Ref","Waste Qty","Source","Forma","Pages","Side"];
// "Source" = the section of the page where the entry was ADDED: one of the three names below. (Older entries have it empty.)
// Who edited an entry and from which section is written in "Edit Log".
const PLOG_SRC = { ppt: "Process Tracking", mcn: "Machine Console", kun: "Kundli Console", qpr: "Quick Print Entry", rte: "Route & Follow-up" };
const plogSrc_ = k => PLOG_SRC[String(k == null ? "" : k).toLowerCase()] || "";
// the existing status names (spelling must not change)
const PLOG_PROCS = ["PENDING","IN PRINT","LAMINATION","BINDING","FOILING","DIE-CUTING","PASTING",
  "DELIVERED","PART DELIVERY","PRINTED","DESIGN","UV","GUMMING","PART BILL","FULL BILL",
  "PROOF SENT","CLIENT APPROVED","PLATE READY","PAPER CUTTING","FOLDING","CREASING","STITCHING","PACKING"];
// (no process is blocked any more: DELIVERED / PART DELIVERY / PART BILL / FULL BILL can be entered too.
//  The page does not add their quantity to the production totals - delivery quantities come from DELIVERY_LOG.)
const PLOG_BLOCKED = [];
// these two may be saved without any quantity (e.g. "design finished")
const PLOG_NOQTY = ["PENDING","DESIGN"];

function plogSheet_() { return SHEET_MEMO_.plog || (SHEET_MEMO_.plog = plogSheetOpen_()); }
function plogSheetOpen_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(PLOG_SHEET);
  if (sh && isReady_(PLOG_SHEET, PLOG_HDR.length + "p2")) return wrapSheet_(sh, PLOG_SHEET, PLOG_HDR);
  if (!sh) {
    sh = ss.insertSheet(PLOG_SHEET);
    const H = layoutHdr_(PLOG_SHEET, PLOG_HDR);
    if (sh.getMaxColumns() < H.length) sh.insertColumnsAfter(sh.getMaxColumns(), H.length - sh.getMaxColumns());
    sh.getRange(1, 1, 1, H.length).setValues([H])
      .setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
    widthByName_(sh, { "Entry ID": 150, "WT Number": 110, "Lot Number": 90, "Plan Job Ref": 130, "Process": 130, "Sheets Processed": 130, "Pieces Produced": 130, "Machine": 140, "Operator": 140,
      "Remarks": 260, "Entry Timestamp": 150, "Entered By": 200, "Source": 150, "Submit Token": 170, "Last Edited": 150, "Edit Log": 320, "Deleted On": 150, "Deleted By": 160 });
  }
  {                                                           // "Waste Qty" belongs right after "Pieces Produced" (not at the end)
    const hd = sheetHead_(sh), pi = hd.indexOf("Pieces Produced"), wi = hd.indexOf("Waste Qty");
    if (pi >= 0 && wi < 0) {
      sh.insertColumnAfter(pi + 1);
      sh.getRange(1, pi + 2).setValue("Waste Qty").setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
      sh.setColumnWidth(pi + 2, 130);
    } else if (pi >= 0 && wi >= 0 && wi !== pi + 1) {
      sh.moveColumns(sh.getRange(1, wi + 1, sh.getMaxRows(), 1), pi + 2);
    }
  }
  // an older sheet (12 columns): add the missing headers
  const fc = PLOG_HDR.length;
  if (sh.getMaxColumns() < fc) sh.insertColumnsAfter(sh.getMaxColumns(), fc - sh.getMaxColumns());
  for (let c = 1; c <= fc; c++) {
    if (String(sh.getRange(1, c).getValue()).trim() === "")
      sh.getRange(1, c).setValue(PLOG_HDR[c - 1]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
  }
  fmtByName_(sh, { "WT Number": "@", "Lot Number": "@", "Pages": "@", "Entry Timestamp": "dd/MM/yyyy HH:mm", "Last Edited": "dd/MM/yyyy HH:mm", "Deleted On": "dd/MM/yyyy HH:mm" });   // WT and Lot stay text (no 001 -> 1)
  markReady_(PLOG_SHEET, PLOG_HDR.length + "p2");
  return wrapSheet_(sh, PLOG_SHEET, PLOG_HDR);
}

// one sheet row -> [0 id, 1 wt, 2 lot, 3 process, 4 sheets, 5 pieces, 6 machine, 7 operator, 8 remarks,
//                   9 time text, 10 time ms, 11 entered by, 12 last edited text, 13 edit log, 14 plan job ref, 15 waste, 16 source (section)]
function plogOut_(v, tz) {
  const fmt = d => d instanceof Date ? Utilities.formatDate(d, tz, "dd/MM/yyyy HH:mm") : String(d || "");
  const n = x => (x === "" || x == null) ? "" : (isNaN(Number(x)) ? "" : Number(x));
  return [String(v[0]), String(v[1]).trim(), String(v[2] == null ? "" : v[2]).trim(), String(v[3]).trim(),
    n(v[4]), n(v[5]), String(v[6] || "").trim(), String(v[7] || "").trim(), String(v[8] || ""),
    fmt(v[9]), v[9] instanceof Date ? v[9].getTime() : 0, String(v[10] || ""), fmt(v[12]), String(v[13] || ""), String(v[16] || ""), n(v[17]), String(v[18] || ""),
    String(v[19] || ""), String(v[20] || ""), String(v[21] || "")];   // 17 forma, 18 pages of the forma, 19 side (F / B / F+B)
}
const plogDeleted_ = v => String(v[14] == null ? "" : v[14]).trim() !== "";

// all process entries (oldest first, as saved). Deleted entries are not sent.
function getProcessData() {
  aclRead_(arguments);
  const sh = plogSheet_();
  const tz = Session.getScriptTimeZone();
  const last = sh.getLastRow();
  const rows = [];
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, PLOG_HDR.length).getValues().forEach(v => {
      if (String(v[0]).trim() && String(v[1]).trim() && !plogDeleted_(v)) rows.push(plogOut_(v, tz));
    });
  }
  return { rows: rows, procs: PLOG_PROCS, blocked: PLOG_BLOCKED };
}

// Checks one entry (shared by Save and Edit). Returns the clean values; throws a clear error otherwise.
// WT + Lot must exist in RAW_Data (read-only) and must not be Cancelled.
// the built-in process names + the ones added in "Manage lists" (sheet DROPDOWN_LISTS)
function plogProcs_() {
  const out = PLOG_PROCS.slice(), sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(DDL_SHEET);
  if (sh && sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(r => {
    const x = String(r[1]).trim().toUpperCase();
    if (String(r[0]).trim() === "process" && x && out.indexOf(x) < 0) out.push(x);
  });
  return out;
}
// kept = the process already saved on this entry / planned job (stays valid even if it was removed from the list)
// is this WT already in the machine plan (a temporary job started on the Machine Console)?
function plogTempPlan_(wt) {
  try { return mpAll_().some(x => !x.removed && x.o.wt.toUpperCase() === String(wt).toUpperCase()); } catch (e) { return false; }
}
function plogCheck_(p, kept) {
  const wt = String(p.wt || "").trim();
  let lot = String(p.lot == null ? "" : p.lot).trim();
  const proc = String(p.process || "").trim().toUpperCase();
  if (!wt) throw new Error("Enter the WT Number");
  if (plogProcs_().indexOf(proc) < 0 && proc !== String(kept || "").trim().toUpperCase() && !(rtProcOk_(proc) && routeHasProc_(wt, lot, proc))) throw new Error("Select a Process from the list");
  if (PLOG_BLOCKED.indexOf(proc) >= 0)
    throw new Error(proc + " is managed in Delivery Schedule Plan / billing, not in Production Process Tracking");
  const num = (v, label) => {
    const s = String(v == null ? "" : v).trim().replace(/,/g, "");
    if (s === "") return "";
    const x = Number(s);
    if (isNaN(x) || x < 0) throw new Error(label + " must be a number (0 or more)");
    return x;
  };
  const sheets = num(p.sheets, "Sheets Processed");
  const pieces = num(p.pieces, "Pieces Produced");
  const waste = num(p.waste, "Waste Qty");
  // Quantity (Sheets or Pieces) is OPTIONAL now: an entry can be saved without any quantity.
  let live = rawIndex_();
  let wi = live[wt.toUpperCase()];
  if (!wi) { live = rawIndex_(true); wi = live[wt.toUpperCase()]; }
  if (!wi) {
    // TEMPORARY WT: it is not in RAW_Data (yet). Allowed from the Machine Console WT box (p.temp) and for later entries of a job that is already in the plan.
    if ((p.temp === true || p.temp === "1" || plogTempPlan_(wt)) && /^[A-Za-z0-9][A-Za-z0-9 ._\/\-]{0,29}$/.test(wt)) {
      if (!lot) lot = "1";                                                          // Lot is optional: 1 by default
      return { wt: wt, lot: lot, proc: proc, sheets: sheets, pieces: pieces, waste: waste,
               machine: String(p.machine || "").trim().substring(0, 80), operator: String(p.operator || "").trim().substring(0, 80), remarks: String(p.remarks || "").trim().substring(0, 500) };
    }
    throw new Error('WT "' + wt + '" was not found in RAW_Data');
  }
  if (!lot) {
    if (wi.lots.length > 1) throw new Error("WT " + wt + " has several lots (" + wi.lots.join(", ") + "). Select the Lot Number.");
    if (wi.lots.length === 1) lot = wi.lots[0];
  }
  const raw = live[wt.toUpperCase() + "|" + lot];
  if (!raw) throw new Error('Lot "' + lot + '" does not exist under WT ' + wt + (wi.lots.length ? " (lots: " + wi.lots.join(", ") + ")" : ""));
  if (String(raw.status || "").trim() === "Cancelled") throw new Error("WT " + wt + (lot ? " / Lot " + lot : "") + " is Cancelled");
  return { wt: wt, lot: lot, proc: proc, sheets: sheets, pieces: pieces, waste: waste,
           machine: String(p.machine || "").trim().substring(0, 80),
           operator: String(p.operator || "").trim().substring(0, 80),
           remarks: String(p.remarks || "").trim().substring(0, 500) };
}

// p = {wt, lot, process, sheets, pieces, machine, operator, remarks, token}
// Checks the WT + Lot against RAW_Data, then appends ONE new row. Nothing existing is changed.
function saveProcessEntry_impl_(p) {
  aclAny_(["ppt", "opr"], true, arguments);
  p = p || {};
  const token = String(p.token || "").trim().substring(0, 60);
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  let out;
  try {
    const tz = Session.getScriptTimeZone();
    // entry made from Machine Schedule Plan: WT, Lot and Machine always come from the planned job, never from the page
    const ref = String(p.planRef || "").trim();
    const job = ref ? mpFind_(ref) : null;
    if (ref) {
      if (!job) throw new Error("This planned job was not found. Refresh the page.");
      p = Object.assign({}, p, { wt: job.o.wt, lot: job.o.lot, machine: job.o.machine }, job.o.proc ? { process: job.o.proc } : {});
      if (!String(p.operator || "").trim()) throw new Error("Enter the Operator");
    }
    const c = plogCheck_(p, job && job.o.proc);
    const sh = plogSheet_();
    const last = sh.getLastRow();
    const email = Session.getActiveUser().getEmail() || "";
    // --- duplicate protection: look at the most recent rows only ---
    if (last >= 2) {
      const n = Math.min(last - 1, 200);
      const recent = sh.getRange(last - n + 1, 1, n, PLOG_HDR.length).getValues();
      const now = Date.now();
      for (let i = recent.length - 1; i >= 0; i--) {
        const v = recent[i];
        if (token && String(v[11]) === token) {                                                 // the same form was sent twice
          if (job && job.o.status === "PENDING") mpSetStatus_(job, "RUNNING", String(v[7]), "Production started");
          return { dup: true, row: plogOut_(v, tz), plan: job ? job.o : null };
        }
        if (plogDeleted_(v)) continue;
        const t = v[9] instanceof Date ? v[9].getTime() : 0;
        if (t && now - t < 30000 && String(v[1]).trim().toUpperCase() === c.wt.toUpperCase() && String(v[2]).trim() === c.lot &&
            String(v[3]).trim() === c.proc && String(v[4]) === String(c.sheets) && String(v[5]) === String(c.pieces) &&
            String(v[6] || "").trim() === c.machine && String(v[7] || "").trim() === c.operator)
          throw new Error("The same entry was saved a few seconds ago. It was NOT saved again.");
      }
    }
    if (job && job.o.status === "COMPLETED") throw new Error("This job is COMPLETED. Reopen it before adding production.");
    if (job && job.o.status === "HOLD") throw new Error("This job is on HOLD. Resume it first.");
    const id = "PE-" + Utilities.formatDate(new Date(), tz, "yyMMdd-HHmmss") + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
    const link = ref || mpAutoLink_(c);                         // entry typed in Update Work (no planned job): tie it to a Machine Plan job
    const rec = [id, c.wt, c.lot, c.proc, c.sheets, c.pieces, c.machine, c.operator, c.remarks, atOr_(p), email || c.operator, token, "", "", "", "", link, c.waste, plogSrc_(p.src) || PLOG_SRC.ppt];
    sh.getRange(Math.max(last, 1) + 1, 1, 1, rec.length).setValues([rec]);
    if (job && job.o.status === "PENDING") mpSetStatus_(job, "RUNNING", c.operator, "Production started");     // only after the entry is saved
    if (job && c.proc === "PRINTED" && job.o.status !== "COMPLETED") { if (!job.v[23]) job.v[23] = new Date(); mpSetStatus_(job, "COMPLETED", c.operator, "Printed (production entry)"); }   // PRINTED = the job is finished, same as Machine Console / Quick Print
    out = { dup: false, row: plogOut_(rec, tz), plan: job ? job.o : null };
    ntf_("ppt", "Process Tracking", "new entry", ["WT " + c.wt, c.proc, c.operator], null, { k: "ppt", id: id, wt: c.wt, lot: c.lot }, "Sheets " + c.sheets + " · Pieces " + c.pieces);
  } finally {
    lock.releaseLock();
  }
  return out;
}

// Entry typed in Update Work without a planned job: link it to the Machine Plan job of the same WT + Lot (the one on the same machine first)
// and make it RUNNING, or - if the job was never planned - create a RUNNING job for today on that machine. So the job shows under Running
// in Day View and its status (Hold / Complete) can be changed there. Called only while the script lock is held.
// Any problem here must never stop the entry from being saved: then the entry is saved without a link.
function mpAutoLink_(c) {
  try {
    // SIMPLE RULE: only a PRINTING entry (IN PRINT / PRINTED) touches the Machine Schedule Plan.
    // UV / Lamination / Binding / Packing ... entries never start, create or link a printing-machine job
    // (before, they made a phantom RUNNING job on the machine and it showed in Machine Console).
    const isPrinted = c.proc === "PRINTED";
    if (!isPrinted && c.proc !== "IN PRINT") return "";
    const wtU = c.wt.toUpperCase(), all = mpAll_();
    const cand = all.filter(x => !x.removed && x.o.wt.toUpperCase() === wtU && x.o.lot === c.lot && x.o.status !== "COMPLETED");
    const x = cand.find(y => y.o.machine === c.machine) || cand[0];
    if (x) {
      if (isPrinted) { if (!x.v[23]) x.v[23] = new Date(); mpSetStatus_(x, "COMPLETED", c.operator, "Printed (Update Work entry)"); }
      else if (x.o.status !== "RUNNING") mpSetStatus_(x, "RUNNING", c.operator, x.o.status === "HOLD" ? "Resumed by an entry" : "Production started");
      return x.o.ref;
    }
    if (!c.machine) return "";
    const raw = rawIndex_()[wtU + "|" + c.lot] || rawIndex_(true)[wtU + "|" + c.lot];        // SPEED: the sheet is read only if the cached index does not have it
    if (!raw) return "";
    const tz = Session.getScriptTimeZone(), now = new Date(), who = mpWho_(c.operator);
    const hr = Number(Utilities.formatDate(now, tz, "H")), shift = (hr >= 8 && hr < 20) ? "DAY" : "NIGHT";     // same DAY / NIGHT rule as Machine Console
    const ref = "MPJ-" + Utilities.getUuid().replace(/-/g, "").slice(0, 12).toUpperCase(), date = Utilities.formatDate(now, tz, "yyyy-MM-dd");
    const pri = all.filter(y => !y.removed && y.o.date === date && y.o.machine === c.machine && y.o.shift === shift).length + 1;
    const st = isPrinted ? "COMPLETED" : "RUNNING";
    mpAppend_("PLAN", [[ref, date, c.machine, shift, c.wt, c.lot, raw.job, raw.oq, "", pri, st, now, who, now, who, "", "", "", "", "Created from an Update Work entry", "", "", "", now, isPrinted ? now : "", isPrinted ? "Manual" : ""]]);
    mpAppend_("STA", [[now, ref, c.wt, c.lot, "", st, who, "Created from an Update Work entry"]]);
    return ref;
  } catch (e) { Logger.log("mpAutoLink_: " + e); return ""; }
}

// finds the sheet row of an Entry ID (column A)
function plogFindRow_(sh, id) {
  const last = sh.getLastRow();
  if (last < 2) return -1;
  const ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]).trim() === id) return i + 2;
  return -1;
}

// p = {id, wt, lot, process, sheets, pieces, machine, operator, remarks, by}
// EDIT: the same checks as Save. Entry ID and the original Entry Timestamp stay; what was changed is written in "Edit Log".
function updateProcessEntry_impl_(p) {
  aclAny_(["ppt", "opr"], true, arguments);
  p = p || {};
  const id = String(p.id || "").trim();
  if (!id) throw new Error("Entry not found");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  let out;
  try {
    const tz = Session.getScriptTimeZone();
    const sh = plogSheet_();
    const row = plogFindRow_(sh, id);
    if (row < 0) throw new Error("Entry not found. Refresh the page and try again.");
    const v = sh.getRange(row, 1, 1, PLOG_HDR.length).getValues()[0];
    if (plogDeleted_(v)) throw new Error("This entry was deleted. Refresh the page.");
    if (String(v[16] || "")) p = Object.assign({}, p, { wt: String(v[1]), lot: String(v[2]), machine: String(v[6]) });   // linked to a plan
    const c = plogCheck_(p, v[3]);
    const old = { wt: String(v[1]).trim(), lot: String(v[2] == null ? "" : v[2]).trim(), proc: String(v[3]).trim(),
      sheets: v[4], pieces: v[5], machine: String(v[6] || "").trim(), operator: String(v[7] || "").trim(), remarks: String(v[8] || ""), waste: v[17] };
    const ch = [];
    const cmp = (label, a, b) => { if (String(a == null ? "" : a) !== String(b == null ? "" : b)) ch.push(label + ": " + (String(a) || "–") + " → " + (String(b) || "–")); };
    cmp("WT", old.wt.toUpperCase(), c.wt.toUpperCase()); cmp("Lot", old.lot, c.lot); cmp("Process", old.proc, c.proc);
    cmp("Waste", old.waste, c.waste); cmp("Sheets", old.sheets, c.sheets); cmp("Pieces", old.pieces, c.pieces);
    cmp("Machine", old.machine, c.machine); cmp("Operator", old.operator, c.operator); cmp("Remarks", old.remarks, c.remarks);
    if (!ch.length) return { nochange: true, row: plogOut_(v, tz) };
    const who = Session.getActiveUser().getEmail() || String(p.by || "").trim().substring(0, 80) || "unknown";
    const stamp = Utilities.formatDate(new Date(), tz, "dd/MM/yyyy HH:mm") + " " + who + " · from Process Tracking — " + ch.join("; ");
    v[1] = c.wt; v[2] = c.lot; v[3] = c.proc; v[4] = c.sheets; v[5] = c.pieces; v[6] = c.machine; v[7] = c.operator; v[8] = c.remarks; v[17] = c.waste;
    v[12] = new Date();
    v[13] = (String(v[13] || "") ? String(v[13]) + " | " : "") + stamp;
    if (String(v[13]).length > 1500) v[13] = String(v[13]).slice(-1500);
    sh.getRange(row, 1, 1, PLOG_HDR.length).setValues([v]);
    out = { nochange: false, row: plogOut_(v, tz) };
    ntf_("ppt", "Process Tracking", "entry updated", ["WT " + c.wt, c.proc, c.operator], null, { k: "ppt", id: id, wt: c.wt, lot: c.lot }, ch.map(s => s.replace(": ", " ")).join(" · ").substring(0, 400));
  } finally {
    lock.releaseLock();
  }
  return out;
}

// THE ONE PLACE where a process entry is removed. Every section (Process Tracking "Delete entry", Quick Print undo / delete) calls it, so they all behave the same:
// 1) the row is REALLY deleted from PROCESS_LOG; 2) the planned job (MACHINE_PLAN) is put right, so it does not stay in the Day View:
//    - a COMPLETED job that has no PRINTED entry left goes back to PENDING (RUNNING if other entries remain); a job that Quick Print itself added to the plan is deleted from the plan;
//    - a RUNNING / HOLD job whose only entry was deleted goes back to PENDING.
// v = the row values read BEFORE the delete. Returns { job: the plan job as it is now (or null), gone: Job Ref of a plan job that was deleted (or "") }.
function plogRemoveEntry_(sh, row, v, who, note) {
  sh.deleteRow(row);                                                 // REAL delete: the row leaves PROCESS_LOG
  const ref = String(v[16] || ""), x = ref ? mpFind_(ref) : null;
  let job = null, gone = "";
  if (!x) return { job: null, gone: "" };
  let others = 0, printed = 0;
  const last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, PLOG_HDR.length).getValues().forEach(r => {
    if (String(r[16] || "") === ref && !plogDeleted_(r)) { others++; if (String(r[3]).trim().toUpperCase() === "PRINTED") printed++; }
  });
  const st = x.o.status;
  if (st === "COMPLETED" && !printed) {
    if (!others && /^Added on Machine Console(: job was not in the plan| by WT number)/.test(String(x.v[19] || ""))) {
      mpDelRows_([x]); gone = ref;                                   // the job was made by Quick Print: its row is deleted from the plan
      mpAll_().filter(y => !y.removed && y.o.date === x.o.date && y.o.machine === x.o.machine && y.o.shift === x.o.shift)
        .sort((a, b) => a.o.pri - b.o.pri).forEach((y, i) => { if (y.o.pri !== i + 1) { y.v[9] = i + 1; mpWrite_(y); } });
    } else {
      if (!others) x.v[23] = "";                                     // Started At: it never really started
      mpSetStatus_(x, others ? "RUNNING" : "PENDING", who, note, new Date());
      job = x.o;
    }
  } else if ((st === "RUNNING" || st === "HOLD") && !others) {
    mpSetStatus_(x, "PENDING", who, note, new Date());
    job = x.o;
  }
  return { job: job, gone: gone };
}

// p = {id, by}.  DELETE: the row is REALLY deleted from the sheet PROCESS_LOG (it cannot be restored; the Activity Log keeps the record of who deleted it).
// The planned job is put right by plogRemoveEntry_. Returns { id, job, gone } (the page uses job / gone to update the Day View at once).
function deleteProcessEntry_impl_(p) {
  aclDel_(["ppt", "opr"], arguments);
  p = p || {};
  const id = String(p.id || "").trim();
  if (!id) throw new Error("Entry not found");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = plogSheet_();
    const row = plogFindRow_(sh, id);
    if (row < 0) throw new Error("Entry not found. Refresh the page and try again.");
    const v = sh.getRange(row, 1, 1, PLOG_HDR.length).getValues()[0];
    if (plogDeleted_(v)) return { id: id, job: null, gone: "" };     // already deleted
    const who = Session.getActiveUser().getEmail() || String(p.by || "").trim().substring(0, 80) || "unknown";
    const rr = plogRemoveEntry_(sh, row, v, who, "Production entry deleted in Process Tracking");
    ntf_("ppt", "Process Tracking", "entry deleted", ["WT " + v[1], v[3]]);
    return { id: id, job: rr.job, gone: rr.gone };
  } finally {
    lock.releaseLock();
  }
}


// ============================================================
// SALES EXECUTIVE MANAGEMENT  (standalone module - no link with WT / Lot / Production / Machine / Delivery)
// Own sheets: SALES_CUSTOMERS, SALES_RECORDS, SALES_STATUS_HISTORY, SALES_FOLLOWUPS, SALES_EMPLOYEES, SALES_DROPDOWN_MASTER
// Nothing is ever cleared: sheets are created if missing and only missing headers are added.
// No Admin / login restriction: everyone who can open the web app can see and change all sales data.
// ============================================================
const SLS = { CUST: "SALES_CUSTOMERS", REC: "SALES_RECORDS", HIS: "SALES_STATUS_HISTORY", FU: "SALES_FOLLOWUPS", EMP: "SALES_EMPLOYEES", DD: "SALES_DROPDOWN_MASTER" };
const SLS_HDR = {
  CUST: ["Customer ID","Customer Type","Company Name","Contact Person","Mobile","Email","GST","Industry","Billing Address","City","State","Delivery Address","Created By","Created Date","Updated At","Updated By"],
  REC: ["Enquiry ID","Created Date","Customer ID","Customer Type","Company Name","Contact Person","Mobile","Product Category","Job Name","Job Description","Required Qty","Unit",
        "Paper / Material","Printing","Lamination","Binding","Varnish / UV","Other Finishing","Expected Delivery","Artwork / Reference Link","Remarks",
        "Sales Executive ID","Sales Executive","Current Status","Status Code","Next Follow-up","Next Action","Created By","Updated At","Updated By","PO No.","Paper GSM","Deleted At","Deleted By","WT No",
        "Quote No","Quote Rev","Quote Rate","Quote Per","GST %","Quote Amount","Quote Total","Quote Date","Quote Valid Until","Advance Received","Finished Size","Pages","Colours Front","Colours Back","Pantone / Spot","Sheet Size","Ups","Wastage %","Artwork Status","Sample Status"],
  HIS: ["History ID","Enquiry ID","Change Type","Old Status","New Status","Status Code","Remarks","Follow-up Date","Changed By","Changed At"],
  FU: ["Follow-up ID","Enquiry ID","Follow-up Date","Type","Discussion Notes","Customer Response","Next Follow-up Date","Next Action","Follow-up By ID","Follow-up By","Created By","Created At"],
  EMP: ["Employee ID","Name","Mobile","Email","Joining Date","Login Account","Role","Role Code","Active","Created At","Updated At"],
  DD: ["Option ID","List Key","Label","Sort Order","Active","System Code","Updated At","Updated By"]
};
const SLS_TEXTCOLS = { CUST: [1, 5, 7], REC: [1, 3, 7, 22, 31, 32, 34, 35, 36, 39, 46, 48, 49, 50, 51, 54, 55], HIS: [1, 2], FU: [1, 2, 9], EMP: [1, 3], DD: [1, 2, 3] };
const SLS_DATECOLS = { CUST: [14, 15], REC: [2, 19, 26, 29, 33, 43, 44], HIS: [8, 10], FU: [3, 7, 12], EMP: [5, 10, 11], DD: [7] };
const SLS_CLOSED = ["ORDER_CONFIRMED", "LOST", "CANCELLED"];       // a closed enquiry has no follow-up due
// first-time contents of the dropdown master [label, system code]. Afterwards the SHEET is the only source (Admin manages it from the page).
const SLS_DD_TITLES = { customer_type: "Customer Type", industry: "Industry", product_category: "Product Category", unit: "Unit", printing: "Printing",
  lamination: "Lamination", binding: "Binding", varnish_uv: "Varnish / UV", other_finishing: "Other Finishing", paper_quality: "Paper Quality", paper_gsm: "Paper GSM", sales_status: "Sales Status",
  followup_type: "Follow-up Type", employee_role: "Employee Role",
  sheet_size: "Sheet Size", colours: "Colours (Front / Back)", artwork_status: "Artwork Status", sample_status: "Sample / Proof Status" };
const SLS_DD_SEED = {
  customer_type: [["New", "NEW"], ["Existing", "EXISTING"]],
  industry: [["Pharma"], ["FMCG"], ["Cosmetics"], ["Food & Beverage"], ["Education / Publishing"], ["Textile / Garments"], ["Electronics"], ["Retail"],
    ["Automobile / Auto Parts"], ["Real Estate"], ["Banking / Finance / Insurance"], ["Hotel / Restaurant"], ["Jewellery"], ["Agriculture / Fertilizer / Seeds"],
    ["Government / PSU"], ["Advertising Agency / Designer"], ["Printer / Trade (Job Work)"], ["Trader / Dealer"], ["Event / Wedding"], ["Other"]],
  product_category: [["Folding Carton"], ["Mono Carton"], ["Corrugated Box"], ["Rigid Box"], ["Label / Sticker"], ["Bag"], ["Hang Tag"], ["Packaging Insert / Outsert"],
    ["Brochure / Catalogue"], ["Leaflet / Flyer"], ["Pamphlet / Handbill"], ["Poster"], ["Danglers / Standee"], ["Visiting Card"], ["Letterhead"], ["Envelope"],
    ["Bill Book / Invoice Book"], ["Book / Notebook"], ["Exam Pad / Register / Diary"], ["Magazine / Journal"], ["Annual Report"], ["Calendar (Wall / Table)"],
    ["File Folder / Presentation Folder"], ["Wedding / Invitation Card"], ["Menu Card"], ["Book Cover / Jacket"], ["Other"]],
  unit: [["Pcs"], ["Copies"], ["Sets"], ["Sheets"], ["Books"], ["Boxes"], ["Pads"], ["Reams"], ["Nos"], ["Packets"], ["Bundles"], ["Kg"], ["1000 Pcs"]],
  printing: [["Offset 1 Colour"], ["Offset 2 Colour"], ["Offset 3 Colour"], ["Offset 4 Colour"], ["Offset 4 Colour + Pantone"], ["Offset 5 Colour"], ["Offset 6 Colour"],
    ["Offset 4+4 (CMYK Both Sides)"], ["Offset 4+0 (CMYK Front Only)"], ["Offset 4+1 (CMYK + Black Back)"], ["Offset 1+1 (Black Both Sides)"],
    ["Offset Pantone / Spot Colour"], ["Metallic / Fluorescent Ink"], ["Digital"], ["Screen Printing"]],
  lamination: [["None"], ["Gloss"], ["Matt"], ["Soft Touch"], ["Anti-scratch"], ["Thermal Gloss"], ["Thermal Matt"], ["Velvet"], ["Holographic"], ["Metallic Gold"],
    ["Metallic Silver"], ["Textured"], ["Gloss - Front Only"], ["Gloss - Both Sides"], ["Matt - Front Only"], ["Matt - Both Sides"], ["Other"]],
  binding: [["None"], ["Perfect Binding"], ["Saddle Stitch"], ["Spiral"], ["Wiro"], ["Case Binding"], ["Section Sewing"], ["Centre Pin (Stapled)"], ["Loop Stitch"],
    ["Hard Case / Hardbound"], ["Gum Pad (Padding)"], ["Folding Only"], ["Creasing & Folding"], ["Numbering & Perforation"], ["Tape Binding"], ["Other"]],
  varnish_uv: [["None"], ["Gloss Varnish"], ["Matt Varnish"], ["Aqueous Coating"], ["Gloss UV"], ["Matt UV"], ["Spot UV"], ["Full UV"], ["Drip-off UV"], ["Texture UV"],
    ["Glitter UV"], ["Hybrid UV"], ["Other"]],
  other_finishing: [["None"], ["Die-cutting"], ["Creasing"], ["Perforation"], ["Numbering"], ["Foil Stamping"], ["Gold Foil"], ["Silver Foil"], ["Cold Foil"], ["Embossing"],
    ["Debossing"], ["Pasting"], ["Lock-bottom Pasting"], ["Side Pasting"], ["Window Patching"], ["Gumming"], ["Punching / Eyelet"], ["Cutting / Trimming"], ["Shrink / Packing"]],
  paper_quality: [["Maplitho"], ["SS Maplitho"], ["Natural Shade Paper"], ["Cream Wove"], ["Bond Paper"], ["Cartridge Paper"], ["Bible Paper"], ["Newsprint"], ["Kraft Paper"],
    ["Poster Paper"], ["NCR / Carbonless"], ["Art Paper Gloss"], ["Art Paper Matt"], ["Chromo Paper"], ["Art Card Gloss"], ["Art Card Matt"], ["FBB Board"], ["SBS Board"],
    ["Duplex Board Grey Back"], ["Duplex Board White Back"], ["Ivory Board"], ["Mirror Coat Board"], ["Metallised / Metpet Board"], ["Greyboard"],
    ["Kraft Liner / Corrugated Board"], ["Self-adhesive Sticker"], ["Gumming Sheet"], ["Pearl / Shimmer Paper"], ["Textured Paper"], ["Other"]],
  paper_gsm: [["54"], ["60"], ["68"], ["70"], ["75"], ["80"], ["85"], ["90"], ["100"], ["110"], ["120"], ["130"], ["140"], ["150"], ["160"], ["170"], ["180"], ["200"], ["210"],
    ["220"], ["230"], ["240"], ["250"], ["260"], ["280"], ["300"], ["320"], ["330"], ["350"], ["380"], ["400"], ["450"], ["500"]],
  sales_status: [["NEW ENQUIRY", "NEW_ENQUIRY"], ["CONTACTED", "CONTACTED"], ["QUOTATION PENDING", "QUOTATION_PENDING"], ["QUOTATION SENT", "QUOTATION_SENT"],
    ["SAMPLE / PROOF SENT", "SAMPLE_PROOF_SENT"], ["FOLLOW-UP", "FOLLOW_UP"], ["NEGOTIATION", "NEGOTIATION"], ["AWAITING PO / ADVANCE", "AWAITING_PO"],
    ["ORDER CONFIRMED", "ORDER_CONFIRMED"], ["ON HOLD", "ON_HOLD"], ["LOST", "LOST"], ["CANCELLED", "CANCELLED"]],
  followup_type: [["Call"], ["WhatsApp"], ["Email"], ["Visit / Meeting"], ["Quotation Sent"], ["Sample / Proof Sent"], ["Artwork / Proof Approval"], ["Payment / Advance Follow-up"], ["Other"]],
  employee_role: [["Admin", "ADMIN"], ["Sales Executive", "SALES"]],
  sheet_size: [["18 x 23 in"], ["20 x 30 in"], ["22 x 28 in"], ["23 x 36 in"], ["25 x 36 in"], ["28 x 40 in"], ["30 x 40 in"], ["36 x 46 in"], ["Other"]],
  colours: [["None"], ["1 (Black)"], ["1 (Pantone)"], ["2"], ["3"], ["4 (CMYK)"], ["4 + 1 Pantone"], ["4 + 2 Pantone"], ["5"], ["6"]],
  artwork_status: [["Not received"], ["Received"], ["Under design"], ["Proof sent to customer"], ["Changes requested"], ["Approved"]],
  sample_status: [["Not required"], ["Dummy / sample requested"], ["Dummy / sample sent"], ["Approved"], ["Rejected"]]
};

// few sheet calls on purpose: a large spreadsheet can time out when every column is handled one by one
const slsCol_ = c => (c > 26 ? String.fromCharCode(64 + Math.floor((c - 1) / 26)) : "") + String.fromCharCode(65 + (c - 1) % 26);
// The sheet setup is remembered for good (not just 6 hours): it is slow on a large spreadsheet. A deleted sheet or a new column runs it again.
const SLS_MEMO = {};
function slsSheet_(key) {
  const name = SLS[key], hdr = SLS_HDR[key], ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  const props = PropertiesService.getScriptProperties(), flag = "sls_ready_" + name;
  if (sh && (SLS_MEMO[name] === hdr.length || props.getProperty(flag) === String(hdr.length))) { SLS_MEMO[name] = hdr.length; return wrapSheet_(sh, name, hdr); }
  const fresh = !sh;
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getMaxColumns() < hdr.length) sh.insertColumnsAfter(sh.getMaxColumns(), hdr.length - sh.getMaxColumns());
  const H = fresh ? layoutHdr_(name, hdr) : hdr;                                  // a new sheet gets the headings in the logical order
  const head = sh.getRange(1, 1, 1, hdr.length).getValues()[0];
  if (head.some(x => String(x).trim() === "")) {                             // only EMPTY header cells are filled
    sh.getRange(1, 1, 1, hdr.length).setValues([head.map((x, i) => String(x).trim() === "" ? H[i] : x)])
      .setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
  }
  const hv = sheetHead_(sh), pc = c => { const i = hv.indexOf(hdr[c - 1]); return i >= 0 ? i + 1 : c; };      // code column -> real column of this sheet
  const cols = list => list.map(c => slsCol_(pc(c)) + ":" + slsCol_(pc(c)));
  const stamp = SLS_DATECOLS[key].filter(c => / At$/.test(hdr[c - 1])), day = SLS_DATECOLS[key].filter(c => stamp.indexOf(c) < 0);
  sh.getRangeList(cols(SLS_TEXTCOLS[key])).setNumberFormat("@");
  if (day.length) sh.getRangeList(cols(day)).setNumberFormat("dd/MM/yyyy");
  if (stamp.length) sh.getRangeList(cols(stamp)).setNumberFormat("dd/MM/yyyy HH:mm");
  props.setProperty(flag, String(hdr.length));
  SLS_MEMO[name] = hdr.length;
  return wrapSheet_(sh, name, hdr);
}
// Optional one-time setup: run from the Apps Script editor if the first load of Sales Management times out.
// Safe to run again; existing data is never cleared.
function setupSalesSheets() {
  maintOk_(arguments);
  ["CUST", "REC", "HIS", "FU", "EMP", "DD"].forEach(k => { slsSheet_(k); SpreadsheetApp.flush(); Logger.log(SLS[k] + " ready"); });
  slsDD_();
  Logger.log("Sales setup complete");
}
function slsRows_(key) {
  const sh = slsSheet_(key), last = sh.getLastRow();
  const rows = last < 2 ? [] : sh.getRange(2, 1, last - 1, SLS_HDR[key].length).getValues().filter(v => String(v[0]).trim() !== "");
  return key === "REC" ? rows.filter(v => slsStr_(v[32]) === "") : rows;        // a deleted enquiry (Deleted At filled) is hidden everywhere
}
function slsFindRow_(sh, id) {
  const last = sh.getLastRow();
  if (last < 2) return -1;
  const ids = sh.getRange(2, 1, last - 1, 1).getValues();
  const del = sh.getName() === SLS.REC && sh.getMaxColumns() >= 33 ? sh.getRange(2, 33, last - 1, 1).getValues() : null;     // deleted enquiries are "not found"
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]).trim() === String(id).trim() && !(del && slsStr_(del[i][0]) !== "")) return i + 2;
  return -1;
}
// typed text must never become a sheet formula (a leading apostrophe keeps it as text and is not read back)
function slsSafe_(rows) { return rows.map(r => r.map(x => (typeof x === "string" && x.charAt(0) === "=") ? "'" + x : x)); }
function slsAppend_(sh, rec) { sh.getRange(Math.max(sh.getLastRow(), 1) + 1, 1, 1, rec.length).setValues(slsSafe_([rec])); }
function slsNextId_(sh, prefix, width) {
  const last = sh.getLastRow();
  let max = 0;
  if (last >= 2) sh.getRange(2, 1, last - 1, 1).getValues().forEach(r => { const m = /(\d+)$/.exec(String(r[0])); if (m) max = Math.max(max, +m[1]); });
  return prefix + String(max + 1).padStart(width, "0");
}
const slsRid_ = p => p + "-" + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyMMddHHmmss") + "-" + Math.random().toString(36).slice(2, 5).toUpperCase();
const slsStr_ = v => String(v == null ? "" : v).trim();
function slsD_(v, tz) { return v instanceof Date ? Utilities.formatDate(v, tz, "yyyy-MM-dd") : (/^\d{4}-\d{2}-\d{2}$/.test(slsStr_(v)) ? slsStr_(v) : ""); }
function slsT_(v, tz) { return v instanceof Date ? Utilities.formatDate(v, tz, "dd/MM/yyyy HH:mm") : slsStr_(v); }
function slsPD_(s) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(slsStr_(s)); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : ""; }
const slsToday_ = () => Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");

// ---- row <-> object ----
function slsCust_(v) { return { id: slsStr_(v[0]), type: slsStr_(v[1]), company: slsStr_(v[2]), contact: slsStr_(v[3]), mobile: slsStr_(v[4]), email: slsStr_(v[5]), gst: slsStr_(v[6]), industry: slsStr_(v[7]), billing: slsStr_(v[8]), city: slsStr_(v[9]), state: slsStr_(v[10]), delivery: slsStr_(v[11]) }; }
const slsNumB_ = v => (v === "" || v == null || isNaN(Number(v))) ? "" : Number(v);     // blank stays blank, otherwise a number
// optional number from the form: "" when empty, error when not a number or outside min..max
function slsNumF_(val, label, min, max) {
  const t = slsStr_(val).replace(/,/g, ""); if (t === "") return "";
  const n = Number(t); if (isNaN(n) || n < min || (max != null && n > max)) throw new Error(label + " must be a number" + (max != null ? " between " + min + " and " + max : " (" + min + " or more)"));
  return n;
}
const SLS_QPER = ["Per Unit", "Per 1000", "Lump sum"];
// quotation + job specification: the 20 values written after "WT No" (code index 35..54). Writes the QUOTE history lines too.
function slsExtra_(f, old, qty, dd, id, hisSh, by, now, stLabel, stCode) {
  const rate = slsNumF_(f.qrate, "Quote rate", 0), gstp = slsNumF_(f.qgst, "GST %", 0, 100), adv = slsNumF_(f.qadv, "Advance received", 0);
  const pages = slsNumF_(f.pages, "Pages", 0), ups = slsNumF_(f.ups, "Ups", 0), waste = slsNumF_(f.waste, "Wastage %", 0, 100);
  let per = slsStr_(f.qper) || "Per Unit"; if (SLS_QPER.indexOf(per) < 0) throw new Error("Quote basis must be Per Unit, Per 1000 or Lump sum");
  const qd = slsStr_(f.qdate), qv = slsStr_(f.qvalid);
  if (qd && !slsPD_(qd)) throw new Error("Quotation date is not valid");
  if (qv && !slsPD_(qv)) throw new Error("Quotation valid-until date is not valid");
  const o = old || {};
  let amt = "", total = "", qno = o.qno || "", qrev = o.qrev === "" || o.qrev == null ? 0 : o.qrev;
  if (rate !== "") {
    const n = qty === "" ? 0 : qty;
    amt = Math.round((per === "Per Unit" ? n * rate : per === "Per 1000" ? n / 1000 * rate : rate) * 100) / 100;
    total = Math.round(amt * (1 + (gstp === "" ? 0 : gstp) / 100) * 100) / 100;
    const had = o.qrate !== "" && o.qrate != null;
    if (!qno) qno = "QT-" + (String(id).replace(/\D/g, "") || id);
    if (!had) { slsAppend_(hisSh, [slsRid_("SH"), id, "QUOTE", stLabel, stLabel, stCode, "Quote " + qno + ": " + per + " @ " + rate + " = " + total + " (incl. GST)", "", by, now]); }
    else if (o.qrate !== rate || o.qper !== per || (o.qgst === "" ? 0 : o.qgst) !== (gstp === "" ? 0 : gstp) || (o.qty === "" ? 0 : o.qty) !== (qty === "" ? 0 : qty)) {
      qrev = qrev + 1;
      slsAppend_(hisSh, [slsRid_("SH"), id, "QUOTE REVISED", stLabel, stLabel, stCode, qno + " rev " + qrev + ": " + o.qtotal + " → " + total, "", by, now]);
    }
  }
  const out = [qno, qrev || "", rate, rate === "" ? "" : per, rate === "" ? "" : (gstp === "" ? 0 : gstp), amt, total,
    rate === "" ? (qd ? slsPD_(qd) : "") : (qd ? slsPD_(qd) : slsPD_(slsToday_())), qv ? slsPD_(qv) : "", adv,
    slsStr_(f.size).substring(0, 60), pages, slsDDText_(dd, "colours", f.colF), slsDDText_(dd, "colours", f.colB), slsStr_(f.pantone).substring(0, 120),
    slsDDText_(dd, "sheet_size", f.sheet), ups, waste, slsDDText_(dd, "artwork_status", f.artwork), slsDDText_(dd, "sample_status", f.sample)];
  return out;
}
function slsRec_(v, tz) {
  return { id: slsStr_(v[0]), created: slsD_(v[1], tz), cid: slsStr_(v[2]), ctype: slsStr_(v[3]), company: slsStr_(v[4]), contact: slsStr_(v[5]), mobile: slsStr_(v[6]),
    cat: slsStr_(v[7]), job: slsStr_(v[8]), desc: slsStr_(v[9]), qty: v[10] === "" ? "" : Number(v[10]), unit: slsStr_(v[11]), paper: slsStr_(v[12]), printing: slsStr_(v[13]),
    lam: slsStr_(v[14]), bind: slsStr_(v[15]), uv: slsStr_(v[16]), fin: slsStr_(v[17]), exp: slsD_(v[18], tz), link: slsStr_(v[19]), remarks: slsStr_(v[20]),
    eid: slsStr_(v[21]), ename: slsStr_(v[22]), status: slsStr_(v[23]), scode: slsStr_(v[24]), nfu: slsD_(v[25], tz), nact: slsStr_(v[26]), by: slsStr_(v[27]), upd: slsT_(v[28], tz), po: slsStr_(v[30]), gsm: slsStr_(v[31]), wt: slsStr_(v[34]),
    qno: slsStr_(v[35]), qrev: slsNumB_(v[36]), qrate: slsNumB_(v[37]), qper: slsStr_(v[38]), qgst: slsNumB_(v[39]), qamt: slsNumB_(v[40]), qtotal: slsNumB_(v[41]),
    qdate: slsD_(v[42], tz), qvalid: slsD_(v[43], tz), qadv: slsNumB_(v[44]), size: slsStr_(v[45]), pages: slsNumB_(v[46]), colF: slsStr_(v[47]), colB: slsStr_(v[48]),
    pantone: slsStr_(v[49]), sheet: slsStr_(v[50]), ups: slsNumB_(v[51]), waste: slsNumB_(v[52]), artwork: slsStr_(v[53]), sample: slsStr_(v[54]) };
}
function slsHis_(v, tz) { return { id: slsStr_(v[0]), enq: slsStr_(v[1]), type: slsStr_(v[2]), old: slsStr_(v[3]), nw: slsStr_(v[4]), code: slsStr_(v[5]), remarks: slsStr_(v[6]), fu: slsD_(v[7], tz), by: slsStr_(v[8]), at: slsT_(v[9], tz), ts: v[9] instanceof Date ? v[9].getTime() : 0 }; }
function slsFu_(v, tz) { return { id: slsStr_(v[0]), enq: slsStr_(v[1]), date: slsD_(v[2], tz), type: slsStr_(v[3]), notes: slsStr_(v[4]), resp: slsStr_(v[5]), next: slsD_(v[6], tz), nact: slsStr_(v[7]), byId: slsStr_(v[8]), by: slsStr_(v[9]), at: slsT_(v[11], tz), ts: v[11] instanceof Date ? v[11].getTime() : 0 }; }
function slsEmp_(v, tz) { return { id: slsStr_(v[0]), name: slsStr_(v[1]), mobile: slsStr_(v[2]), email: slsStr_(v[3]), joined: slsD_(v[4], tz), login: slsStr_(v[5]).toLowerCase(), role: slsStr_(v[6]), roleCode: slsStr_(v[7]), active: slsStr_(v[8]).toLowerCase() !== "no" }; }
function slsOpt_(v) { return { id: slsStr_(v[0]), key: slsStr_(v[1]), label: slsStr_(v[2]), order: Number(v[3]) || 0, active: slsStr_(v[4]).toLowerCase() !== "no", code: slsStr_(v[5]) }; }

// ---- dropdown master: seeded once per list, afterwards the sheet is the only source ----
const SLS_DD_VER = "2";            // raise this number whenever SLS_DD_SEED gets new options: an existing sheet is upgraded once
let SLS_DD_CHK = false;
// ONE-TIME (per SLS_DD_VER) upgrade of an EXISTING SALES_DROPDOWN_MASTER:
//   - options of SLS_DD_SEED that are missing are added (matched by system code, else by label ignoring capitals)
//   - every list is put in the seed order; options added by the user stay after the seed ones
//   Nothing is deleted or deactivated (an option you do not need can be deactivated from the page: Dropdowns tab).
function slsDDUpgrade_(sh, locked) {
  if (SLS_DD_CHK) return false;
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty("sls_dd_ver") === SLS_DD_VER) { SLS_DD_CHK = true; return false; }
  const lock = locked ? null : LockService.getScriptLock();
  if (lock) lock.waitLock(15000);
  try {
    if (props.getProperty("sls_dd_ver") === SLS_DD_VER) { SLS_DD_CHK = true; return false; }
    const last = sh.getLastRow(), W = SLS_HDR.DD.length;
    const all = last >= 2 ? sh.getRange(2, 1, last - 1, W).getValues() : [];
    const rows = all.filter(v => slsStr_(v[0]) !== "");
    let n = 0;
    rows.forEach(v => { const m = /(\d+)$/.exec(String(v[0])); if (m) n = Math.max(n, +m[1]); });
    const now = new Date();
    Object.keys(SLS_DD_SEED).forEach(key => {
      const seed = SLS_DD_SEED[key];
      const mine = rows.filter(v => slsStr_(v[1]) === key);
      if (!mine.length) return;                                                          // a list that does not exist yet is created by slsDD_
      seed.forEach(sd => {
        if (mine.some(v => (sd[1] && slsStr_(v[5]) === sd[1]) || slsStr_(v[2]).toLowerCase() === sd[0].toLowerCase())) return;
        const nr = ["OPT-" + String(++n).padStart(4, "0"), key, sd[0], 0, "Yes", sd[1] || "", now, "system"];
        rows.push(nr); mine.push(nr);
      });
      const pos = v => { const i = seed.findIndex(sd => (sd[1] && slsStr_(v[5]) === sd[1]) || slsStr_(v[2]).toLowerCase() === sd[0].toLowerCase()); return i >= 0 ? i : 100000 + (Number(v[3]) || 0); };
      mine.sort((a, b) => pos(a) - pos(b)).forEach((v, i) => { if (Number(v[3]) !== i + 1) { v[3] = i + 1; v[6] = now; v[7] = "system"; } });
    });
    if (rows.length) {
      sh.getRange(2, 1, rows.length, W).setValues(slsSafe_(rows));
      if (all.length > rows.length) sh.getRange(2 + rows.length, 1, all.length - rows.length, W).clearContent();
    }
    props.setProperty("sls_dd_ver", SLS_DD_VER);
    SLS_DD_CHK = true;
    return true;
  } finally { if (lock) lock.releaseLock(); }
}
function slsDD_(locked) {
  const sh = slsSheet_("DD");
  let rows = slsRows_("DD").map(slsOpt_);
  const missing = Object.keys(SLS_DD_SEED).filter(k => !rows.some(o => o.key === k));
  if (missing.length) {
    const lock = locked ? null : LockService.getScriptLock();
    if (lock) lock.waitLock(15000);
    try {
      rows = slsRows_("DD").map(slsOpt_);                                                 // read again inside the lock
      let n = 0;
      slsRows_("DD").forEach(v => { const m = /(\d+)$/.exec(String(v[0])); if (m) n = Math.max(n, +m[1]); });
      const add = [], now = new Date();
      Object.keys(SLS_DD_SEED).filter(k => !rows.some(o => o.key === k)).forEach(k =>
        SLS_DD_SEED[k].forEach((o, i) => add.push(["OPT-" + String(++n).padStart(4, "0"), k, o[0], i + 1, "Yes", o[1] || "", now, "system"])));
      if (add.length) sh.getRange(Math.max(sh.getLastRow(), 1) + 1, 1, add.length, SLS_HDR.DD.length).setValues(add);
    } finally { if (lock) lock.releaseLock(); }
    rows = slsRows_("DD").map(slsOpt_);
  }
  if (slsDDUpgrade_(sh, locked)) rows = slsRows_("DD").map(slsOpt_);
  return rows.sort((a, b) => a.key.localeCompare(b.key) || a.order - b.order);
}
// dropdown fields also accept typed text: a value that is in the list gets the list's spelling, anything else is saved as typed
function slsDDText_(dd, key, val) {
  val = slsStr_(val).substring(0, 80);
  const o = dd.find(x => x.key === key && x.label.toLowerCase() === val.toLowerCase());
  return o ? o.label : val;
}
const slsByCode_ = (dd, key, code) => dd.find(o => o.key === key && o.code === code);

// ---- caller details (used only for "Created By" / "Changed By"; there are no permissions) ----
function slsWho_() {
  const tz = Session.getScriptTimeZone();
  return { email: slsStr_(Session.getActiveUser().getEmail()).toLowerCase(), emps: slsRows_("EMP").map(v => slsEmp_(v, tz)), tz: tz };
}
const slsBy_ = w => w.email || "Web user";

// ---- everything the page needs in ONE call ----
function getSalesBoot() {
  acl_("sales", false, arguments);
  const dd = slsDD_();
  ["CUST", "REC", "HIS", "FU", "EMP"].forEach(slsSheet_);
  const w = slsWho_(), tz = w.tz;
  const recs = slsRows_("REC").map(v => slsRec_(v, tz)), live = {};
  recs.forEach(r => live[r.id] = true);
  return { email: w.email, dd: dd, titles: SLS_DD_TITLES, employees: w.emps,
    customers: slsRows_("CUST").map(slsCust_),
    records: recs,
    followups: slsRows_("FU").filter(v => live[slsStr_(v[1])]).map(v => slsFu_(v, tz)) };
}

// ---- duplicate customers (mobile / GST / e-mail / company name) ----
const slsNormName_ = s => slsStr_(s).toLowerCase().replace(/\b(pvt|private|ltd|limited|llp|co|company|inc)\b/g, "").replace(/[^a-z0-9]/g, "");
const slsNormMob_ = s => slsStr_(s).replace(/\D/g, "").slice(-10);
function slsDupes_(custs, f, selfId) {
  const nm = slsNormName_(f.company), mb = slsNormMob_(f.mobile), gs = slsStr_(f.gst).toUpperCase(), em = slsStr_(f.email).toLowerCase();
  return custs.filter(c => c.id !== selfId).map(c => {
    const why = [];
    if (nm && slsNormName_(c.company) === nm) why.push("company name");
    if (mb.length >= 7 && slsNormMob_(c.mobile) === mb) why.push("mobile");
    if (gs && slsStr_(c.gst).toUpperCase() === gs) why.push("GST");
    if (em && slsStr_(c.email).toLowerCase() === em) why.push("e-mail");
    return why.length ? { c: c, why: why } : null;
  }).filter(Boolean).slice(0, 5).map(x => Object.assign({ why: x.why.join(", ") }, x.c));
}

// ---- Sales entry: create / edit one enquiry (and its customer) ----
// p = {id?, f:{customerType, customerId, company, contact, mobile, email, gst, industry, billing, city, state, delivery, category, job, desc, qty, unit,
//              paper, printing, lam, bind, uv, fin, exp, link, remarks, po, empId}, confirmDup}
function saveSalesEnquiry_impl_(p) {
  acl_("sales", true, arguments);
  p = p || {};
  const f = p.f || {};
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const dd = slsDD_(true), w = slsWho_(), tz = w.tz;
    const company = slsStr_(f.company), contact = slsStr_(f.contact), mobile = slsStr_(f.mobile), email = slsStr_(f.email), gst = slsStr_(f.gst).toUpperCase(), job = slsStr_(f.job);
    if (!company && !contact && !mobile && !job) throw new Error("Enter at least the company, contact person, mobile or job name");
    if (mobile && !/^[+\d][\d\s\-]{6,18}$/.test(mobile)) throw new Error("Mobile number is not valid");
    if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new Error("E-mail is not valid");
    if (gst && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gst)) throw new Error("GST number must be 15 characters (e.g. 27ABCDE1234F1Z5)");
    let qty = "";
    if (slsStr_(f.qty) !== "") { qty = Number(slsStr_(f.qty).replace(/,/g, "")); if (isNaN(qty) || qty < 0) throw new Error("Required Quantity must be a number (0 or more)"); }
    const exp = slsStr_(f.exp); if (exp && !slsPD_(exp)) throw new Error("Expected delivery date is not valid");
    const wtNo = "";                                                                // the WT No is NEVER taken from this form: it is linked / unlinked only from the saved enquiry (linkSalesWt), so a save here keeps the linked WT as it is
    const recSh = slsSheet_("REC"), custSh = slsSheet_("CUST"), hisSh = slsSheet_("HIS");
    let row = -1, old = null;
    if (slsStr_(p.id)) {
      row = slsFindRow_(recSh, p.id);
      if (row < 0) throw new Error("Enquiry not found. Refresh the page.");
      old = slsRec_(recSh.getRange(row, 1, 1, SLS_HDR.REC.length).getValues()[0], tz);
    }
    // sales executive (optional)
    let emp = old ? (w.emps.find(e => e.id === old.eid) || { id: old.eid, name: old.ename }) : { id: "", name: "" };
    if (slsStr_(f.empId)) {
      const e = w.emps.find(x => x.id === slsStr_(f.empId));
      if (!e || (!e.active && (!old || old.eid !== e.id))) throw new Error("Select an active Sales Executive");
      emp = e;
    }
    const ov = old || {};
    const v = {
      ctype: slsDDText_(dd, "customer_type", f.customerType), cat: slsDDText_(dd, "product_category", f.category), unit: slsDDText_(dd, "unit", f.unit),
      printing: slsDDText_(dd, "printing", f.printing), lam: slsDDText_(dd, "lamination", f.lam), bind: slsDDText_(dd, "binding", f.bind),
      uv: slsDDText_(dd, "varnish_uv", f.uv), fin: slsDDText_(dd, "other_finishing", f.fin),
      paper: slsDDText_(dd, "paper_quality", f.paper), gsm: slsDDText_(dd, "paper_gsm", f.gsm)
    };
    // ---- customer: existing one is updated, a new one is created (after a duplicate warning) ----
    const custs = slsRows_("CUST").map(slsCust_);
    let cid = slsStr_(f.customerId), cRow = -1, oldInd = "";
    if (cid) {
      cRow = slsFindRow_(custSh, cid);
      if (cRow < 0) throw new Error("The selected customer was not found");
      oldInd = (custs.find(c => c.id === cid) || {}).industry;
    }
    const industry = slsDDText_(dd, "industry", f.industry);
    const hasCust = [company, contact, mobile, email, gst, industry, f.billing, f.city, f.state, f.delivery].some(x => slsStr_(x) !== "");
    const now = new Date(), by = slsBy_(w);
    if (!cid && hasCust) {
      const d = slsDupes_(custs, { company: company, mobile: mobile, gst: gst, email: email }, "");
      if (d.length && !p.confirmDup) return { needsConfirm: true, matches: d };
    }
    const cvals = [v.ctype, company, contact, mobile, email, gst, industry, slsStr_(f.billing), slsStr_(f.city), slsStr_(f.state), slsStr_(f.delivery)];
    let customer = null;
    if (cid) {
      custSh.getRange(cRow, 2, 1, 11).setValues(slsSafe_([cvals]));
      custSh.getRange(cRow, 15, 1, 2).setValues([[now, by]]);
    } else if (hasCust) {
      cid = slsNextId_(custSh, "CUS-", 5);
      slsAppend_(custSh, [cid].concat(cvals, [by, now, now, by]));
    }
    if (cid) customer = slsCust_([cid].concat(cvals));
    // ---- the enquiry ----
    const base = [cid, v.ctype, company, contact, mobile, v.cat, job, slsStr_(f.desc), qty, v.unit, v.paper, v.printing, v.lam, v.bind, v.uv, v.fin,
                  exp ? slsPD_(exp) : "", slsStr_(f.link), slsStr_(f.remarks)];
    let id;
    if (row < 0) {
      const st = slsByCode_(dd, "sales_status", "NEW_ENQUIRY");
      if (!st) throw new Error("The status NEW ENQUIRY is missing in SALES_DROPDOWN_MASTER");
      id = slsNextId_(recSh, "ENQ-", 6);
      const extra = slsExtra_(f, null, qty, dd, id, hisSh, by, now, st.label, "NEW_ENQUIRY");
      slsAppend_(recSh, [id, now].concat(base, [emp.id, emp.name, st.label, "NEW_ENQUIRY", "", "", by, now, by, slsStr_(f.po), v.gsm, "", "", wtNo], extra));
      slsAppend_(hisSh, [slsRid_("SH"), id, "CREATED", "", st.label, "NEW_ENQUIRY", "Enquiry created" + (emp.id ? " and assigned to " + emp.name : ""), "", by, now]);
    } else {
      id = old.id;
      recSh.getRange(row, 3, 1, base.length).setValues(slsSafe_([base]));
      recSh.getRange(row, 22, 1, 2).setValues(slsSafe_([[emp.id, emp.name]]));
      recSh.getRange(row, 29, 1, 2).setValues([[now, by]]);
      recSh.getRange(row, 31, 1, 2).setValues(slsSafe_([[slsStr_(f.po), v.gsm]]));
      recSh.getRange(row, 36, 1, 20).setValues(slsSafe_([slsExtra_(f, old, qty, dd, id, hisSh, by, now, old.status, old.scode)]));
      if (emp.id !== old.eid) slsAppend_(hisSh, [slsRid_("SH"), id, "ASSIGNED", old.status, old.status, old.scode, "Reassigned: " + old.ename + " → " + emp.name, "", by, now]);
    }
    const rec = slsRec_(recSh.getRange(row < 0 ? recSh.getLastRow() : row, 1, 1, SLS_HDR.REC.length).getValues()[0], tz);
    ntf_("sales", "Sales", row < 0 ? "new enquiry" : "enquiry updated", [id, company || contact || job, emp.name], null, { k: "sales", id: id },
      row < 0 ? "" : ntfDiff_([["Company", ov.company, company], ["Contact", ov.contact, contact], ["Mobile", ov.mobile, mobile], ["Job", ov.job, job], ["Qty", ov.qty, qty], ["Quote", ov.qtotal, rec.qtotal], ["Expected", ov.exp, exp], ["Executive", ov.ename, emp.name], ["Remarks", ov.remarks, slsStr_(f.remarks)]]));
    return { ok: true, record: rec, customer: customer, newCustomer: !!(customer && !slsStr_(f.customerId)) };
  } finally { lock.releaseLock(); }
}

// ---- status (one click, optional remarks and follow-up date) ----
// p = {id, code, remarks, fuDate}
function updateSalesStatus_impl_(p) {
  acl_("sales", true, arguments);
  p = p || {};
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const dd = slsDD_(true), w = slsWho_(), tz = w.tz;
    const sh = slsSheet_("REC"), row = slsFindRow_(sh, p.id);
    if (row < 0) throw new Error("Enquiry not found. Refresh the page.");
    const v = sh.getRange(row, 1, 1, SLS_HDR.REC.length).getValues()[0], r = slsRec_(v, tz);
    const st = dd.find(o => o.key === "sales_status" && o.code && o.code === slsStr_(p.code)) || dd.find(o => o.key === "sales_status" && o.id === slsStr_(p.code));
    if (!st) throw new Error("Select a status");
    if (!st.active && st.label !== r.status) throw new Error('"' + st.label + '" is inactive');
    const remarks = slsStr_(p.remarks).substring(0, 500), fu = slsStr_(p.fuDate);
    if (fu && !slsPD_(fu)) throw new Error("Follow-up date is not valid");
    if (st.label === r.status && !remarks && !fu) throw new Error("The enquiry already has this status");
    const closed = SLS_CLOSED.indexOf(st.code) >= 0, now = new Date(), by = slsBy_(w);
    v[23] = st.label; v[24] = st.code;
    if (closed) { v[25] = ""; v[26] = ""; } else if (fu) v[25] = slsPD_(fu);
    v[28] = now; v[29] = by;
    sh.getRange(row, 1, 1, v.length).setValues(slsSafe_([v]));
    slsAppend_(slsSheet_("HIS"), [slsRid_("SH"), r.id, "STATUS", r.status, st.label, st.code, remarks, fu ? slsPD_(fu) : "", by, now]);
    ntf_("sales", "Sales", "status: " + st.label, [r.id, r.company || r.contact || r.job, r.ename], null, { k: "sales", id: r.id },
      ntfDiff_([["Status", r.status, st.label], ["Next follow-up", r.nfu, closed ? "" : (fu || r.nfu)]]));
    return { record: slsRec_(v, tz) };
  } finally { lock.releaseLock(); }
}

// ---- follow-ups ----
// p = {id (enquiry), date, type, notes, response, nextDate, nextAction, byId}
function addSalesFollowup_impl_(p) {
  acl_("sales", true, arguments);
  p = p || {};
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const dd = slsDD_(true), w = slsWho_(), tz = w.tz;
    const sh = slsSheet_("REC"), row = slsFindRow_(sh, p.id);
    if (row < 0) throw new Error("Enquiry not found. Refresh the page.");
    const v = sh.getRange(row, 1, 1, SLS_HDR.REC.length).getValues()[0], r = slsRec_(v, tz);
    const date = slsStr_(p.date), next = slsStr_(p.nextDate), notes = slsStr_(p.notes).substring(0, 1500), resp = slsStr_(p.response).substring(0, 1000), nact = slsStr_(p.nextAction).substring(0, 300);
    if (!slsPD_(date)) throw new Error("Select the follow-up date");
    if (next && !slsPD_(next)) throw new Error("Next follow-up date is not valid");
    if (!notes && !resp) throw new Error("Enter the discussion notes or the customer response");
    const type = slsDDText_(dd, "followup_type", p.type);
    let by = { id: r.eid, name: r.ename };                            // default: the enquiry's executive
    if (slsStr_(p.byId)) { by = w.emps.find(e => e.id === slsStr_(p.byId)); if (!by) throw new Error("Select who made the follow-up"); }
    const now = new Date(), closed = SLS_CLOSED.indexOf(r.scode) >= 0;
    const fuSh = slsSheet_("FU"), fid = slsNextId_(fuSh, "FU-", 6);
    const fuRow = [fid, r.id, slsPD_(date), type, notes, resp, next ? slsPD_(next) : "", nact, by.id, by.name, slsBy_(w), now];
    slsAppend_(fuSh, fuRow);
    v[25] = (!closed && next) ? slsPD_(next) : ""; v[26] = (!closed && next) ? nact : "";     // the new "next follow-up" replaces the old one
    v[28] = now; v[29] = slsBy_(w);
    sh.getRange(row, 1, 1, v.length).setValues(slsSafe_([v]));
    ntf_("sales", "Sales", "follow-up added", [r.id, r.company || r.contact || r.job, by.name], null, { k: "sales", id: r.id },
      [ntfDiff_([["Next follow-up", r.nfu, (!closed && next) ? next : ""]]), notes ? "“" + notes.substring(0, 80) + "”" : ""].filter(Boolean).join(" · "));
    return { followup: slsFu_(fuRow, tz), record: slsRec_(v, tz) };
  } finally { lock.releaseLock(); }
}

// status history + follow-ups of one enquiry (oldest first)
function getSalesHistory(p) {
  acl_("sales", false, arguments);
  p = p || {};
  const tz = Session.getScriptTimeZone();
  if (slsFindRow_(slsSheet_("REC"), p.id) < 0) throw new Error("Enquiry not found");
  const id = slsStr_(p.id);
  return { history: slsRows_("HIS").filter(v => slsStr_(v[1]) === id).map(v => slsHis_(v, tz)).sort((a, b) => a.ts - b.ts),
           followups: slsRows_("FU").filter(v => slsStr_(v[1]) === id).map(v => slsFu_(v, tz)).sort((a, b) => a.ts - b.ts) };
}

// assign / reassign enquiries. p = {ids:[...], employeeId, remarks}
function assignSalesEnquiry_impl_(p) {
  acl_("sales", true, arguments);
  p = p || {};
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const w = slsWho_(), tz = w.tz;
    const emp = w.emps.find(e => e.id === slsStr_(p.employeeId));
    if (!emp || !emp.active) throw new Error("Select an active employee");
    const sh = slsSheet_("REC"), hs = slsSheet_("HIS"), now = new Date(), by = slsBy_(w), out = [];
    (p.ids || []).forEach(id => {
      const row = slsFindRow_(sh, id);
      if (row < 0) return;
      const v = sh.getRange(row, 1, 1, SLS_HDR.REC.length).getValues()[0], r = slsRec_(v, tz);
      if (r.eid === emp.id) return;
      v[21] = emp.id; v[22] = emp.name; v[28] = now; v[29] = by;
      sh.getRange(row, 1, 1, v.length).setValues(slsSafe_([v]));
      slsAppend_(hs, [slsRid_("SH"), r.id, "ASSIGNED", r.status, r.status, r.scode, "Reassigned: " + (r.ename || "unassigned") + " → " + emp.name + (slsStr_(p.remarks) ? " · " + slsStr_(p.remarks).substring(0, 300) : ""), "", by, now]);
      out.push(slsRec_(v, tz));
    });
    return { records: out };
  } finally { lock.releaseLock(); }
}

// ---- delete enquiries (REAL delete) ----
// p = {ids:[...]}. The enquiry row is deleted from SALES_RECORDS, and so are its lines in the status history and the follow-ups sheet.
// It cannot be restored (the Activity Log keeps the record of who deleted it). The customer row stays.
function slsDelByEnquiry_(sh, ids) {                              // deletes every row whose column B (Enquiry ID) is in ids, from the bottom up
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const col = sh.getRange(2, 2, last - 1, 1).getValues();
  let n = 0;
  for (let i = col.length - 1; i >= 0; i--) if (ids[slsStr_(col[i][0]).trim()]) { sh.deleteRow(i + 2); n++; }
  return n;
}
function deleteSalesEnquiries_impl_(p) {
  aclDel_("sales", arguments);
  p = p || {};
  const ids = Array.isArray(p.ids) ? p.ids.map(slsStr_).filter(Boolean).slice(0, 200) : [];
  if (!ids.length) throw new Error("Select at least one enquiry");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const w = slsWho_(), tz = w.tz, sh = slsSheet_("REC"), hs = slsSheet_("HIS"), fs = slsSheet_("FU"), done = [], gone = {};
    ids.forEach(id => {
      const row = slsFindRow_(sh, id);
      if (row < 0) return;                                                                    // already deleted
      const r = slsRec_(sh.getRange(row, 1, 1, SLS_HDR.REC.length).getValues()[0], tz);
      sh.deleteRow(row);                                                                      // REAL delete: the row leaves SALES_RECORDS
      gone[slsStr_(r.id).trim()] = true;
      done.push(r.id);
    });
    if (done.length) { slsDelByEnquiry_(hs, gone); slsDelByEnquiry_(fs, gone); }              // its history lines and follow-ups go too
    try { CacheService.getScriptCache().remove("erp_fu_rem"); } catch (e) {}                 // the follow-up reminder count is recalculated
    return { deleted: done };
  } finally { lock.releaseLock(); }
}

// the WT must exist in RAW_Data (cached copy first, then one fresh read)
function slsCheckWt_(wt) {
  const k = String(wt).trim().toUpperCase();
  let live = rawIndex_();
  if (!live[k]) live = rawIndex_(true);
  if (!live[k]) throw new Error('WT "' + wt + '" was not found in RAW_Data');
}

// ---- link / unlink the WT of an enquiry (the order was confirmed and a WT was made).  p = {id, wt}   (wt blank = unlink)
function linkSalesWt_impl_(p) {
  acl_("sales", true, arguments);
  p = p || {};
  const wt = slsStr_(p.wt).substring(0, 40);
  if (wt) slsCheckWt_(wt);
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const w = slsWho_(), tz = w.tz;
    const sh = slsSheet_("REC"), row = slsFindRow_(sh, p.id);
    if (row < 0) throw new Error("Enquiry not found. Refresh the page.");
    const v = sh.getRange(row, 1, 1, SLS_HDR.REC.length).getValues()[0], r = slsRec_(v, tz);
    if (r.wt === wt) throw new Error(wt ? "This WT is already linked" : "No WT is linked");
    const now = new Date(), by = slsBy_(w);
    v[34] = wt; v[28] = now; v[29] = by;
    sh.getRange(row, 1, 1, v.length).setValues(slsSafe_([v]));
    slsAppend_(slsSheet_("HIS"), [slsRid_("SH"), r.id, "WT LINK", r.status, r.status, r.scode, wt ? "WT linked: " + (r.wt || "–") + " → " + wt : "WT unlinked: " + r.wt, "", by, now]);
    ntf_("sales", "Sales", wt ? "WT linked" : "WT unlinked", [r.id, r.company || r.contact || r.job, wt ? "WT " + wt : ""], null, { k: "sales", id: r.id }, ntfDiff_([["WT", r.wt, wt]]));
    return { record: slsRec_(v, tz) };
  } finally { lock.releaseLock(); }
}

// ---- employees ----
// p = {id?, name, mobile, email, joined, active}
function saveSalesEmployee_impl_(p) {
  acl_("sales", true, arguments);
  p = p || {};
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const w = slsWho_(), tz = w.tz;
    const name = slsStr_(p.name), login = slsStr_(p.login).toLowerCase(), email = slsStr_(p.email), mobile = slsStr_(p.mobile), joined = slsStr_(p.joined);
    if (!name) throw new Error("Enter the employee name");
    if (login && !/^\S+@\S+\.\S+$/.test(login)) throw new Error("Login Account must be an e-mail address");
    if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new Error("E-mail is not valid");
    if (mobile && !/^[+\d][\d\s\-]{6,18}$/.test(mobile)) throw new Error("Mobile number is not valid");
    if (joined && !slsPD_(joined)) throw new Error("Joining date is not valid");
    const sh = slsSheet_("EMP"), row = slsStr_(p.id) ? slsFindRow_(sh, p.id) : -1;
    if (slsStr_(p.id) && row < 0) throw new Error("Employee not found");
    const oldE = row > 0 ? w.emps.find(e => e.id === slsStr_(p.id)) : null;
    // Role / Role Code columns are kept in the sheet but no longer used for permissions
    const role = (oldE && oldE.role) || "Sales Executive", roleCode = (oldE && oldE.roleCode) || "SALES";
    const active = p.active === false || slsStr_(p.active).toLowerCase() === "no" ? false : true;
    if (login && w.emps.some(e => e.login === login && e.id !== slsStr_(p.id))) throw new Error("This Login Account is already used by another employee");
    const now = new Date();
    if (row > 0) {
      sh.getRange(row, 2, 1, 8).setValues(slsSafe_([[name, mobile, email, joined ? slsPD_(joined) : "", login, role, roleCode, active ? "Yes" : "No"]]));
      sh.getRange(row, 11).setValue(now);
    } else {
      slsAppend_(sh, [slsNextId_(sh, "EMP-", 3), name, mobile, email, joined ? slsPD_(joined) : "", login, role, roleCode, active ? "Yes" : "No", now, now]);
    }
    return { employees: slsRows_("EMP").map(v => slsEmp_(v, tz)) };
  } finally { lock.releaseLock(); }
}

// ---- dropdown master: add / edit / toggle / move.  p = {op, key, id, label, active, dir}
function saveSalesDropdown_impl_(p) {
  acl_("sales", true, arguments);
  p = p || {};
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const w = slsWho_();
    const dd = slsDD_(true), sh = slsSheet_("DD"), now = new Date(), by = slsBy_(w), op = slsStr_(p.op);
    const key = slsStr_(p.key);
    if (!SLS_DD_TITLES[key]) throw new Error("Unknown list");
    const list = dd.filter(o => o.key === key);
    const label = slsStr_(p.label).substring(0, 80);
    if (op === "add" || op === "edit") {
      if (!label) throw new Error("Enter the option name");
      if (list.some(o => o.label.toLowerCase() === label.toLowerCase() && o.id !== slsStr_(p.id))) throw new Error('"' + label + '" already exists in this list');
    }
    if (op === "add") {
      const n = Math.max.apply(null, [0].concat(dd.map(o => +(/(\d+)$/.exec(o.id) || [0, 0])[1])));
      slsAppend_(sh, ["OPT-" + String(n + 1).padStart(4, "0"), key, label, Math.max.apply(null, [0].concat(list.map(o => o.order))) + 1, "Yes", "", now, by]);
    } else {
      const o = list.find(x => x.id === slsStr_(p.id));
      if (!o) throw new Error("Option not found");
      const row = slsFindRow_(sh, o.id);
      if (op === "edit") {
        sh.getRange(row, 3).setValue(slsSafe_([[label]])[0][0]); sh.getRange(row, 7, 1, 2).setValues([[now, by]]);     // old records keep the text they were saved with
      } else if (op === "toggle") {
        const on = !!p.active;
        if (!on && o.code) throw new Error("This option is used by the system and cannot be deactivated (you can rename it)");
        sh.getRange(row, 5).setValue(on ? "Yes" : "No"); sh.getRange(row, 7, 1, 2).setValues([[now, by]]);
      } else if (op === "move") {
        const i = list.findIndex(x => x.id === o.id), j = i + (+p.dir < 0 ? -1 : 1);
        if (j < 0 || j >= list.length) return { dd: slsDD_(true) };
        const a = list[i], b = list[j];
        sh.getRange(slsFindRow_(sh, a.id), 4).setValue(b.order); sh.getRange(slsFindRow_(sh, b.id), 4).setValue(a.order);
        if (a.order === b.order) sh.getRange(slsFindRow_(sh, a.id), 4).setValue(b.order + (j > i ? 1 : -1));
      } else throw new Error("Unknown action");
    }
    return { dd: slsDD_(true) };
  } finally { lock.releaseLock(); }
}

// ---- Employee performance.  Conversion % = unique confirmed enquiries / total unique enquiries x 100 (no revenue in this phase) ----
// Total = enquiries now assigned to the employee. Quotations sent / negotiations = enquiries that reached that status at any time.
// Confirmed / lost = enquiries currently in that status. Follow-ups completed = follow-ups made by the employee. Overdue = open enquiries whose next follow-up date is past.
function getSalesPerformance() {
  acl_("sales", false, arguments);
  const w = slsWho_(), tz = w.tz, today = slsToday_();
  const recs = slsRows_("REC").map(v => slsRec_(v, tz)), his = slsRows_("HIS").map(v => slsHis_(v, tz)), liveId = {};
  recs.forEach(r => liveId[r.id] = true);
  const fus = slsRows_("FU").filter(v => liveId[slsStr_(v[1])]).map(v => slsFu_(v, tz));
  const reached = {};                                           // enquiry id -> {status code: true}
  his.forEach(h => { (reached[h.enq] = reached[h.enq] || {})[h.code] = true; });
  const rows = w.emps.map(e => {
    const mine = recs.filter(r => r.eid === e.id);
    const c = code => mine.filter(r => r.scode === code).length, ever = code => mine.filter(r => reached[r.id] && reached[r.id][code]).length;
    const total = mine.length, conf = c("ORDER_CONFIRMED");
    return { id: e.id, name: e.name, active: e.active, total: total, quotations: ever("QUOTATION_SENT"), followups: fus.filter(f => f.byId === e.id).length,
      overdue: mine.filter(r => SLS_CLOSED.indexOf(r.scode) < 0 && r.nfu && r.nfu < today).length, negotiations: ever("NEGOTIATION"), confirmed: conf, lost: c("LOST"),
      conversion: total ? Math.round(conf * 1000 / total) / 10 : 0 };
  });
  return { rows: rows, today: today };
}
// ============================================================
// IN-APP NOTIFICATIONS ("a form was filled - kindly check")
// Kept for 7 days in their own sheet ERP_NOTIFICATIONS (older rows of THIS sheet only are removed automatically).
// ntf_ is always called while the saving function still holds the script lock. It must never make a save fail.
// ============================================================
const NTF_SHEET = "ERP_NOTIFICATIONS", NTF_HDR = ["No", "Time", "Tab", "Form", "Action", "Details", "By", "Ref", "Changes"];
const NTF_SKIP = /delet|cancel|remov|undo/i;      // delete / cancel / undo actions are NOT notified (only new entries, updates and edits)
const NTF_DAYS = 7, NTF_MAX = 500;                 // NTF_MAX: most entries sent to the page
const NTF_OLD_KEY = "erp_notifications";           // where the first version kept the last 30
const NTF_LAST_KEY = "ntf_last_no";                // highest number ever used, so a deleted number is never given again
const ntfLast_ = () => Number(PropertiesService.getScriptProperties().getProperty(NTF_LAST_KEY)) || 0;
function ntfSheet_() { return SHEET_MEMO_.ntf || (SHEET_MEMO_.ntf = ntfSheetOpen_()); }
function ntfSheetOpen_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(NTF_SHEET);
  if (sh && isReady_(NTF_SHEET, NTF_HDR.length + "n1")) return wrapSheet_(sh, NTF_SHEET, NTF_HDR);
  if (sh) {
    // older sheet (6 columns): add the missing headings once
    if (sh.getMaxColumns() < NTF_HDR.length) sh.insertColumnsAfter(sh.getMaxColumns(), NTF_HDR.length - sh.getMaxColumns());
    const hv = sh.getRange(1, 1, 1, NTF_HDR.length).getValues()[0];
    NTF_HDR.forEach((name, i) => { if (String(hv[i]).trim() === "") sh.getRange(1, i + 1).setValue(name).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff"); });
    markReady_(NTF_SHEET, NTF_HDR.length + "n1");
    return wrapSheet_(sh, NTF_SHEET, NTF_HDR);
  }
  sh = ss.insertSheet(NTF_SHEET);
  const H = layoutHdr_(NTF_SHEET, NTF_HDR);
  sh.getRange(1, 1, 1, H.length).setValues([H]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
  sh.setFrozenRows(1);
  const w = wrapSheet_(sh, NTF_SHEET, NTF_HDR);
  let old = [];
  try { old = JSON.parse(PropertiesService.getScriptProperties().getProperty(NTF_OLD_KEY) || "[]"); } catch (e) {}
  if (old.length) w.getRange(2, 1, old.length, NTF_HDR.length).setValues(slsSafe_(old.map(x => [x.n, new Date(x.t), x.tab, x.form, x.act, x.text, "", "", ""])));
  return w;
}
// the last 7 days, oldest first
function ntfRead_(sh) {
  const last = sh.getLastRow(), from = Date.now() - NTF_DAYS * 864e5;
  if (last < 2) return [];
  const first = Math.max(2, last - NTF_MAX + 1);
  return sh.getRange(first, 1, last - first + 1, NTF_HDR.length).getValues()
    .map(v => ({ n: Number(v[0]), t: v[1] instanceof Date ? v[1].getTime() : 0, tab: String(v[2]), form: String(v[3]), act: String(v[4]), text: String(v[5]), by: String(v[6] == null ? "" : v[6]), ref: String(v[7] == null ? "" : v[7]), chg: String(v[8] == null ? "" : v[8]) }))
    .filter(x => x.n && x.t >= from && !NTF_SKIP.test(x.act));
}
// every open page asks every 30 seconds, so the answer is cached for a minute
function ntfCache_(list) { try { CacheService.getScriptCache().put("erp_ntf_list", JSON.stringify(list), 60); } catch (e) {} }
// who did it: the signed-in e-mail; if the deployment gives none, the name the caller passes (optional)
const ntfWho_ = name => (Session.getActiveUser().getEmail() || String(name == null ? "" : name)).trim().substring(0, 80);
// "Qty 500 → 800 · Date 12/12/2026 → 15/12/2026": only what really changed. pairs = [[label, old, new], ...]
// a long text is not copied, only "Remarks changed".
function ntfDiff_(pairs, max) {
  const tz = Session.getScriptTimeZone();
  const norm = x => {
    if (x instanceof Date) return isNaN(x.getTime()) ? "" : Utilities.formatDate(x, tz, (x.getHours() || x.getMinutes()) ? "dd/MM/yyyy HH:mm" : "dd/MM/yyyy");
    let s = String(x == null ? "" : x).trim();
    if (/^-?\d+(\.\d+)?$/.test(s.replace(/,/g, "")) && !/^0\d/.test(s)) s = String(Number(s.replace(/,/g, "")));
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    return m ? m[3] + "/" + m[2] + "/" + m[1] : s;
  };
  const out = [];
  pairs.forEach(p => {
    const a = norm(p[1]), b = norm(p[2]);
    if (a === b) return;
    out.push(a.length > 40 || b.length > 40 ? p[0] + " changed" : p[0] + " " + (a || "–") + " → " + (b || "–"));
  });
  const m = max || 5;
  return (out.length > m ? out.slice(0, m).concat("+" + (out.length - m) + " more") : out).join(" · ").substring(0, 400);
}
// ref = what the page opens when the notification is tapped, e.g. {k:"dlv", rid:12, wt:"1001"}; chg = what changed (text)
function ntf_(tab, form, action, parts, by, ref, chg) {
  if (NTF_SKIP.test(String(action))) return;
  try {
    const sh = ntfSheet_(), last = sh.getLastRow();
    const text = parts.map(x => String(x == null ? "" : x).trim()).filter(x => x && x !== "WT").join(" · ").substring(0, 90);
    const n = Math.max(last < 2 ? 0 : Number(sh.getRange(last, 1).getValue()) || 0, ntfLast_()) + 1;
    PropertiesService.getScriptProperties().setProperty(NTF_LAST_KEY, String(n));
    sh.getRange(Math.max(last, 1) + 1, 1, 1, NTF_HDR.length).setValues(slsSafe_([[n, new Date(), tab, form, action, text, ntfWho_(by), ref ? JSON.stringify(ref) : "", String(chg || "").substring(0, 400)]]));
    // remove rows older than 7 days (they are at the top; the row just added always stays)
    const from = Date.now() - NTF_DAYS * 864e5, lastNow = sh.getLastRow();
    const t0 = lastNow > 2 ? sh.getRange(2, 2).getValue() : null;                // SPEED: the whole time column is read only when the oldest row is really old
    if (t0 instanceof Date && t0.getTime() < from) {
      const times = sh.getRange(2, 2, lastNow - 1, 1).getValues();
      let old = 0;
      while (old < times.length - 1 && times[old][0] instanceof Date && times[old][0].getTime() < from) old++;
      if (old) sh.deleteRows(2, old);
    }
    CacheService.getScriptCache().remove("erp_ntf_list");
    CacheService.getScriptCache().removeAll(["erp_fu_rem"]);          // a save may have changed a follow-up date
  } catch (e) { Logger.log("notification: " + e); }
}
// Sales follow-ups that are due today or overdue (read only; cached for 5 minutes)
function ntfFollowups_() {
  try {
    const tz = Session.getScriptTimeZone(), today = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
    const c = CacheService.getScriptCache().get("erp_fu_rem");
    if (c) { const o = JSON.parse(c); if (o.day === today) return o; }
    const rawSh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SLS.REC), sh = rawSh ? wrapSheet_(rawSh, SLS.REC, SLS_HDR.REC) : null;
    const due = !sh || sh.getLastRow() < 2 ? [] : sh.getRange(2, 1, sh.getLastRow() - 1, Math.min(33, sh.getMaxColumns())).getValues()
      .filter(v => slsStr_(v[32]) === "")                                                       // not deleted
      .map(v => ({ id: slsStr_(v[0]), name: slsStr_(v[4]) || slsStr_(v[5]) || slsStr_(v[8]), date: slsD_(v[25], tz), code: slsStr_(v[24]) }))
      .filter(x => x.id && x.date && x.date <= today && SLS_CLOSED.indexOf(x.code) < 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    const o = { day: today, over: due.filter(x => x.date < today).length, today: due.filter(x => x.date === today).length, list: due.slice(0, 8) };
    CacheService.getScriptCache().put("erp_fu_rem", JSON.stringify(o), 300);
    return o;
  } catch (e) { Logger.log("follow-up reminder: " + e); return { over: 0, today: 0, list: [] }; }
}
// ---- read / unread / deleted state of each user, kept on the server (so a phone and a PC agree) ----
// The user is the signed-in e-mail; without one, the id this browser made (p.dev). ScriptProperties, key "ntfst_<user>".
const NTF_ST = "ntfst_";
function ntfUid_(dev) {
  const e = Session.getActiveUser().getEmail();
  if (e) return e.toLowerCase();
  const d = String(dev == null ? "" : dev).replace(/[^A-Za-z0-9_-]/g, "").substring(0, 40);
  return d ? "dev:" + d : "";
}
function ntfStateGet_(uid) {
  if (!uid) return null;
  try { const s = PropertiesService.getScriptProperties().getProperty(NTF_ST + uid); return s ? JSON.parse(s) : null; } catch (e) { return null; }
}
// Admin only: removes the rows from ERP_NOTIFICATIONS, so they are gone for everybody.  p = {ns: [No, ...]}
function deleteNotifications_impl_(p) {
  aclAdmin_(arguments);
  const want = {};
  (p && Array.isArray(p.ns) ? p.ns : []).forEach(x => { const n = Number(x); if (n > 0) want[n] = 1; });
  if (!Object.keys(want).length) return { ok: true, deleted: 0 };
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = ntfSheet_(), last = sh.getLastRow();
    if (last < 2) return { ok: true, deleted: 0 };
    const nos = sh.getRange(2, 1, last - 1, 1).getValues().map(v => Number(v[0]));
    PropertiesService.getScriptProperties().setProperty(NTF_LAST_KEY, String(nos.reduce((a, n) => Math.max(a, n || 0), ntfLast_())));
    if (sh.getMaxRows() <= last) sh.insertRowsAfter(sh.getMaxRows(), 1);     // a sheet must keep one row below the heading
    let deleted = 0;
    for (let i = nos.length - 1; i >= 0; i--) {                              // from the bottom, neighbouring rows together
      if (!want[nos[i]]) continue;
      let j = i;
      while (j > 0 && want[nos[j - 1]]) j--;
      sh.deleteRows(j + 2, i - j + 1);
      deleted += i - j + 1;
      i = j;
    }
    SpreadsheetApp.flush();
    ntfCache_(ntfRead_(sh));
    return { ok: true, deleted: deleted };
  } finally {
    lock.releaseLock();
  }
}
// p = {dev, from, read[], unread[], del[], clr}
function saveNotifState(p) {
  aclRead_(arguments);
  p = p || {};
  const uid = ntfUid_(p.dev);
  if (!uid) return { ok: false };
  const num = a => Array.isArray(a) ? a.map(Number).filter(n => n > 0 && isFinite(n)).slice(-300) : [];
  const mute = Array.isArray(p.mute) ? p.mute.map(String).filter(k => /^[a-z]{2,10}$/.test(k)).slice(0, 12) : [];      // sections this user switched off
  const st = { from: Number(p.from) || 0, read: num(p.read), unread: num(p.unread), del: num(p.del), clr: Number(p.clr) || 0, mute: mute };
  try { PropertiesService.getScriptProperties().setProperty(NTF_ST + uid, JSON.stringify(st)); } catch (e) { Logger.log("ntf state: " + e); return { ok: false }; }
  return { ok: true };
}
// p = {dev}. me = who is asking (the page does not notify you about your own actions)
function getNotifications(p) {
  aclRead_(arguments);
  let list = null;
  try {
    const c = CacheService.getScriptCache().get("erp_ntf_list");
    if (c) list = JSON.parse(c);
  } catch (e) {}
  if (!list) { list = ntfRead_(ntfSheet_()); ntfCache_(list); }
  const uid = ntfUid_(p && p.dev);
  return { items: list, last: ntfLast_(), fu: ntfFollowups_(), me: Session.getActiveUser().getEmail() || "", state: ntfStateGet_(uid) };
}


// ============================================================
// MACHINE SCHEDULE PLAN
//   MACHINE_PLAN               one row per planned job (unique "Job Ref"); a plan = Plan Date + Machine + Shift
//   (MACHINE_PLAN_PRIORITY_LOG / MACHINE_PLAN_STATUS_LOG are OFF by default: nothing in the web app reads them and
//    every priority / status change is already in AUDIT_LOG and ERP_NOTIFICATIONS. Set MP_HISTORY_SHEETS = true to get them back.)
// Production entries stay in PROCESS_LOG (column "Plan Job Ref"). RAW_Data is only read. Nothing is cleared:
// a deleted job is REALLY deleted (its row leaves the plan sheet, and so do its lines in the two history sheets, if they exist).
// ============================================================
const MP_HISTORY_SHEETS = false;     // false = the two extra history sheets are NOT created
const MP_SHEETS = {
  PLAN: ["MACHINE_PLAN", ["Job Ref","Plan Date","Machine","Shift","WT No","Lot No","Job Name","Order Qty","Plate / Set","Priority","Status",
    "Created At","Created By","Updated At","Updated By","Removed At","Removed By","Process","Submitted By","Remarks","Hold Reason","Moved From","Time","Started At","Ended At","Ended How","Forma Plan","Job Remarks"], [1, 2, 3, 4, 5, 6, 7, 9, 18, 19, 20, 21, 22, 23, 27, 28]],
  PRI: ["MACHINE_PLAN_PRIORITY_LOG", ["Changed At","Job Ref","Plan Date","Shift","Machine","WT No","Lot No","Previous Priority","New Priority","Changed By","Reason"], [2, 3, 5, 6, 7]],
  STA: ["MACHINE_PLAN_STATUS_LOG", ["Changed At","Job Ref","WT No","Lot No","Old Status","New Status","Changed By","Note"], [2, 3, 4]]
};
const SHEET_MEMO_ = {};          // SPEED: each of the busy sheets is opened and checked once per server call
function mpSheet_(key) { const k = "mp_" + key; return SHEET_MEMO_[k] || (SHEET_MEMO_[k] = mpSheetOpen_(key)); }
function mpSheetOpen_(key) {
  const def = MP_SHEETS[key], ss = SpreadsheetApp.getActiveSpreadsheet(), name = def[0], hdr = def[1];
  let sh = ss.getSheetByName(name);
  if (sh && isReady_("mp_" + name, hdr.length + "m1")) return wrapSheet_(sh, name, hdr);
  if (sh) {
    // columns added later of an OLD sheet (they were always put at the end)
    const n = hdr.length;
    if (sh.getMaxColumns() < n) sh.insertColumnsAfter(sh.getMaxColumns(), n - sh.getMaxColumns());
    if (String(sh.getRange(1, n).getValue()).trim() === "") hdr.forEach((nm, i) => {
      const h = sh.getRange(1, i + 1);
      if (String(h.getValue()).trim() !== "") return;
      if (def[2].indexOf(i + 1) >= 0) sh.getRangeList([slsCol_(i + 1) + ":" + slsCol_(i + 1)]).setNumberFormat("@");      // stays text (10:30 is not turned into a time value)
      h.setValue(nm).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    });
    markReady_("mp_" + name, hdr.length + "m1");
    return wrapSheet_(sh, name, hdr);
  }
  sh = ss.insertSheet(name);
  const H = layoutHdr_(name, hdr);
  if (sh.getMaxColumns() < H.length) sh.insertColumnsAfter(sh.getMaxColumns(), H.length - sh.getMaxColumns());
  sh.getRange(1, 1, 1, H.length).setValues([H]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
  sh.setFrozenRows(1);
  const txt = def[2].map(c => H.indexOf(hdr[c - 1]) + 1).filter(c => c > 0);                     // WT, Lot, dates, times stay text
  sh.getRangeList(txt.map(c => slsCol_(c) + ":" + slsCol_(c))).setNumberFormat("@");
  return wrapSheet_(sh, name, hdr);
}
function mpAppend_(key, rows) {
  if (!rows.length) return;
  if ((key === "PRI" || key === "STA") && !MP_HISTORY_SHEETS) return;
  const sh = mpSheet_(key);
  sh.getRange(Math.max(sh.getLastRow(), 1) + 1, 1, rows.length, rows[0].length).setValues(slsSafe_(rows));
  if (key === "PLAN") mpCacheClear_();
}
function mpOut_(v, tz) {
  const t = x => x instanceof Date ? Utilities.formatDate(x, tz, "dd/MM/yyyy HH:mm") : slsStr_(x);
  return { ref: slsStr_(v[0]), date: slsD_(v[1], tz), machine: slsStr_(v[2]), shift: slsStr_(v[3]), wt: slsStr_(v[4]), lot: slsStr_(v[5]), job: slsStr_(v[6]),
    qty: v[7] === "" || v[7] == null ? "" : v[7], plate: slsStr_(v[8]), pri: Number(v[9]) || 0, status: slsStr_(v[10]) || "PENDING", upd: t(v[13]), by: slsStr_(v[14]), proc: slsStr_(v[17]), sby: slsStr_(v[18]), rem: slsStr_(v[19]), hold: slsStr_(v[20]), moved: slsStr_(v[21]),
    time: v[22] instanceof Date ? Utilities.formatDate(v[22], tz, "HH:mm") : slsStr_(v[22]),
    start: t(v[23]), end: t(v[24]), how: slsStr_(v[25]), fp: slsStr_(v[26]), jrem: slsStr_(v[27]) };   // fp = formas planned for this job: "total,roman,size|F2:9–24:F+B|F3:25–40:F+B"
}
// all rows of the plan sheet: {sh, row, v, o, removed}
function mpAll_() {
  const sh = mpSheet_("PLAN"), last = sh.getLastRow(), tz = Session.getScriptTimeZone(), n = MP_SHEETS.PLAN[1].length;
  if (last < 2) return [];
  let ri = null;                                                                    // RAW_Data index, read once and only if a plan card has no job name / quantity (a temporary WT)
  return sh.getRange(2, 1, last - 1, n).getValues().map((v, i) => {
    const o = mpOut_(v, tz);
    if (o.wt && (!o.job || o.qty === "")) {
      if (!ri) { try { ri = rawIndex_(); } catch (e) { ri = {}; } }
      const raw = ri[o.wt.toUpperCase() + "|" + o.lot] || ri[o.wt.toUpperCase() + "|"] || null;
      if (raw) { if (!o.job) o.job = slsStr_(raw.job); if (o.qty === "" && raw.oq != null) o.qty = raw.oq; }
    }
    return { sh: sh, row: i + 2, v: v, o: o, removed: slsStr_(v[15]) !== "" };
  }).filter(x => x.o.ref);
}
// SPEED: only the Job Ref and Removed columns are scanned, then just that one row is read (not the whole plan sheet)
function mpFind_(ref) {
  const sh = mpSheet_("PLAN"), last = sh.getLastRow(), n = MP_SHEETS.PLAN[1].length;
  if (last < 2 || !ref) return null;
  const refs = sh.getRange(2, 1, last - 1, 1).getValues(), rem = sh.getRange(2, 16, last - 1, 1).getValues();
  for (let i = 0; i < refs.length; i++) {
    if (slsStr_(refs[i][0]) !== ref || slsStr_(rem[i][0]) !== "") continue;
    const v = sh.getRange(i + 2, 1, 1, n).getValues()[0];
    return { sh: sh, row: i + 2, v: v, o: mpOut_(v, Session.getScriptTimeZone()), removed: false };
  }
  return null;
}
// who is saving: the signed-in person (Login ID / name), else the Google e-mail (a person who signed in with a PIN has no e-mail here)
const whoNow_ = () => (ACL_ME_ && (ACL_ME_.name || ACL_ME_.id)) || Session.getActiveUser().getEmail() || "unknown";
const mpWho_ = name => Session.getActiveUser().getEmail() || slsStr_(name).substring(0, 60) || "Web user";
function mpWrite_(x) { x.sh.getRange(x.row, 1, 1, x.v.length).setValues(slsSafe_([x.v])); x.o = mpOut_(x.v, Session.getScriptTimeZone()); mpCacheClear_(); }
// REAL delete of the production entries (PROCESS_LOG) that belong to the deleted plan jobs (column "Plan Job Ref" = 17th column).
// Called while the script lock is held. Returns the number of entries deleted.
// SPEED: deletes many rows with one call per block of neighbouring rows (a deleteRow call per row is very slow). rows = sheet row numbers, any order.
function delRows_(sh, rows) {
  const r = rows.slice().sort((a, b) => b - a);
  for (let i = 0; i < r.length;) {
    let j = i; while (j + 1 < r.length && r[j + 1] === r[j] - 1) j++;
    sh.deleteRows(r[j], j - i + 1);
    i = j + 1;
  }
}
function plogDelByRefs_(refs) {
  const want = {};
  (refs || []).forEach(r => { const k = slsStr_(r).trim(); if (k) want[k] = true; });
  if (!Object.keys(want).length) return 0;
  const sh = plogSheet_(), last = sh.getLastRow();
  if (last < 2) return 0;
  const col = sh.getRange(2, 17, last - 1, 1).getValues();
  const hit = [];
  for (let i = col.length - 1; i >= 0; i--) if (want[slsStr_(col[i][0]).trim()]) hit.push(i + 2);
  delRows_(sh, hit);
  return hit.length;
}
// REAL delete of the history lines of deleted jobs: MACHINE_PLAN_STATUS_LOG and MACHINE_PLAN_PRIORITY_LOG (Job Ref = column B in both).
// refs = the Job Refs. A history sheet that does not exist (MP_HISTORY_SHEETS = false) is skipped, it is never created here. Returns the number of lines deleted.
function mpDelHistory_(refs) {
  const want = {};
  (refs || []).forEach(r => { const k = slsStr_(r).trim(); if (k) want[k] = true; });
  if (!Object.keys(want).length) return 0;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let n = 0;
  ["STA", "PRI"].forEach(key => {
    const sh = ss.getSheetByName(MP_SHEETS[key][0]);
    if (!sh) return;
    const last = sh.getLastRow();
    if (last < 2) return;
    const col = sh.getRange(2, 2, last - 1, 1).getValues();
    const hit = [];
    for (let i = col.length - 1; i >= 0; i--) if (want[slsStr_(col[i][0]).trim()]) hit.push(i + 2);
    delRows_(sh, hit); n += hit.length;
  });
  return n;
}
// REAL delete of plan rows (the row leaves the sheet), and of the status / priority log lines of those jobs. list = entries of mpAll_() to delete.
// others (optional) = the other entries of the same mpAll_() read: their .row is moved up, so a later mpWrite_(x) still hits the right row.
function mpDelRows_(list, others) {
  if (!list || !list.length) return;
  const rows = list.map(x => x.row).sort((a, b) => b - a), sh = list[0].sh;
  delRows_(sh, rows);                                                  // few calls: neighbouring rows go in one block
  (others || []).forEach(y => { if (list.indexOf(y) < 0) y.row -= rows.filter(r => r < y.row).length; });
  mpCacheClear_();
  try { mpDelHistory_(list.map(x => x.o.ref)); } catch (e) { Logger.log("mp history delete: " + e); }       // the job is gone: its history lines go too
}
// called only while the script lock is held
function mpSetStatus_(x, status, by, note, at) {
  const old = x.o.status, now = at || new Date(), who = mpWho_(by);        // "at": the moment an offline entry was made
  x.v[10] = status; x.v[13] = now; x.v[14] = who;
  x.v[20] = status === "HOLD" && String(note).indexOf("hold: ") === 0 ? String(note).substring(6) : "";        // why it is on hold
  if (status === "RUNNING" && !x.v[23]) x.v[23] = now;                                                          // Started At: the first time it ran
  if (status === "COMPLETED") { x.v[24] = now; x.v[25] = "Manual"; } else if (old === "COMPLETED") { x.v[24] = ""; x.v[25] = ""; }   // Ended At / Ended How (Reopen clears them)
  mpWrite_(x);
  mpAppend_("STA", [[now, x.o.ref, x.o.wt, x.o.lot, old, status, who, slsStr_(note).substring(0, 300)]]);
}
// ---- AUTO-COMPLETE: a RUNNING job that nobody touched for MP_AUTO_DONE_HOURS hours is marked COMPLETED ----
// "Touched" = the last status change of the job, or the last process entry saved for it. HOLD jobs are never changed.
// If it was closed too early, press Reopen on the job. Set MP_AUTO_DONE_HOURS = 0 to switch this off.
// It runs when the Machine Plan is read (at most once in 10 minutes) and every 5 minutes from the warmWebCache trigger.
const MP_AUTO_DONE_HOURS = 24;
function mpAutoComplete_(force) {
  if (!(MP_AUTO_DONE_HOURS > 0)) return;
  const cache = CacheService.getScriptCache();
  if (!force && cache.get("mp_autodone")) return;
  cache.put("mp_autodone", "1", 600);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const run = mpAll_().filter(x => !x.removed && x.o.status === "RUNNING");
    if (!run.length) return;
    const last = {}, sh = plogSheet_(), n = sh.getLastRow();
    if (n >= 2) sh.getRange(2, 1, n - 1, PLOG_HDR.length).getValues().forEach(v => {
      const r = String(v[16] || ""), t = v[9] instanceof Date ? v[9].getTime() : 0;
      if (r && t > (last[r] || 0) && !plogDeleted_(v)) last[r] = t;
    });
    const limit = Date.now() - MP_AUTO_DONE_HOURS * 3600000, now = new Date();
    run.forEach(x => {
      const u = x.v[13] instanceof Date ? x.v[13].getTime() : 0, t = Math.max(u, last[x.o.ref] || 0);
      if (!t || t >= limit) return;
      x.v[10] = "COMPLETED"; x.v[13] = now; x.v[14] = "Auto (no activity for " + MP_AUTO_DONE_HOURS + " h)"; x.v[20] = "";
      x.v[24] = new Date(t); x.v[25] = "Auto-completed (no activity for " + MP_AUTO_DONE_HOURS + " h)";      // End = the last activity, not the time the system noticed
      mpWrite_(x);
      mpAppend_("STA", [[now, x.o.ref, x.o.wt, x.o.lot, "RUNNING", "COMPLETED", x.v[14], "auto-complete"]]);
    });
  } catch (e) { Logger.log("mpAutoComplete_: " + e); } finally { lock.releaseLock(); }
}
// ---- AUTOMATIC CARRY-FORWARD: a planned job that is still PENDING when its plan time is over moves to TODAY's plan of the same machine and shift ----
// DAY plan (8am-8pm of date D)   : over at the end of D (00:00 of D+1)
// NIGHT plan (8pm of D - 8am D+1): over at 08:00 of D+1
// Only PENDING jobs move (RUNNING / HOLD / COMPLETED stay where they are). They go after the jobs already in today's plan.
// "Moved From" keeps the ORIGINAL date, so the page can show "Delayed N days". Runs every 5 min (warmWebCache) and when the plans are read.
const MP_AUTO_ROLL = true;
function mpAutoRoll_(force) {
  if (!MP_AUTO_ROLL) return;
  const cache = CacheService.getScriptCache();
  if (!force && cache.get("mp_autoroll")) return;
  cache.put("mp_autoroll", "1", 300);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const tz = Session.getScriptTimeZone(), now = new Date();
    const today = Utilities.formatDate(now, tz, "yyyy-MM-dd"), hr = Number(Utilities.formatDate(now, tz, "H"));
    const yesterday = Utilities.formatDate(new Date(now.getTime() - 86400000), tz, "yyyy-MM-dd");
    const all = mpAll_().filter(x => !x.removed);
    const over = x => x.o.status === "PENDING" && x.o.date &&
      (x.o.shift === "NIGHT" ? (x.o.date < yesterday || (x.o.date === yesterday && hr >= 8)) : x.o.date < today);
    const late = all.filter(over);
    if (!late.length) return;
    const groups = {};
    late.forEach(x => { const k = x.o.machine + "|" + x.o.shift; (groups[k] = groups[k] || []).push(x); });
    Object.keys(groups).forEach(k => {
      const items = groups[k].sort((a, b) => a.o.date.localeCompare(b.o.date) || a.o.pri - b.o.pri), machine = items[0].o.machine, shift = items[0].o.shift;
      const target = all.filter(x => x.o.date === today && x.o.machine === machine && x.o.shift === shift);
      let n = target.reduce((m, x) => Math.max(m, x.o.pri), 0);
      const head = target.find(x => x.o.sby || x.o.rem), moved = [], sources = {};
      items.forEach(x => {
        if (target.some(y => mpClash_(x.o, x.o.fp, y.o, y.o.fp))) return;     // already planned today: leave it
        sources[x.o.date] = true;
        x.v[21] = [x.o.moved, [x.o.date, machine, shift].join("|")].filter(Boolean).join(";");
        x.v[1] = today; x.v[9] = ++n; x.v[13] = now; x.v[14] = "Auto (carried forward)";
        x.v[18] = head ? head.o.sby : x.o.sby; x.v[19] = head ? head.o.rem : x.o.rem;
        mpWrite_(x);
        mpAppend_("STA", [[now, x.o.ref, x.o.wt, x.o.lot, "PENDING", "PENDING", "Auto (carried forward)", "moved " + x.o.date + " → " + today]]);
        moved.push(x);
      });
      Object.keys(sources).forEach(d => {                                                                            // the jobs left behind in the old plan: priority 1, 2, 3…
        all.filter(y => y.o.date === d && y.o.machine === machine && y.o.shift === shift && moved.indexOf(y) < 0)
          .sort((a, b) => a.o.pri - b.o.pri).forEach((y, i) => { if (y.o.pri !== i + 1) { y.v[9] = i + 1; mpWrite_(y); } });
      });
      if (moved.length) {
        try { ntf_("opr", "Machine Schedule Plan", "jobs carried forward to today", [machine, shift, moved.map(x => "WT " + x.o.wt).slice(0, 6).join(", ") + (moved.length > 6 ? " +" + (moved.length - 6) + " more" : "")], null,
          { k: "plan", ref: moved[0].o.ref }, "Not done on the planned date: " + moved.length + " job(s) moved to " + today.split("-").reverse().join("/")); } catch (e) { Logger.log("mp roll ntf: " + e); }
      }
    });
  } catch (e) { Logger.log("mpAutoRoll_: " + e); } finally { lock.releaseLock(); }
}
function mpHasEntries_(ref) {
  const sh = plogSheet_(), last = sh.getLastRow();
  if (last < 2) return false;
  return sh.getRange(2, 1, last - 1, PLOG_HDR.length).getValues().some(v => String(v[16] || "") === ref && !plogDeleted_(v));
}

// ---- cache of the plan list (the page asks for it often; reading the whole sheet every time made the section slow) ----
// Every write above clears it at once, so the page never shows old data after a save. A manual edit made directly in the
// sheet shows up after MP_CACHE_TTL seconds at the latest.
const MP_CACHE_KEY = "wt_mpjobs";
const MP_CACHE_TTL = 120;
function mpCacheClear_() {
  try {
    const c = CacheService.getScriptCache(), n = parseInt(c.get(MP_CACHE_KEY + "_n"), 10) || 0, keys = [MP_CACHE_KEY + "_n"];
    for (let i = 0; i < n; i++) keys.push(MP_CACHE_KEY + "_" + i);
    c.removeAll(keys);
  } catch (e) { Logger.log("mp cache clear: " + e); }
}
function getMachinePlans(since) {      // since = the version the page already has: if nothing changed, only {same:true} is sent back (cheap refresh)
  aclRead_(arguments);
  since = (typeof since === "number" || typeof since === "string") ? String(since) : "";
  try { mpAutoComplete_(false); } catch (e) { Logger.log("mp auto: " + e); }
  try { mpAutoRoll_(false); } catch (e) { Logger.log("mp roll: " + e); }
  try {
    const b = zcacheGetB64_(MP_CACHE_KEY);
    if (b) { const o = zDecode_(b); if (since && o && o.v && String(o.v) === since) return { same: true, v: o.v }; return o; }
  } catch (e) { Logger.log("mp cache get: " + e); }
  const out = { jobs: mpAll_().filter(x => !x.removed).map(x => x.o), v: Date.now() };
  try { zcachePutB64_(MP_CACHE_KEY, zEncode_(out), MP_CACHE_TTL); } catch (e) { Logger.log("mp cache put: " + e); }
  return out;
}

// p = {date, machine, shift, jobs:[{ref, wt, lot, plate}] in priority order, removed:[ref], by, reason}
// The page makes the ref of a new job, so sending the same plan twice never creates a second job.
// one WT + Lot may be in a plan more than once only when every job has its OWN formas (forma-wise planning)
function mpClash_(a, aFp, b, bFp) {
  if (String(a.wt).toUpperCase() !== String(b.wt).toUpperCase() || a.lot !== b.lot) return false;
  const items = fp => String(fp || "").split("|").slice(1).map(s => { const q = s.split(":"); return { k: q[0], s: q[2] || "F+B" }; });
  const x = items(aFp), y = items(bFp);
  if (!x.length || !y.length) return true;
  return x.some(i => y.some(j => i.k === j.k && (i.s === j.s || i.s === "F+B" || j.s === "F+B")));
}
const mpFp_ = s => slsStr_(s).replace(/[^\w ,:+–\-.#|]/g, "").substring(0, 700);        // forma plan text: letters, digits and  , : + – - . # |  only
function saveMachinePlan_impl_(p) {
  acl_("opr", true, arguments);
  p = p || {};
  const date = slsStr_(p.date), machine = slsStr_(p.machine).substring(0, 80), shift = slsStr_(p.shift).toUpperCase();
  if (!slsPD_(date)) throw new Error("Select the Plan Date");
  if (date < Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd")) throw new Error("Past dates cannot be planned. Select today or a future date.");
  if (!machine) throw new Error("Select the Machine");
  if (shift !== "DAY" && shift !== "NIGHT") throw new Error("Select the Shift (DAY / NIGHT)");
  const list = Array.isArray(p.jobs) ? p.jobs : [], gone = Array.isArray(p.removed) ? p.removed.map(slsStr_) : [];
  if (!list.length && !gone.length) throw new Error("Add at least one job");
  const sby = slsStr_(p.by).substring(0, 60), rem = slsStr_(p.remarks).substring(0, 500);
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const all = mpAll_(), byRef = {}, now = new Date(), who = mpWho_(p.by), reason = slsStr_(p.reason).substring(0, 300);
    all.forEach(x => byRef[x.o.ref] = x);
    const same = x => !x.removed && x.o.date === date && x.o.machine === machine && x.o.shift === shift;
    const planSby = sby || (all.find(x => same(x) && x.o.sby) || { o: {} }).o.sby || "";          // name left blank: the earlier one stays
    // ---- check everything first: nothing is written if one row is wrong ----
    const remove = gone.map(ref => byRef[ref]).filter(x => x && !x.removed);
    remove.forEach(x => {
      if (!same(x)) throw new Error("A removed job does not belong to this plan. Refresh the page.");
      if (x.o.status !== "PENDING" || mpHasEntries_(x.o.ref)) throw new Error("WT " + x.o.wt + " cannot be removed: it is " + x.o.status + " or has production entries");
    });
    let live = null;
    const seen = {}, order = [];
    const timeOf = (j, i, cur) => {
      if (j.time === undefined) return cur;
      const x = slsStr_(j.time);
      if (x && !/^([01]\d|2[0-3]):[0-5]\d$/.test(x)) throw new Error("Job " + (i + 1) + ": the Time is not valid");
      return x;
    };
    const procOf = (j, i, cur) => {
      if (j.proc === undefined) return cur;
      const x = slsStr_(j.proc).toUpperCase();
      if (x && x !== cur && plogProcs_().indexOf(x) < 0) throw new Error("Job " + (i + 1) + ": select a Process from the list");
      return x;
    };
    list.forEach((j, i) => {
      const ref = slsStr_(j.ref), old = byRef[ref], label = "Job " + (i + 1) + ": ";
      if (!/^MPJ-[A-Za-z0-9]{6,40}$/.test(ref) || seen[ref]) throw new Error(label + "invalid job reference. Refresh the page.");
      seen[ref] = true;
      if (gone.indexOf(ref) >= 0) return;
      if (old) {
        if (!same(old)) throw new Error(label + "this job was removed or belongs to another plan. Refresh the page.");
        order.push({ old: old, plate: slsStr_(j.plate).substring(0, 100), proc: procOf(j, i, old.o.proc), time: timeOf(j, i, old.o.time), fp: j.fp === undefined ? old.o.fp : mpFp_(j.fp), jrem: j.jrem === undefined ? old.o.jrem : slsStr_(j.jrem).substring(0, 300) });
        return;
      }
      const wt = slsStr_(j.wt);
      let lot = slsStr_(j.lot);
      if (!wt) throw new Error(label + "enter the WT No");
      if (!live) live = rawIndex_(true);
      const wi = live[wt.toUpperCase()];
      if (!wi) throw new Error(label + 'WT "' + wt + '" was not found in RAW_Data');
      if (!lot) {
        if (wi.lots.length > 1) throw new Error(label + "WT " + wt + " has several lots (" + wi.lots.join(", ") + "). Select the Lot No.");
        if (wi.lots.length === 1) lot = wi.lots[0];
      }
      const raw = live[wt.toUpperCase() + "|" + lot];
      if (!raw) throw new Error(label + 'Lot "' + lot + '" does not exist under WT ' + wt);
      if (slsStr_(raw.status) === "Cancelled") throw new Error(label + "WT " + wt + " is Cancelled");
      order.push({ add: { ref: ref, wt: wt, lot: lot, job: raw.job, qty: raw.oq }, plate: slsStr_(j.plate).substring(0, 100), proc: procOf(j, i, ""), time: timeOf(j, i, ""), fp: mpFp_(j.fp), jrem: slsStr_(j.jrem).substring(0, 300) });
    });
    // jobs of this plan that the page did not know about (added by someone else) stay, after the others
    all.filter(x => same(x) && !seen[x.o.ref] && gone.indexOf(x.o.ref) < 0).sort((a, b) => a.o.pri - b.o.pri)
      .forEach(x => order.push({ old: x, plate: x.o.plate, proc: x.o.proc, time: x.o.time, fp: x.o.fp, jrem: x.o.jrem }));
    order.forEach((e, n) => {
      const j = e.old ? e.old.o : e.add;
      if (order.slice(0, n).some(o => mpClash_(j, e.fp, o.old ? o.old.o : o.add, o.fp))) throw new Error("WT " + j.wt + (j.lot ? " / Lot " + j.lot : "") + " is in this plan twice (same forma)");
    });
    // ---- write ----
    const pchg = [];                                              // what changed in this save (for the notification)
    remove.forEach(x => pchg.push("Removed WT " + x.o.wt));
    mpDelRows_(remove, all);                                      // REAL delete: the rows leave the plan sheet (the other rows move up in memory)
    const add = [], pri = [];
    order.forEach((e, i) => {
      const n = i + 1;
      if (e.old) {
        const x = e.old, prev = x.o.pri;
        const sameJob = prev === n && x.o.plate === e.plate && x.o.proc === e.proc && x.o.time === e.time && x.o.fp === e.fp && x.o.jrem === e.jrem;
        if (sameJob && x.o.sby === planSby && x.o.rem === rem) return;
        x.v[18] = planSby; x.v[19] = rem;                       // who submitted the plan, and its remarks
        if (sameJob) { mpWrite_(x); return; }
        if (prev !== n) { pri.push([now, x.o.ref, date, shift, machine, x.o.wt, x.o.lot, prev, n, who, reason]); pchg.push("WT " + x.o.wt + " priority " + prev + " → " + n); }
        if (x.o.plate !== e.plate) pchg.push("WT " + x.o.wt + " plate " + (x.o.plate || "–") + " → " + (e.plate || "–"));
        if (x.o.proc !== e.proc) pchg.push("WT " + x.o.wt + " process " + (x.o.proc || "–") + " → " + (e.proc || "–"));
        if (x.o.time !== e.time) pchg.push("WT " + x.o.wt + " time " + (x.o.time || "–") + " → " + (e.time || "–"));
        if (x.o.fp !== e.fp) pchg.push("WT " + x.o.wt + " forma plan " + (e.fp ? "set" : "cleared"));
        x.v[8] = e.plate; x.v[17] = e.proc; x.v[22] = e.time; x.v[26] = e.fp; x.v[27] = e.jrem; x.v[9] = n; x.v[13] = now; x.v[14] = who;       // status and production stay as they are
        mpWrite_(x);
      } else {
        const a = e.add;
        pchg.push("Added WT " + a.wt + (a.lot ? " / " + a.lot : ""));
        add.push([a.ref, date, machine, shift, a.wt, a.lot, a.job, a.qty, e.plate, n, "PENDING", now, who, now, who, "", "", e.proc, planSby, rem, "", "", e.time, "", "", "", e.fp, e.jrem]);
      }
    });
    mpAppend_("PLAN", add);
    mpAppend_("PRI", pri);
    ntf_("opr", "Machine Schedule Plan", "plan saved", [machine, date.split("-").reverse().join("/"), shift, order.length + " job(s)", sby ? "by " + sby : ""], null,
      { k: "plan", ref: order.length ? (order[0].old ? order[0].old.o.ref : order[0].add.ref) : "" },
      pchg.slice(0, 5).concat(pchg.length > 5 ? ["+" + (pchg.length - 5) + " more"] : []).join(" · ").substring(0, 400));
    return getMachinePlans();
  } finally { lock.releaseLock(); }
}

// p = {refs: [...], to: "yyyy-MM-dd", by}. Unfinished jobs go to another date (same machine and shift), after the jobs already there.
// The row itself moves, so its status and production entries stay with it; "Moved From" keeps the old date for the day report.
function moveMachineJobs_impl_(p) {
  acl_("opr", true, arguments);
  p = p || {};
  const to = slsStr_(p.to), refs = Array.isArray(p.refs) ? p.refs.map(slsStr_) : [];
  if (!slsPD_(to)) throw new Error("Select the new date");
  if (to < Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd")) throw new Error("Past dates cannot be selected. Select today or a future date.");
  if (!refs.length) throw new Error("Select at least one job");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const all = mpAll_().filter(x => !x.removed), now = new Date(), who = mpWho_(p.by);
    const pick = all.filter(x => refs.indexOf(x.o.ref) >= 0).sort((a, b) => a.o.pri - b.o.pri);
    if (pick.length !== refs.length) throw new Error("A job was not found. Refresh the page.");
    const first = pick[0].o;
    pick.forEach(x => {
      if (x.o.date !== first.date || x.o.machine !== first.machine || x.o.shift !== first.shift) throw new Error("Move the jobs of one plan at a time");
      if (x.o.status === "COMPLETED") throw new Error("WT " + x.o.wt + " is already COMPLETED");
      if (x.o.date === to) throw new Error("Select a different date");
    });
    const plan = d => all.filter(x => x.o.date === d && x.o.machine === first.machine && x.o.shift === first.shift);
    const target = plan(to);
    pick.forEach(x => {
      if (target.some(y => mpClash_(x.o, x.o.fp, y.o, y.o.fp)))
        throw new Error("WT " + x.o.wt + (x.o.lot ? " / Lot " + x.o.lot : "") + " is already in the plan of that date");
    });
    const rest = plan(first.date).filter(x => refs.indexOf(x.o.ref) < 0).sort((a, b) => a.o.pri - b.o.pri);
    let n = target.reduce((m, x) => Math.max(m, x.o.pri), 0);
    const head = target.find(x => x.o.sby || x.o.rem);
    pick.forEach(x => {
      x.v[21] = [x.o.moved, [first.date, first.machine, first.shift].join("|")].filter(Boolean).join(";");
      x.v[1] = to; x.v[9] = ++n; x.v[13] = now; x.v[14] = who;
      x.v[18] = head ? head.o.sby : x.o.sby; x.v[19] = head ? head.o.rem : "";
      mpWrite_(x);
    });
    rest.forEach((x, i) => { if (x.o.pri !== i + 1) { x.v[9] = i + 1; mpWrite_(x); } });
    ntf_("opr", "Machine Schedule Plan", "jobs moved to " + to.split("-").reverse().join("/"), [first.machine, first.shift, pick.map(x => "WT " + x.o.wt).join(", ")], null,
      { k: "plan", ref: pick[0].o.ref }, "Date " + first.date.split("-").reverse().join("/") + " → " + to.split("-").reverse().join("/"));
    return getMachinePlans();
  } finally { lock.releaseLock(); }
}

// p = {refs: [...], by}. Deletes planned jobs of one plan. The row is REALLY deleted from the plan sheet,
// and so are the production entries (PROCESS_LOG) that were made for these jobs (they are linked by "Plan Job Ref").
function deleteMachineJobs_impl_(p) {
  aclDel_("opr", arguments);
  p = p || {};
  const refs = Array.isArray(p.refs) ? p.refs.map(slsStr_) : [];
  if (!refs.length) throw new Error("Select at least one job");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const all = mpAll_().filter(x => !x.removed), now = new Date(), who = mpWho_(p.by);
    const pick = all.filter(x => refs.indexOf(x.o.ref) >= 0);
    if (!pick.length) throw new Error("Already deleted. Refresh the page.");
    const first = pick[0].o;
    const left = all.filter(x => x.o.date === first.date && x.o.machine === first.machine && x.o.shift === first.shift && refs.indexOf(x.o.ref) < 0);
    const nEnt = plogDelByRefs_(pick.map(x => x.o.ref));                               // REAL delete: the production entries of these jobs leave PROCESS_LOG
    mpDelRows_(pick, left);                                                            // REAL delete: the rows leave the plan sheet
    left.sort((a, b) => a.o.pri - b.o.pri).forEach((x, i) => { if (x.o.pri !== i + 1) { x.v[9] = i + 1; mpWrite_(x); } });
    ntf_("opr", "Machine Schedule Plan", "deleted from plan", [first.machine, first.date.split("-").reverse().join("/"), first.shift, pick.map(x => "WT " + x.o.wt).join(", ")], null, null, nEnt ? nEnt + " production entr" + (nEnt === 1 ? "y" : "ies") + " deleted too" : "");
    return getMachinePlans();
  } finally { lock.releaseLock(); }
}

// p = {ref, action: "hold" | "resume" | "complete" | "reopen", expect (status the page shows), by}
function setMachinePlanStatus_impl_(p) {
  acl_("opr", true, arguments);
  p = p || {};
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const x = mpFind_(slsStr_(p.ref));
    if (!x) throw new Error("This planned job was not found. Refresh the page.");
    const cur = x.o.status, a = slsStr_(p.action);
    if (p.expect && cur !== p.expect) throw new Error("The status has changed to " + cur + ". Refresh the page.");
    let to = "";
    if (a === "start" && cur === "PENDING") to = "RUNNING";             // one tap at the machine; no production record is made
    else if (a === "hold" && cur === "RUNNING") to = "HOLD";
    else if (a === "resume" && cur === "HOLD") to = "RUNNING";
    else if (a === "complete" && (cur === "RUNNING" || cur === "HOLD")) to = "COMPLETED";
    else if (a === "reopen" && cur === "COMPLETED") to = mpHasEntries_(x.o.ref) ? "HOLD" : "PENDING";
    else throw new Error("This change is not possible for a " + cur + " job");
    const why = slsStr_(p.reason).substring(0, 200);
    if (a === "hold" && !why) throw new Error("Select the reason for HOLD");
    mpSetStatus_(x, to, p.by, a === "hold" ? "hold: " + why : a);
    ntf_("opr", "Machine Schedule Plan", "status: " + to, ["WT " + x.o.wt, x.o.lot ? "Lot " + x.o.lot : "", x.o.machine, to === "HOLD" ? why : ""], null, { k: "job", ref: x.o.ref }, "Status " + cur + " → " + to);
    return { job: x.o };
  } finally { lock.releaseLock(); }
}

// ============================================================
// MACHINE CONSOLE (section "Machine Console"): the operator opens his machine, sees the planned jobs and presses one button.
//   Start job : the Machine Plan job becomes RUNNING (Started At is noted) and a process entry "IN PRINT" is saved
//               (so Production Process Tracking shows the job as In Printing).
//   Complete  : the COUNTER (sheets printed on the machine) is saved on a process entry "PRINTED", the job becomes COMPLETED
//               (Ended At is noted).
// p = {ref, action: "start" | "complete" | "undo", operator, counter, expect (the status the page saw), token, at (offline entries)}
// ============================================================
// page numbers typed by the operator. A hyphen becomes a dash so that the sheet does not turn "1-16" into a date.
const fmaPages_ = p => slsStr_(p).replace(/^[=+\s]+/, "").replace(/\s*[-\/]\s*/g, "–").substring(0, 40);
// A correction of the SAME job updates its saved forma + side. Every other save (a reprint, another job) gets its OWN new row,
// so older data is never written over. mine(row) says which rows belong to this save. Returns the updated row, or null = new entry.
// Called while the script lock is held.
// EVERY save is a NEW row. A counter that was saved earlier (same WT / Lot / forma / artwork, any shift or day) is NEVER changed or replaced by a later save:
// both entries stay and are added up. (A wrong entry is corrected with "Edit" / "Delete" on that one entry.)
function mcnAction_impl_(p) {
  aclAny_(["mcn", "kun", "opr"], true, arguments);
  p = p || {};
  const a = slsStr_(p.action), operator = slsStr_(p.operator).substring(0, 80), token = slsStr_(p.token).substring(0, 60);
  if (a !== "start" && a !== "complete" && a !== "undo") throw new Error("Unknown action");
  if (!operator) throw new Error("Enter the operator name");
  // FORMA jobs (book / magazine / diary): the End saves ONE forma + side; the job is completed only when p.final is set
  const forma = slsStr_(p.forma).substring(0, 20), fpages = fmaPages_(p.pages), fside = slsStr_(p.side).toUpperCase();
  const ffin = p.final === 1 || p.final === "1" || p.final === true;
  if (a === "complete" && forma && ["F", "B", "F+B"].indexOf(fside) < 0) throw new Error("Select the side (Front / Back / Front + Back)");
  let counter = "";
  if (a === "complete") {
    const s = slsStr_(p.counter).replace(/,/g, "");
    if (s === "") throw new Error("Enter the counter (sheets printed on the machine)");        // the counter is REQUIRED to end a job
    counter = Number(s);
    if (isNaN(counter) || counter < 0) throw new Error("Counter must be a number (0 or more)");
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const x = mpFind_(slsStr_(p.ref));
    if (!x) throw new Error("This planned job was not found. Refresh the page.");
    const cur = x.o.status, at = atOr_(p), tz = Session.getScriptTimeZone();
    const email = Session.getActiveUser().getEmail() || "";
    const sh0 = plogSheet_(), last0 = sh0.getLastRow();
    if (token && last0 >= 2) {                                                       // the same button sent twice: nothing is saved again
      const n = Math.min(last0 - 1, 200), recent = sh0.getRange(last0 - n + 1, 1, n, PLOG_HDR.length).getValues();
      for (let i = recent.length - 1; i >= 0; i--) if (String(recent[i][11]) === token) return { dup: true, job: x.o, row: plogOut_(recent[i], tz) };
    }
    if (p.expect && cur !== p.expect) throw new Error("The status has changed to " + cur + ". Refresh the page.");
    if (a === "start" && cur !== "PENDING" && cur !== "HOLD") throw new Error("This job is " + cur + ": it cannot be started");
    if (a === "complete" && cur !== "RUNNING" && cur !== "HOLD" && cur !== "PENDING" && !(forma && cur === "COMPLETED")) throw new Error("This job is " + cur + ": it cannot be completed");
    if (a === "undo") {                                                              // a job was started by mistake: take the start back
      if (cur !== "RUNNING") throw new Error("This job is " + cur + ": there is no start to undo");
      const psh = plogSheet_(), plast = psh.getLastRow(), ref = x.o.ref;
      let startRow = -1, startV = null, others = 0;
      if (plast >= 2) {
        const vals = psh.getRange(2, 1, plast - 1, PLOG_HDR.length).getValues();
        for (let i = vals.length - 1; i >= 0; i--) {
          const v = vals[i];
          if (String(v[16] || "") !== ref || plogDeleted_(v)) continue;
          const isStart = String(v[3]).trim().toUpperCase() === "IN PRINT" && String(v[8] || "").indexOf("Machine Console · job ") === 0;
          if (isStart) { if (startRow < 0) { startRow = i + 2; startV = v; } }          // the latest start of the Machine Console
          else if (!String(v[19] || "").trim()) others++;                               // anything else was entered after / besides it (earlier FORMA entries do not block the undo)
        }
      }
      if (others) throw new Error("Production entries are already saved for this job, so the start cannot be undone. Delete those entries in Production Process Tracking first.");
      let delId = "";
      if (startRow > 0) {                                                               // the IN PRINT entry of that start is deleted (same real delete as Delete entry)
        psh.deleteRow(startRow);                                                        // REAL delete of that IN PRINT row
        delId = String(startV[0]);
      }
      const wasHold = startV && String(startV[8] || "").indexOf("Machine Console · job resumed") === 0;
      const hm = wasHold ? /was on hold: (.*)$/.exec(String(startV[8] || "")) : null;
      if (!wasHold) x.v[23] = "";                                                       // Started At: it never really started
      mpSetStatus_(x, wasHold ? "HOLD" : "PENDING", operator, "Start undone on Machine Console", at);
      if (wasHold) { x.v[20] = hm ? hm[1] : ""; mpWrite_(x); }                           // back on hold, with its reason
      try { ntf_("opr", "Machine Console", "job start undone", ["WT " + x.o.wt, x.o.lot ? "Lot " + x.o.lot : "", x.o.machine, operator], null, { k: "job", ref: x.o.ref }, ""); } catch (e) { Logger.log("mcn ntf: " + e); }
      return { dup: false, undone: true, job: x.o, row: null, delId: delId };
    }
    const c = plogCheck_({ wt: x.o.wt, lot: x.o.lot, process: a === "start" ? "IN PRINT" : "PRINTED", sheets: counter, machine: x.o.machine, operator: operator,
      remarks: a === "start" ? (cur === "HOLD" ? "Machine Console · job resumed · was on hold: " + x.o.hold : "Machine Console · job started") : "Machine Console · printed" + (x.o.start ? " · started " + x.o.start : "") + (slsStr_(p.remarks).trim() ? " · " + slsStr_(p.remarks).trim().substring(0, 300) : "") }, "");
    const sh = plogSheet_(), last = sh.getLastRow();
    const id = "PE-" + Utilities.formatDate(new Date(), tz, "yyMMdd-HHmmss") + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
    const rec = [id, c.wt, c.lot, c.proc, c.sheets, c.pieces, c.machine, c.operator, c.remarks, at, email || c.operator, token, "", "", "", "", x.o.ref, c.waste, plogSrc_(p.src) || PLOG_SRC.mcn, forma, fpages, forma ? fside : ""];
    sh.getRange(Math.max(last, 1) + 1, 1, 1, rec.length).setValues([rec]);                       // always a NEW row (never overwrites an earlier counter)
    const saved = null;
    const partial = a === "complete" && forma && !ffin;                              // more formas to print: the job goes back to waiting (it is not completed)
    const more = a === "complete" && !!forma && (p.more === 1 || p.more === true);   // more formas follow in this same save: status stays
    if (partial && !more && cur !== "COMPLETED") x.v[23] = "";                                                       // the next forma gets its own start time
    if (!more && cur !== "COMPLETED") mpSetStatus_(x, a === "start" ? "RUNNING" : partial ? "PENDING" : "COMPLETED", operator, a === "start" ? "Started on Machine Console" : partial ? "Forma " + forma + " " + fside + " printed · more formas to print" : "Printed on Machine Console", at);   // only after the entry is saved
    try { ntf_("opr", "Machine Console", a === "start" ? "job started (IN PRINT)" : "job printed", ["WT " + x.o.wt, x.o.lot ? "Lot " + x.o.lot : "", x.o.machine, operator], null, { k: "job", ref: x.o.ref }, a === "complete" && counter !== "" ? "Counter " + counter + " sheets" : ""); } catch (e) { Logger.log("mcn ntf: " + e); }
    return { dup: false, job: x.o, row: plogOut_(saved || rec, tz) };
  } finally { lock.releaseLock(); }
}

// ============================================================
// ACCESS CONTROL  ->  sheet "ACCESS_CONTROL"   (managed by the Admin from the page: tab "Access Control")
// One row per person: Login ID | Name | Admin | Access | Active | ... | PIN Hash.   Access looks like  wtf:edit,dlv:view
//   edit = can see and change that section,  view = can only look,  (missing) = section is hidden.
// A person is recognised in TWO ways (no matter how the web app is deployed):
//   1. Login ID + PIN typed on the sign-in screen (works everywhere), or
//   2. the Google e-mail, if the Login ID of the row is that e-mail and the app can read it.
// People who are NOT recognised get "full" access or "none" (Admin chooses; "none" shows the sign-in screen).
// FIRST TIME: change ADMIN_PIN in setupAccessControl() below and run it once from the editor.
// ============================================================
const ACL_SHEET = "ACCESS_CONTROL", ACL_HDR = ["Login ID", "Name", "Admin", "Access", "Active", "Updated At", "Updated By", "PIN Hash", "Can Delete"], ACL_CK = "wt_acl_users2", ACL_DAYS = 30;
const ACL_TABS = { all: "All Data", dash: "Dashboard", hist: "Client History", prod: "Job Analysis", mac: "Machine Analysis", pdn: "Production",
  opr: "Machine Schedule Plan", mcn: "Machine Console", kun: "Kundli Console", qpr: "Quick Print Entry", dlv: "Delivery Schedule Plan", wtf: "WT Form", ppt: "Production Process Tracking", sales: "Sales Management", stk: "Stock Management", pre: "Pre-Press Management", pap: "Paper Stock" };
let ACL_ME_ = null;      // who is calling (worked out once per server call)

function aclSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(ACL_SHEET);
  const fresh = !sh;
  if (fresh) sh = ss.insertSheet(ACL_SHEET);
  if (sh.getMaxColumns() < ACL_HDR.length) sh.insertColumnsAfter(sh.getMaxColumns(), ACL_HDR.length - sh.getMaxColumns());
  if (fresh) {
    const H = layoutHdr_(ACL_SHEET, ACL_HDR);
    sh.getRange(1, 1, 1, H.length).setValues([H]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
    fmtByName_(sh, { "Login ID": "@", "Name": "@", "Updated At": "dd/MM/yyyy HH:mm" });
    widthByName_(sh, { "Login ID": 220, "Name": 160, "Access": 360 });
  } else {
    const h = sh.getRange(1, 1, 1, ACL_HDR.length).getValues()[0];
    if (h.some(x => String(x).trim() === "")) sh.getRange(1, 1, 1, ACL_HDR.length).setValues([h.map((x, i) => String(x).trim() === "" ? ACL_HDR[i] : x)]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
  }
  return wrapSheet_(sh, ACL_SHEET, ACL_HDR);
}
function aclParse_(s) {
  const o = {};
  String(s || "").split(",").forEach(x => { const p = x.split(":"), k = p[0].trim(), v = (p[1] || "").trim(); if (ACL_TABS[k] && (v === "view" || v === "edit")) o[k] = v; });
  return o;
}
const aclStr_ = o => Object.keys(o || {}).filter(k => ACL_TABS[k] && (o[k] === "view" || o[k] === "edit")).map(k => k + ":" + o[k]).join(",");
function aclUsers_(fresh) {
  const cache = CacheService.getScriptCache();
  if (!fresh) { try { const c = cache.get(ACL_CK); if (c) return JSON.parse(c); } catch (e) {} }
  const sh = aclSheet_(), last = sh.getLastRow();
  const vals = last < 2 ? [] : sh.getRange(2, 1, last - 1, 9).getValues(), users = [];
  vals.forEach((v, k) => {
    if (slsStr_(v[0]) === "") return;      // a blank row is skipped, but every person keeps the REAL sheet row he lives in (row)
    users.push({ id: slsStr_(v[0]).toLowerCase(), name: slsStr_(v[1]), admin: slsStr_(v[2]).toLowerCase() === "yes", acc: aclParse_(v[3]), active: slsStr_(v[4]).toLowerCase() !== "no", hash: slsStr_(v[7]), del: slsStr_(v[8]).toLowerCase() === "yes", row: k + 2 });
  });
  try { cache.put(ACL_CK, JSON.stringify(users), 300); } catch (e) {}
  return users;
}
const aclPub_ = users => users.map(u => ({ id: u.id, name: u.name, admin: u.admin, acc: u.acc, active: u.active, hasPin: !!u.hash, del: !!u.del }));   // the PIN hash never leaves the server
// The Admin's saved choice wins. Nothing saved: people must sign in, but only once an Admin with a PIN exists (so nobody is locked out before setup).
const aclMode_ = () => PropertiesService.getScriptProperties().getProperty("acl_unlisted") || (aclUsers_().some(u => u.admin && u.active && u.hash) ? "none" : "full");

// ---- PIN hash and sign-in token (the token is signed with a secret that only the server knows; a new PIN cancels old tokens) ----
const aclHex_ = b => b.map(x => ("0" + (x & 255).toString(16)).slice(-2)).join("");
function aclSecret_() {
  const pr = PropertiesService.getScriptProperties();
  let s = pr.getProperty("acl_secret");
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); pr.setProperty("acl_secret", s); }
  return s;
}
const aclHash_ = (id, pin) => aclHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, aclSecret_() + "|" + id + "|" + pin));
const aclSig_ = (id, exp, h) => aclHex_(Utilities.computeHmacSha256Signature(id + "|" + exp + "|" + String(h).substring(0, 16), aclSecret_()));
function aclTokenUser_(args, users) {
  let t = "";
  for (let i = 0; args && i < args.length; i++) { const a = args[i]; if (a && typeof a === "object" && typeof a.__t === "string") { t = a.__t; break; } }
  const m = /^([^|]+)\|(\d+)\|([0-9a-f]+)$/.exec(t);
  if (!m) return null;
  const u = users.find(x => x.id === m[1]);
  return u && u.active && u.hash && +m[2] > Date.now() && aclSig_(u.id, m[2], u.hash) === m[3] ? u : null;
}

// who is calling:  { id, name, admin, acc, blocked, login, msg, signed }
function aclMe_(args) {
  if (ACL_ME_) return ACL_ME_;
  const users = aclUsers_(), email = slsStr_(Session.getActiveUser().getEmail()).toLowerCase();
  const tu = aclTokenUser_(args, users), me = tu || (email ? users.find(u => u.id === email) : null) || null;
  const all = {}; Object.keys(ACL_TABS).forEach(k => all[k] = "edit");
  const no = (msg, login) => ({ id: me ? me.id : "", email: email, blocked: true, login: !!login, admin: false, acc: {}, msg: msg });
  let r;
  if (me) {
    if (!me.active) r = no("Your access is switched off. Please contact the Admin.");
    else if (me.admin) r = { id: me.id, email: email, admin: true, acc: all, del: true, blocked: false, login: false, msg: "" };
    else if (!Object.keys(me.acc).length) r = no("No section has been given to you yet. Please contact the Admin.");
    else r = { id: me.id, email: email, admin: false, acc: me.acc, del: !!me.del, blocked: false, login: false, msg: "" };
  } else if (aclMode_() === "none") r = no("Please sign in with your Login ID and PIN.", true);
  else r = { id: "", email: email, admin: false, acc: all, del: true, blocked: false, login: false, msg: "" };
  r.name = me ? (me.name || me.id) : ""; r.signed = !!tu;
  return (ACL_ME_ = r);
}
const aclDeny_ = (w, t) => new Error("You do not have " + (w ? "edit " : "") + "access to " + t + ". Please ask the Admin.");
function aclRead_(args) { const me = aclMe_(args); if (me.blocked) throw new Error(me.msg); return me; }
function acl_(tab, write, args) { const me = aclRead_(args); if (me.admin) return me; const lv = me.acc[tab]; if (!lv || (write && lv !== "edit")) throw aclDeny_(write, ACL_TABS[tab]); return me; }
function aclAny_(tabs, write, args) { const me = aclRead_(args); if (me.admin) return me; if (!tabs.some(t => me.acc[t] && (!write || me.acc[t] === "edit"))) throw aclDeny_(write, tabs.map(t => ACL_TABS[t]).join(" / ")); return me; }
function aclAdmin_(args) { const me = aclRead_(args); if (!me.admin) throw new Error("Only the Admin can do this."); return me; }

// ---- called by the page ----
function getMyAccess() { const m = aclMe_(arguments); return { id: m.id, email: m.email, name: m.name, signed: m.signed, admin: m.admin, del: !!m.del, acc: m.acc, blocked: m.blocked, login: !!m.login, msg: m.msg }; }
// p = {id, pin}  ->  {token, name}.   5 wrong tries lock that ID for 10 minutes.
function loginUser_impl_(p) {
  p = p || {};
  const id = slsStr_(p.id).toLowerCase(), pin = String(p.pin == null ? "" : p.pin), cache = CacheService.getScriptCache();
  const fk = "acl_f_" + id.replace(/[^a-z0-9]/g, "_").substring(0, 40), fails = parseInt(cache.get(fk) || "0", 10);
  if (fails >= 5) throw new Error("Too many wrong tries. Please wait 10 minutes.");
  const u = aclUsers_(true).find(x => x.id === id);
  if (!u || !u.active || !u.hash || u.hash !== aclHash_(id, pin)) { cache.put(fk, String(fails + 1), 600); Utilities.sleep(600); throw new Error("Wrong Login ID or PIN."); }
  cache.remove(fk);
  const exp = Date.now() + ACL_DAYS * 864e5;
  return { token: id + "|" + exp + "|" + aclSig_(id, exp, u.hash), name: u.name || u.id };
}
function getAccessAdmin() { aclAdmin_(arguments); return { users: aclPub_(aclUsers_(true)), unlisted: aclMode_(), mgrSet: !!mgrHash_() }; }
// Two kinds of call:
//  1) ONE change of an existing person (only that field is changed, everything else stays as it is on the server):
//       {id, tab, level}  ("view" | "edit" | "" = hidden)   |   {id, flag:"admin"|"active"|"del", on}   |   {id, accAll:"opr:edit,mcn:view", role}   |   {id, setPin:true, pin}
//  2) a NEW person: {id, name, pin, admin, active, acc, isNew:true}   (refused if the Login ID already exists, so nobody's access is wiped by mistake)
function saveAccessUser_impl_(p) {
  aclAdmin_(arguments); p = p || {};
  const id = slsStr_(p.id).toLowerCase(), pin = String(p.pin == null ? "" : p.pin);
  const partial = p.tab !== undefined || p.flag !== undefined || p.accAll !== undefined || p.setPin === true;
  if (!/^[a-z0-9][a-z0-9._@+\-]{1,59}$/.test(id)) throw new Error("Login ID: 2-60 letters / digits (. _ @ + - allowed), no spaces");
  if (pin && (pin.length < 4 || pin.length > 20)) throw new Error("PIN must be 4 to 20 characters");
  if (p.setPin === true && !pin) throw new Error("Type the new PIN");
  const lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
    const sh = aclSheet_(), users = aclUsers_(true), i = users.findIndex(u => u.id === id);
    let rec;
    if (partial) {
      if (i < 0) throw new Error("This person is no longer in the list. Refresh the page.");
      const o = users[i];
      rec = { id: o.id, name: o.name, admin: o.admin, del: o.del, active: o.active, acc: Object.assign({}, o.acc), hash: o.hash };
      if (p.tab !== undefined) {
        const t = String(p.tab), lv = String(p.level || "");
        if (!ACL_TABS[t]) throw new Error("Unknown section: " + t);
        if (lv === "view" || lv === "edit") rec.acc[t] = lv; else delete rec.acc[t];
      }
      if (p.flag !== undefined) {
        const f = String(p.flag);
        if (f !== "admin" && f !== "active" && f !== "del") throw new Error("Unknown setting: " + f);
        rec[f] = !!p.on;
      }
      if (p.accAll !== undefined) rec.acc = aclParse_(String(p.accAll));
      if (pin) rec.hash = aclHash_(id, pin);
    } else {
      if (p.isNew && i >= 0) throw new Error("Login ID \"" + id + "\" already exists. Choose another ID, or change that person from the list.");
      rec = { id: id, name: slsStr_(p.name).substring(0, 80), admin: !!p.admin, del: !!p.del, active: p.active !== false, acc: aclParse_(aclStr_(p.acc)), hash: pin ? aclHash_(id, pin) : (i >= 0 ? users[i].hash : "") };
    }
    const next = i >= 0 ? users.map((u, k) => k === i ? rec : u) : users.concat([rec]);
    if (!next.some(u => u.admin && u.active)) throw new Error("At least one active Admin must remain.");
    const row = [rec.id, rec.name, rec.admin ? "Yes" : "No", aclStr_(rec.acc), rec.active ? "Yes" : "No", new Date(), ACL_ME_ ? ACL_ME_.id : "", rec.hash, rec.del ? "Yes" : "No"];
    sh.getRange(i >= 0 ? users[i].row : Math.max(sh.getLastRow(), 1) + 1, 1, 1, row.length).setValues(slsSafe_([row]));
    CacheService.getScriptCache().remove(ACL_CK);
  } finally { lock.releaseLock(); }
  return { users: aclPub_(aclUsers_(true)) };
}
function deleteAccessUser_impl_(p) {
  aclAdmin_(arguments);
  const id = slsStr_(p && p.id).toLowerCase();
  const lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
    const sh = aclSheet_(), users = aclUsers_(true), i = users.findIndex(u => u.id === id);
    if (i < 0) return { users: aclPub_(users) };
    if (!users.some((u, k) => k !== i && u.admin && u.active)) throw new Error("At least one active Admin must remain.");
    sh.deleteRow(users[i].row);
    CacheService.getScriptCache().remove(ACL_CK);
  } finally { lock.releaseLock(); }
  return { users: aclPub_(aclUsers_(true)) };
}
// p = {mode: "full" | "none"}  - what people who are NOT recognised get ("none" = they must sign in)
function saveAccessDefault_impl_(p) {
  aclAdmin_(arguments);
  const m = (p && p.mode) === "none" ? "none" : "full";
  PropertiesService.getScriptProperties().setProperty("acl_unlisted", m);
  return { unlisted: m };
}
// ---- MANAGER VIEW of the Machine Console ----
// The Admin opens it freely. Everybody else must type the "Manager password" that the Admin sets in Access Control.
// A correct password gives a short signed pass (token) for MGR_MIN minutes; the page throws it away the moment the person leaves Manager view, so every new entry asks for the password again. The manager-only actions (re-order / move jobs, machine photos)
// check that pass on the SERVER, so hiding a button on the page is not the only protection. A new password cancels all old passes.
const MGR_PROP = "acl_mgr_hash", MGR_MIN = 15;
const mgrHash_ = () => PropertiesService.getScriptProperties().getProperty(MGR_PROP) || "";
const mgrSig_ = (id, exp, h) => aclHex_(Utilities.computeHmacSha256Signature("mgr|" + id + "|" + exp + "|" + String(h).substring(0, 16), aclSecret_()));
function mgrOk_(p, args) {
  const me = aclRead_(args);
  if (me.admin) return me;
  const t = String((p && p.__mg) || ""), m = /^([^|]*)\|(\d+)\|([0-9a-f]+)$/.exec(t), h = mgrHash_();
  if (!m || !h || m[1] !== String(me.id || "") || +m[2] < Date.now() || mgrSig_(m[1], m[2], h) !== m[3])
    throw new Error("Manager view password required. Open Manager view again and enter the password.");
  return me;
}
// p = {pin}  ->  {token, minutes, admin}.   5 wrong tries lock that person for 10 minutes.
function mcnManagerUnlock_impl_(p) {
  const me = aclAny_(["mcn", "kun", "opr"], false, arguments); p = p || {};
  if (me.admin) return { token: "", minutes: 0, admin: true };
  const h = mgrHash_();
  if (!h) throw new Error("Manager view is only for the Admin. The Admin has not set a Manager password yet.");
  const pin = String(p.pin == null ? "" : p.pin), cache = CacheService.getScriptCache();
  const fk = "mgr_f_" + String(me.id || "anon").replace(/[^a-z0-9]/gi, "_").substring(0, 40), fails = parseInt(cache.get(fk) || "0", 10);
  if (fails >= 5) throw new Error("Too many wrong tries. Please wait 10 minutes.");
  if (aclHash_("__manager__", pin) !== h) { cache.put(fk, String(fails + 1), 600); Utilities.sleep(600); throw new Error("Wrong Manager password."); }
  cache.remove(fk);
  const exp = Date.now() + MGR_MIN * 60000;
  return { token: String(me.id || "") + "|" + exp + "|" + mgrSig_(String(me.id || ""), exp, h), minutes: MGR_MIN, admin: false };
}
function mcnManagerUnlock() { return aud_("mcnManagerUnlock", mcnManagerUnlock_impl_, arguments); }
// p = {pin}  sets or changes the Manager password;  p = {clear:true}  removes it (then ONLY the Admin can use Manager view).  Admin only.
function saveManagerPassword_impl_(p) {
  aclAdmin_(arguments); p = p || {};
  const pr = PropertiesService.getScriptProperties();
  if (p.clear) { pr.deleteProperty(MGR_PROP); return { mgrSet: false }; }
  const pin = String(p.pin == null ? "" : p.pin);
  if (pin.length < 4 || pin.length > 20) throw new Error("Manager password must be 4 to 20 characters");
  pr.setProperty(MGR_PROP, aclHash_("__manager__", pin));
  return { mgrSet: true };
}
function saveManagerPassword() { return aud_("saveManagerPassword", saveManagerPassword_impl_, arguments); }
// Run ONCE from the Apps Script editor. 1) change ADMIN_PIN below  2) press Run.
// It makes the first Admin (Login ID "admin"). Change the PIN later from the page if you like.
function setupAccessControl() {
  maintOk_(arguments);
  const ADMIN_ID = "admin", ADMIN_PIN = "CHANGE-THIS-PIN";
  if (ADMIN_PIN === "CHANGE-THIS-PIN") throw new Error("First change ADMIN_PIN inside setupAccessControl(), then run it again.");
  const sh = aclSheet_(), users = aclUsers_(true), i = users.findIndex(u => u.id === ADMIN_ID);
  const row = [ADMIN_ID, "Admin", "Yes", "", "Yes", new Date(), "setup", aclHash_(ADMIN_ID, ADMIN_PIN), "Yes"];
  sh.getRange(i >= 0 ? users[i].row : Math.max(sh.getLastRow(), 1) + 1, 1, 1, row.length).setValues([row]);
  CacheService.getScriptCache().remove(ACL_CK);
  Logger.log("Admin ready. Open the web app, sign in with Login ID  admin  and your PIN, then open Access Control.");
}

// ---- "Delete" is a separate right: only the Admin, or people the Admin ticked "Can delete" ----
function aclDel_(tabs, args) {
  const me = Array.isArray(tabs) ? aclAny_(tabs, true, args) : acl_(tabs, true, args);
  if (!me.admin && !me.del) throw new Error("Only the Admin can delete. Please ask the Admin.");
  return me;
}
// p = {old, pin}  - a signed-in person changes their own PIN; returns a fresh sign-in token
function changeMyPin_impl_(p) {
  p = p || {};
  const me = aclRead_(arguments), pin = String(p.pin == null ? "" : p.pin), old = String(p.old == null ? "" : p.old);
  if (!me.id) throw new Error("Please sign in with your Login ID first.");
  if (pin.length < 4 || pin.length > 20) throw new Error("PIN must be 4 to 20 characters");
  const lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
    const sh = aclSheet_(), users = aclUsers_(true), i = users.findIndex(u => u.id === me.id);
    if (i < 0) throw new Error("User not found.");
    if (users[i].hash && users[i].hash !== aclHash_(me.id, old)) throw new Error("Current PIN is wrong.");
    const h = aclHash_(me.id, pin);
    sh.getRange(users[i].row, 8).setValue(h);
    CacheService.getScriptCache().remove(ACL_CK);
    const exp = Date.now() + ACL_DAYS * 864e5;
    return { token: me.id + "|" + exp + "|" + aclSig_(me.id, exp, h) };
  } finally { lock.releaseLock(); }
}

// ============================================================
// ACTIVITY LOG  ->  sheet "AUDIT_LOG": who did what and when (written after every successful save / delete / access change)
// ============================================================
const AUD_SHEET = "AUDIT_LOG";
const AUD_MAP = {
  editRouteSaved: ["Edited", "Route & Follow-up"],
  preSave: ["Saved", "Pre-Press"], preDelete: ["DELETED", "Pre-Press"],
  saveDelivery: ["Saved", "Delivery"], markDelivered: ["Marked delivered / undone", "Delivery"], deleteDelivery: ["DELETED", "Delivery"],
  saveWtForm: ["Saved", "WT Form"], deleteWtForm: ["DELETED", "WT Form"], saveDropdownList: ["Edited list", "Dropdowns"],
  saveMachinePlan: ["Saved", "Machine Plan"], moveMachineJobs: ["Moved jobs", "Machine Plan"], deleteMachineJobs: ["DELETED", "Machine Plan"], setMachinePlanStatus: ["Status changed", "Machine Plan"], mcnAction: ["Job started / printed", "Machine Console"], qprRemove: ["Quick print undone / DELETED", "Quick Print Entry"], qprEdit: ["Quick print edited", "Quick Print Entry"], mcnHold: ["Job put on HOLD", "Machine Console"], mcnMove: ["Job moved / re-ordered", "Machine Console"], saveMachineImage: ["Machine photo changed", "Machine Console"], mcnQuick: ["Printed entry (job not in plan)", "Quick Print Entry"], mcnPrintedEdit: ["Printed job edited", "Machine Console"], mcnPrintedRemove: ["Job DELETED (plan + process log)", "Machine Console"],
  saveOperatorStart: ["Started run", "Operator"], saveOperatorEnd: ["Ended run", "Operator"], saveOperatorEdit: ["Edited run", "Operator"], cancelOperatorRun: ["Cancelled run", "Operator"], deleteOperatorRun: ["DELETED run", "Operator"],
  saveProcessEntry: ["Saved", "Process Tracking"], updateProcessEntry: ["Updated", "Process Tracking"], deleteProcessEntry: ["DELETED", "Process Tracking"],
  saveSalesEnquiry: ["Saved", "Sales"], updateSalesStatus: ["Status changed", "Sales"], addSalesFollowup: ["Follow-up added", "Sales"], assignSalesEnquiry: ["Assigned", "Sales"], linkSalesWt: ["WT linked / unlinked", "Sales"],
  deleteSalesEnquiries: ["DELETED", "Sales"], saveSalesEmployee: ["Saved staff", "Sales"], saveSalesDropdown: ["Edited list", "Sales"],
  saveAccessUser: ["Access changed", "Access Control"], deleteAccessUser: ["DELETED person", "Access Control"], saveAccessDefault: ["Setting changed", "Access Control"], saveManagerPassword: ["Manager password changed / removed", "Access Control"], mcnManagerUnlock: ["Manager view opened", "Machine Console"],
  mcnEntryRemove: ["One printed entry DELETED", "Machine Console"],
  saveWtImage: ["WT photo saved / changed", "WT Photos"], deleteWtImage: ["WT photo DELETED", "WT Photos"],
  stkSave: ["Saved entry", "Stock"], stkEdit: ["Edited entry", "Stock"], stkSetMin: ["Item settings changed", "Stock"], stkSupSave: ["Supplier saved", "Stock"], stkSupAssign: ["Supplier assigned to items", "Stock"], stkCountApply: ["Physical stock count", "Stock"], stkAddItem: ["Item added", "Stock"], stkImport: ["Opening stock imported", "Stock"],
  deleteNotifications: ["DELETED", "Notifications"], deleteAuditLog: ["DELETED", "Activity Log"],
  setJobPriority: ["Urgent flag changed", "Process"], saveJobPrep: ["Saved", "Delay reason"], saveJobRoute: ["Route set", "Process route"], deleteJobRoute: ["DELETED", "Process route"], saveRouteSend: ["Sent to process / vendor", "Process route"], removeRouteSend: ["Send removed", "Process route"], saveRouteReady: ["Ready to dispatch confirmed", "Process route"], clearRouteReady: ["Ready to dispatch undone", "Process route"], saveDie: ["Saved", "Die master"], loginUser: ["Signed in", "Login"], changeMyPin: ["PIN changed", "Login"] };
// the Activity Log sheet (created here, with its headings, the first time it is needed)
function auditSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(AUD_SHEET);
  if (!sh) {
    sh = ss.insertSheet(AUD_SHEET);
    sh.getRange(1, 1, 1, 5).setValues([["Time", "Who", "Action", "Section", "Details"]]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
    sh.getRange("A:A").setNumberFormat("dd/MM/yyyy HH:mm:ss");
    sh.setColumnWidth(1, 150); sh.setColumnWidth(2, 200); sh.setColumnWidth(3, 170); sh.setColumnWidth(4, 150); sh.setColumnWidth(5, 520);
  }
  return sh;
}
function auditWrite_(who, action, section, details) {
  const esc = v => typeof v === "string" && /^[=+\-@]/.test(v) ? "'" + v : v;
  auditSheet_().appendRow([new Date(), who, action, section, String(details == null ? "" : details).substring(0, 400)].map(esc));
}
// run the real function, then log it.
// Entries made without internet carry a "__q" id: if the same id comes again (the page re-sent it after a broken connection),
// it was already saved, so it is NOT saved twice.
function aud_(name, fn, args) {
  const a0 = args && args[0], qid = (a0 && typeof a0 === "object" && a0.__q) ? String(a0.__q).substring(0, 60) : "";
  if (qid) { try { if (CacheService.getScriptCache().get("q_" + qid)) return { dup: true, again: true }; } catch (e) {} }
  const r = fn.apply(null, args);
  if (qid) { try { CacheService.getScriptCache().put("q_" + qid, "1", 21600); } catch (e) {} }
  try { audit_(name, args); } catch (e) {}
  return r;
}
// Time of an entry made without internet: the page sends the moment it was entered. Believed only when it is sensible
// (not in the future, not older than 14 days); otherwise the server's own time is used.
function atOr_(p) {
  const t = p && p.at ? new Date(p.at) : null, now = Date.now();
  if (t && !isNaN(t.getTime()) && t.getTime() <= now + 60000 && now - t.getTime() <= 14 * 86400000) return t;
  return new Date();
}
function audit_(name, args) {
  const info = AUD_MAP[name]; if (!info) return;
  let obj = null; const parts = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a && typeof a === "object" && !Array.isArray(a)) { if (typeof a.__t === "string") continue; if (!obj) obj = a; }
    else if (Array.isArray(a)) parts.push(a.length + " items");
    else if (a != null && a !== "") parts.push(String(a).substring(0, 40));
  }
  if (obj) {
    Object.keys(obj).forEach(k => { const v = obj[k];
      if (/^(pin|old|token|__t|__q|at|data)$/i.test(k)) return;
      if (Array.isArray(v)) parts.push(k + "=" + v.length + " items");
      else if (v !== null && v !== "" && typeof v !== "object" && parts.length < 10) parts.push(k + "=" + String(v).substring(0, 40)); });
  }
  const who = (ACL_ME_ && (ACL_ME_.name || ACL_ME_.id)) || (obj && obj.id) || "(not signed in)";
  auditWrite_(who, info[0], info[1], parts.join(" · "));
}
// ---- Activity Log: read (with filters) and delete (Admin only) ----
const AUD_SHOW = 500;                                   // newest entries sent to the page
function audFilter_(p) {                                // p = {from, to, who, action, section, q}   (dates as yyyy-MM-dd)
  p = p || {}; const tz = Session.getScriptTimeZone(), f = { from: null, to: null };
  const day = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) ? Utilities.parseDate(String(s), tz, "yyyy-MM-dd").getTime() : null;
  f.from = day(p.from);
  const t = day(p.to); f.to = t == null ? null : t + 86400000;      // "to" day is included
  f.who = String(p.who || ""); f.action = String(p.action || ""); f.section = String(p.section || "");
  f.q = String(p.q || "").trim().toLowerCase();
  return f;
}
const audBlank_ = r => r.every(c => c === "" || c == null || String(c).trim() === "");     // an empty row (no data in columns A-E)
function audMatch_(r, f) {
  if (audBlank_(r)) return false;                       // empty rows are never counted, shown or matched
  if (f.from != null || f.to != null) {
    const t = r[0] instanceof Date ? r[0].getTime() : NaN;
    if (isNaN(t) || (f.from != null && t < f.from) || (f.to != null && t >= f.to)) return false;
  }
  if (f.who && String(r[1]) !== f.who) return false;
  if (f.action && String(r[2]) !== f.action) return false;
  if (f.section && String(r[3]) !== f.section) return false;
  if (f.q && [r[1], r[2], r[3], r[4]].join(" ").toLowerCase().indexOf(f.q) < 0) return false;
  return true;
}
const audStamp_ = (r, tz) => (r[0] instanceof Date ? Utilities.formatDate(r[0], tz, "yyyyMMddHHmmss") : String(r[0])) + "|" + r[1] + "|" + r[2];
function getAuditLog(p) {
  aclAdmin_(arguments);
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(AUD_SHEET), last = sh ? sh.getLastRow() : 1;
  const empty = { rows: [], matched: 0, total: 0, blank: 0, opts: { who: [], action: [], section: [] } };
  if (last < 2) return empty;
  const tz = Session.getScriptTimeZone(), f = audFilter_(p), v = sh.getRange(2, 1, last - 1, 5).getValues();
  const o = { who: {}, action: {}, section: {} }, out = []; let matched = 0, blank = 0;
  for (let i = v.length - 1; i >= 0; i--) {                         // newest first
    const r = v[i];
    if (audBlank_(r)) { blank++; continue; }                        // skip empty rows
    o.who[r[1]] = 1; o.action[r[2]] = 1; o.section[r[3]] = 1;
    if (!audMatch_(r, f)) continue;
    matched++;
    if (out.length < AUD_SHOW) out.push([r[0] instanceof Date ? Utilities.formatDate(r[0], tz, "dd/MM/yyyy HH:mm") : String(r[0]),
      String(r[1]), String(r[2]), String(r[3]), String(r[4]), i + 2, audStamp_(r, tz)]);        // 5 = sheet row, 6 = check stamp
  }
  const keys = x => Object.keys(x).filter(Boolean).sort((a, b) => a.localeCompare(b));
  return { rows: out, matched: matched, total: v.length - blank, blank: blank, opts: { who: keys(o.who), action: keys(o.action), section: keys(o.section) } };
}
// Admin only.  Removes the rows from the AUDIT_LOG sheet itself.
//   p = {ids: [[sheetRow, stamp], ...]}                       -> exactly those entries (an entry that changed meanwhile is skipped)
//   p = {from, to, who, action, section, q, expect}           -> every entry matching the filter (empty filter = the whole log)
function deleteAuditLog_impl_(p) {
  aclAdmin_(arguments);
  p = p || {};
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(AUD_SHEET), last = sh ? sh.getLastRow() : 1;
    if (last < 2) return { ok: true, deleted: 0, skipped: 0 };
    const tz = Session.getScriptTimeZone(), v = sh.getRange(2, 1, last - 1, 5).getValues(), del = new Array(v.length);
    let skipped = 0, count = 0, extra = 0;
    if (p.blank === true) {                                                   // only the empty rows (no data) are removed
      v.forEach((r, i) => { if (audBlank_(r)) { del[i] = true; count++; } });
    } else if (Array.isArray(p.ids) && p.ids.length) {
      p.ids.forEach(x => {
        const i = Number(x && x[0]) - 2;
        if (i >= 0 && i < v.length && !del[i] && audStamp_(v[i], tz) === String(x[1])) { del[i] = true; count++; } else skipped++;
      });
    } else {
      const f = audFilter_(p);
      v.forEach((r, i) => { if (audMatch_(r, f)) { del[i] = true; count++; } });
      if (p.expect != null && Number(p.expect) !== count)
        throw new Error("The log changed since you loaded it (" + count + " entries match now, not " + p.expect + "). Please refresh and try again.");
      if (!f.from && f.to == null && !f.who && !f.action && !f.section && !f.q)      // the whole log: the empty rows go too
        v.forEach((r, i) => { if (audBlank_(r) && !del[i]) { del[i] = true; extra++; } });
    }
    if (!count && !extra) return { ok: true, deleted: 0, skipped: skipped };
    if (sh.getMaxRows() <= last) sh.insertRowsAfter(sh.getMaxRows(), 1);      // a sheet must keep one row below the heading
    for (let i = v.length - 1; i >= 0; i--) {                                 // from the bottom, neighbouring rows together
      if (!del[i]) continue;
      let j = i;
      while (j > 0 && del[j - 1]) j--;
      sh.deleteRows(j + 2, i - j + 1);
      i = j;
    }
    SpreadsheetApp.flush();
    return { ok: true, deleted: count, skipped: skipped };
  } finally {
    lock.releaseLock();
  }
}

// ---- public entry points (each runs the real function, then writes the Activity Log) ----
function saveDelivery() { return aud_("saveDelivery", saveDelivery_impl_, arguments); }
function markDelivered() { return aud_("markDelivered", markDelivered_impl_, arguments); }
function deleteDelivery() { return aud_("deleteDelivery", deleteDelivery_impl_, arguments); }
function saveWtForm() { return aud_("saveWtForm", saveWtForm_impl_, arguments); }
function deleteWtForm() { return aud_("deleteWtForm", deleteWtForm_impl_, arguments); }
function saveDropdownList() { return aud_("saveDropdownList", saveDropdownList_impl_, arguments); }
function saveMachinePlan() { return aud_("saveMachinePlan", saveMachinePlan_impl_, arguments); }
function moveMachineJobs() { return aud_("moveMachineJobs", moveMachineJobs_impl_, arguments); }
function deleteMachineJobs() { return aud_("deleteMachineJobs", deleteMachineJobs_impl_, arguments); }
function setMachinePlanStatus() { return aud_("setMachinePlanStatus", setMachinePlanStatus_impl_, arguments); }
function mcnAction() { return aud_("mcnAction", mcnAction_impl_, arguments); }
function saveOperatorStart() { return aud_("saveOperatorStart", saveOperatorStart_impl_, arguments); }
function saveOperatorEnd() { return aud_("saveOperatorEnd", saveOperatorEnd_impl_, arguments); }
function saveOperatorEdit() { return aud_("saveOperatorEdit", saveOperatorEdit_impl_, arguments); }
function cancelOperatorRun() { return aud_("cancelOperatorRun", cancelOperatorRun_impl_, arguments); }
function deleteOperatorRun() { return aud_("deleteOperatorRun", deleteOperatorRun_impl_, arguments); }
function saveProcessEntry() { return aud_("saveProcessEntry", saveProcessEntry_impl_, arguments); }
function updateProcessEntry() { return aud_("updateProcessEntry", updateProcessEntry_impl_, arguments); }
function deleteProcessEntry() { return aud_("deleteProcessEntry", deleteProcessEntry_impl_, arguments); }
function saveSalesEnquiry() { return aud_("saveSalesEnquiry", saveSalesEnquiry_impl_, arguments); }
function updateSalesStatus() { return aud_("updateSalesStatus", updateSalesStatus_impl_, arguments); }
function addSalesFollowup() { return aud_("addSalesFollowup", addSalesFollowup_impl_, arguments); }
function assignSalesEnquiry() { return aud_("assignSalesEnquiry", assignSalesEnquiry_impl_, arguments); }
function linkSalesWt() { return aud_("linkSalesWt", linkSalesWt_impl_, arguments); }
function deleteSalesEnquiries() { return aud_("deleteSalesEnquiries", deleteSalesEnquiries_impl_, arguments); }
function saveSalesEmployee() { return aud_("saveSalesEmployee", saveSalesEmployee_impl_, arguments); }
function saveSalesDropdown() { return aud_("saveSalesDropdown", saveSalesDropdown_impl_, arguments); }
function saveAccessUser() { return aud_("saveAccessUser", saveAccessUser_impl_, arguments); }
function deleteAccessUser() { return aud_("deleteAccessUser", deleteAccessUser_impl_, arguments); }
function saveAccessDefault() { return aud_("saveAccessDefault", saveAccessDefault_impl_, arguments); }
function deleteNotifications() { return aud_("deleteNotifications", deleteNotifications_impl_, arguments); }
function deleteAuditLog() { return aud_("deleteAuditLog", deleteAuditLog_impl_, arguments); }
function loginUser() { return aud_("loginUser", loginUser_impl_, arguments); }
function changeMyPin() { return aud_("changeMyPin", changeMyPin_impl_, arguments); }


// ============================================================
// ONE-CLICK SETUP:  menu "ERP Dashboard > Setup ERP Sheets"  (or run setupErpSheets from the editor)
// Creates ONLY the sheets the web app really needs, each with its headings in the right order (see SHEET_LAYOUT).
// A sheet that already exists is left exactly as it is; nothing is cleared.
// RAW_Data and Production are YOUR sheets: they are only read, they are never created or changed here.
//   ACCESS_CONTROL, DROPDOWN_LISTS, WT_FORM, MACHINE_PLAN, MACHINE_LOG, OPERATOR_LOG, PROCESS_LOG, DELIVERY_LOG,
//   SALES_CUSTOMERS, SALES_RECORDS, SALES_STATUS_HISTORY, SALES_FOLLOWUPS, SALES_EMPLOYEES, SALES_DROPDOWN_MASTER,
//   ERP_NOTIFICATIONS, AUDIT_LOG
// ============================================================
function setupErpSheets() {
  maintOk_(arguments);
  const ss = SpreadsheetApp.getActiveSpreadsheet(), made = [], had = [], failed = [];
  const steps = [
    [ACL_SHEET, aclSheet_], [DDL_SHEET, ddlSheet_], [WTF_SHEET, wtfSheet_], [MP_SHEETS.PLAN[0], () => mpSheet_("PLAN")],
    [MLOG_SHEET, mlogSheet_], [OPLOG_SHEET, oplogSheet_], [PLOG_SHEET, plogSheet_], [DLOG_SHEET, dlogSheet_],
    [SLS.CUST, () => slsSheet_("CUST")], [SLS.REC, () => slsSheet_("REC")], [SLS.HIS, () => slsSheet_("HIS")],
    [SLS.FU, () => slsSheet_("FU")], [SLS.EMP, () => slsSheet_("EMP")], [SLS.DD, () => slsSheet_("DD")],
    [NTF_SHEET, ntfSheet_], [AUD_SHEET, auditSheet_], [PRI_SHEET, priSheet_], [PREP_SHEET, prepSheet_], [DIE_SHEET, dieSheet_], [WTIMG_SHEET, wtimgSheet_]
  ];
  steps.forEach(s => {
    const existed = !!ss.getSheetByName(s[0]);
    try { s[1](); SpreadsheetApp.flush(); (existed ? had : made).push(s[0]); }
    catch (e) { failed.push(s[0] + " (" + e.message + ")"); }
  });
  const text = (made.length ? "Created (" + made.length + "): " + made.join(", ") + "\n\n" : "") +
    (had.length ? "Already there (" + had.length + "): " + had.join(", ") + "\n\n" : "") +
    (failed.length ? "FAILED: " + failed.join("; ") : "");
  Logger.log(text);
  return { created: made, existing: had, failed: failed, text: text.trim() };
}


// ============================================================
// PRODUCTION PROCESS TRACKING - delivery date, routing data and URGENT flag
// getPtExtra(): per WT + Lot  ->  [wt, lot, delivery date (yyyy-MM-dd), lamination, varnish, leaf/foil, paper cut]  (read only from RAW_Data)
//               + the list of urgent jobs (sheet JOB_PRIORITY, created the first time it is needed)
// ============================================================
const PRI_SHEET = "JOB_PRIORITY", PRI_HDR = ["WT", "Lot", "Urgent", "Updated At", "Updated By"];
function priSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(PRI_SHEET);
  if (!sh) {
    sh = ss.insertSheet(PRI_SHEET);
    sh.getRange(1, 1, 1, PRI_HDR.length).setValues([PRI_HDR]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
    sh.getRange("A:B").setNumberFormat("@");
    sh.getRange("D:D").setNumberFormat("dd/MM/yyyy HH:mm");
  }
  return sh;
}
function priKey_(wt, lot) { return String(wt == null ? "" : wt).trim().toUpperCase() + "|" + String(lot == null ? "" : lot).trim(); }

function getPtExtra() {
  aclAny_(["ppt", "opr"], false, arguments);
  const tz = Session.getScriptTimeZone();
  const txt = v => v instanceof Date ? "" : String(v == null ? "" : v).trim();
  const dt = v => {
    if (v instanceof Date) return Utilities.formatDate(v, tz, "yyyy-MM-dd");
    const s = String(v == null ? "" : v).trim(), m = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/.exec(s);
    return m ? m[3] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[1]).slice(-2) : (/^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "");
  };
  const rows = [];
  getRawData().forEach(r => {
    if (txt(r[C.STATUS]) === "Cancelled") return;
    rows.push([txt(r[C.WT]), txt(r[C.LOT]), dt(r[C.DEL_DATE]), txt(r[C.LAM]), txt(r[C.VARNISH]), txt(r[C.LEAF]), txt(r[C.PAPER_CUT])]);
  });
  const pri = [], sh = priSheet_(), last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, 3).getValues().forEach(v => { if (String(v[2]).trim().toUpperCase() === "YES") pri.push(priKey_(v[0], v[1])); });
  const prep = [], psh = prepSheet_(), pl = psh.getLastRow();
  if (pl >= 2) psh.getRange(2, 1, pl - 1, 13).getValues().forEach(v => {
    if (String(v[0]).trim()) prep.push([String(v[0]).trim(), String(v[1] == null ? "" : v[1]).trim(), txt(v[4]), dt(v[5]), dt(v[6]), txt(v[7]), txt(v[8]), dt(v[9]), dt(v[10]), txt(v[11]), txt(v[12])]);
  });
  const dies = [], dsh = dieSheet_(), dl = dsh.getLastRow();
  if (dl >= 2) dsh.getRange(2, 1, dl - 1, DIE_HDR.length).getValues().forEach(v => {
    if (String(v[0]).trim()) dies.push([txt(v[0]), txt(v[1]), txt(v[2]), txt(v[3]), txt(v[4]), txt(v[7]), txt(v[8]), txt(v[9]), dt(v[10]), dt(v[11]), dt(v[12]), txt(v[13]), txt(v[14]), txt(v[15])]);
  });                                                       // [no, client, job, size, location, WT, lot, status, ordered, expected, received, maker, designer, remarks]
  return { rows: rows, pri: pri, prep: prep, dies: dies };
}

// p = {wt, lot, on}  -> marks / un-marks a job as URGENT
function setJobPriority_impl_(p) {
  aclAny_(["ppt", "opr"], true, arguments);
  p = p || {};
  const wt = String(p.wt || "").trim(), lot = String(p.lot == null ? "" : p.lot).trim();
  if (!wt) throw new Error("WT Number missing");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = priSheet_(), last = sh.getLastRow(), key = priKey_(wt, lot);
    const who = whoNow_(), val = p.on ? "YES" : "NO";
    let row = -1;
    if (last >= 2) {
      const v = sh.getRange(2, 1, last - 1, 2).getValues();
      for (let i = 0; i < v.length; i++) if (priKey_(v[i][0], v[i][1]) === key) { row = i + 2; break; }
    }
    const rec = [wt, lot, val, new Date(), who];
    if (row > 0) sh.getRange(row, 1, 1, rec.length).setValues([rec]); else sh.getRange(Math.max(last, 1) + 1, 1, 1, rec.length).setValues([rec]);
  } finally { lock.releaseLock(); }
  return { key: priKey_(wt, lot), on: !!p.on };
}
function setJobPriority() { return aud_("setJobPriority", setJobPriority_impl_, arguments); }


// ============================================================
// PLATE / DIE STATUS + DELAY REASON (sheet JOB_PREP, one row per WT + Lot)  and  DIE MASTER (sheet DIE_MASTER)
// Plates and cutting dies come from outside: ORDERED / NOT ORDERED blocks Printing / Die-cutting in the tracking list.
// ============================================================
const PREP_SHEET = "JOB_PREP", DIE_SHEET = "DIE_MASTER";
const PREP_HDR = ["WT", "Lot", "Client", "Job", "Plate Status", "Plate Order Date", "Plate Expected", "Die Status", "Die No", "Die Order Date", "Die Expected", "Delay Reason", "Note", "Updated At", "Updated By"];
const DIE_HDR = ["Die No", "Client", "Job", "Size", "Location", "Updated At", "Updated By", "WT", "Lot", "Status", "Order Date", "Expected Date", "Received Date", "Die Maker", "Designer", "Remarks"];
const DIE_ST = ["NOT ORDERED", "ORDERED", "RECEIVED", "IN STOCK"];       // status of the die itself (same words as JOB_PREP "Die Status")
const PREP_PST = ["", "NOT ORDERED", "ORDERED", "RECEIVED", "NOT NEEDED"], PREP_DST = ["", "NOT ORDERED", "ORDERED", "RECEIVED", "IN STOCK", "NOT NEEDED"];
const PREP_WHY = ["", "Client approval", "Paper", "Plate", "Die", "Machine free", "Ink / material", "Client changes", "Other"];
function simpleSheet_(name, hdr, textCols) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, hdr.length).setValues([hdr]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
    textCols.forEach(c => sh.getRange(c + ":" + c).setNumberFormat("@"));
  }
  return sh;
}
const PREP_TEXT = ["A", "B", "F", "G", "J", "K"];     // WT, Lot and the dates stay text
function prepSheet_() {
  const sh = simpleSheet_(PREP_SHEET, PREP_HDR, PREP_TEXT);
  const head = sheetHead_(sh);
  if (head.join("|") !== PREP_HDR.join("|") && head.indexOf("Plate Status") >= 0) {   // made by an earlier version: re-order by heading name
    const last = sh.getLastRow(), idx = PREP_HDR.map(x => head.indexOf(x));
    const rows = last >= 2 ? sh.getRange(2, 1, last - 1, head.length).getValues().map(r => idx.map(i => i < 0 ? "" : r[i])) : [];
    sh.getRange(1, 1, sh.getMaxRows(), Math.max(sh.getMaxColumns(), PREP_HDR.length)).setNumberFormat("General");
    PREP_TEXT.forEach(c => sh.getRange(c + ":" + c).setNumberFormat("@"));
    sh.getRange(1, 1, 1, PREP_HDR.length).setValues([PREP_HDR]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    if (rows.length) sh.getRange(2, 1, rows.length, PREP_HDR.length).setValues(rows);
  }
  return sh;
}
function dieSheet_() {
  const sh = simpleSheet_(DIE_SHEET, DIE_HDR, ["A", "H", "I", "K", "L", "M"]);
  if (sh.getMaxColumns() < DIE_HDR.length) sh.insertColumnsAfter(sh.getMaxColumns(), DIE_HDR.length - sh.getMaxColumns());
  if (String(sh.getRange(1, 8).getValue()).trim() !== "WT") {
    sh.getRange(1, 8, 1, DIE_HDR.length - 7).setValues([DIE_HDR.slice(7)]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    ["H", "I", "K", "L", "M"].forEach(c => sh.getRange(c + ":" + c).setNumberFormat("@"));
  }
  return sh;
}
// a job's Die No / status / dates in JOB_PREP follow the die (called after the die master is saved).
// With a WT the job's row is created / updated; every other job that already uses this Die No follows too.
function dieSyncPrep_(no, wt, lot, client, job, st, od, ex, who, now) {
  const sh = prepSheet_(), last = sh.getLastRow(), NO = String(no).trim().toUpperCase(), key = wt ? priKey_(wt, lot) : "";
  const vals = last >= 2 ? sh.getRange(2, 1, last - 1, PREP_HDR.length).getValues() : [];
  let found = false;
  vals.forEach((v, i) => {
    const isKey = key && priKey_(v[0], v[1]) === key, isDie = String(v[8]).trim().toUpperCase() === NO;
    if (!isKey && !isDie) return;
    if (isKey) found = true;
    sh.getRange(i + 2, 8, 1, 4).setValues([[st, no, od, ex]]);          // Die Status, Die No, Die Order Date, Die Expected
    sh.getRange(i + 2, 14, 1, 2).setValues([[now, who]]);               // Updated At / By
  });
  if (key && !found) sh.getRange(Math.max(last, 1) + 1, 1, 1, PREP_HDR.length).setValues(slsSafe_([[wt, lot, client, job, "", "", "", st, no, od, ex, "", "", now, who]]));
}
// the die master follows a change made in a job's Plate / Die panel (status, dates, last WT); a Received Date is filled the first time it is RECEIVED
function dieTouch_(dn, wt, lot, ds, dor, de, now, who) {
  const sh = dieSheet_(), last = sh.getLastRow();
  if (last < 2) return;
  const key = String(dn).trim().toUpperCase(), v = sh.getRange(2, 1, last - 1, DIE_HDR.length).getValues();
  for (let i = 0; i < v.length; i++) {
    if (String(v[i][0]).trim().toUpperCase() !== key) continue;
    const row = i + 2;
    sh.getRange(row, 6, 1, 2).setValues([[now, who]]);
    sh.getRange(row, 8, 1, 5).setValues([[wt, lot, ds, dor, de]]);       // WT, Lot, Status, Order Date, Expected Date
    if (ds === "RECEIVED" && !String(v[i][12] || "").trim()) sh.getRange(row, 13).setValue(Utilities.formatDate(now, Session.getScriptTimeZone(), "yyyy-MM-dd"));
    return;
  }
}
function upsertRow_(sh, keyN, rec, keep) {           // keyN = number of leading key columns; keep = do not overwrite when the row exists
  const last = sh.getLastRow(), key = rec.slice(0, keyN).map(x => String(x == null ? "" : x).trim().toUpperCase()).join("|");
  let row = -1;
  if (last >= 2) {
    const v = sh.getRange(2, 1, last - 1, keyN).getValues();
    for (let i = 0; i < v.length; i++) if (v[i].map(x => String(x == null ? "" : x).trim().toUpperCase()).join("|") === key) { row = i + 2; break; }
  }
  if (row > 0) { if (!keep) sh.getRange(row, 1, 1, rec.length).setValues(slsSafe_([rec])); }
  else sh.getRange(Math.max(last, 1) + 1, 1, 1, rec.length).setValues(slsSafe_([rec]));
}
function saveJobPrep_impl_(p) {
  aclAny_(["ppt", "opr"], true, arguments);
  p = p || {};
  const wt = String(p.wt || "").trim(), lot = String(p.lot == null ? "" : p.lot).trim();
  if (!wt) throw new Error("WT Number missing");
  const s = (v, max) => String(v == null ? "" : v).trim().substring(0, max || 80);
  const why = s(p.why), who = whoNow_(), now = new Date();
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = prepSheet_(), last = sh.getLastRow(), up = v => String(v == null ? "" : v).trim().toUpperCase();
    const v = last >= 2 ? sh.getRange(2, 1, last - 1, 2).getValues() : [];
    const i = v.findIndex(r => up(r[0]) === up(wt) && up(r[1]) === up(lot));
    if (i >= 0) {                                       // only Delay Reason + Updated At / By change
      sh.getRange(i + 2, 12).setValues(slsSafe_([[why]]));
      sh.getRange(i + 2, 14, 1, 2).setValues(slsSafe_([[now, who]]));
    } else {
      sh.getRange(Math.max(last, 1) + 1, 1, 1, PREP_HDR.length).setValues(slsSafe_([[wt, lot, s(p.client, 120), s(p.job, 120), "", "", "", "", "", "", "", why, "", now, who]]));
    }
  } finally { lock.releaseLock(); }
  return { ok: true };
}
// p = {no, wt, lot, client, job, size, loc, status, od, exp, rcv, maker, designer, remarks}
// Saves the die in DIE_MASTER (one row per Die No). With a WT, that job's Die No / status / dates in JOB_PREP are set too,
// so a die that is NOT ORDERED / ORDERED keeps blocking Die-cutting in Production Process Tracking.
function saveDie_impl_(p) {
  aclAny_(["ppt", "opr"], true, arguments);
  p = p || {};
  const s = (v, max) => String(v == null ? "" : v).trim().substring(0, max || 120), no = s(p.no, 40);
  if (!no) throw new Error("Enter the Die No");
  const st = s(p.status, 20);
  if (st && DIE_ST.indexOf(st) < 0) throw new Error("Invalid die status");
  const d = v => { const t = s(v, 10); if (t && !/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new Error("Date must be yyyy-MM-dd"); return t; };
  const od = d(p.od), ex = d(p.exp), rc = d(p.rcv);
  const wt = s(p.wt, 40);
  let lot = s(p.lot, 40), client = s(p.client), job = s(p.job);
  if (wt) {                                                  // the WT must exist in RAW_Data
    let live = rawIndex_(), wi = live[wt.toUpperCase()];
    if (!wi) { live = rawIndex_(true); wi = live[wt.toUpperCase()]; }
    if (!wi) throw new Error('WT "' + wt + '" was not found in RAW_Data');
    if (!lot) {
      if (wi.lots.length > 1) throw new Error("WT " + wt + " has several lots (" + wi.lots.join(", ") + "). Select the Lot Number.");
      if (wi.lots.length === 1) lot = wi.lots[0];
    }
    const raw = live[wt.toUpperCase() + "|" + lot];
    if (!raw) throw new Error('Lot "' + lot + '" does not exist under WT ' + wt);
    if (!client) client = String(raw.client == null ? "" : raw.client).trim().substring(0, 120);
    if (!job) job = String(raw.job == null ? "" : raw.job).trim().substring(0, 120);
  }
  const who = whoNow_(), now = new Date();
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    upsertRow_(dieSheet_(), 1, [no, client, job, s(p.size, 60), s(p.loc, 80), now, who, wt, lot, st, od, ex, rc, s(p.maker, 80), s(p.designer, 80), s(p.remarks, 300)], false);
    dieSyncPrep_(no, wt, lot, client, job, st, od, ex, who, now);
  } finally { lock.releaseLock(); }
  return { ok: true };
}
function saveJobPrep() { return aud_("saveJobPrep", saveJobPrep_impl_, arguments); }

// ============================================================
// POST-PRESS ROUTE: where the printed sheets go next (sheet JOB_ROUTE) and what was sent to a vendor (sheet ROUTE_SENDS).
// What comes BACK (quantity, waste, operator, dates) is the normal Production Process Tracking entry (PROCESS_LOG), so every
// existing report, total and status keeps working. A job without a route works exactly as before.
// ============================================================
const ROUTE_SHEET = "JOB_ROUTE", ROUTE_HDR = ["WT NO", "Lot No.", "Route", "Outside", "Final", "Set At", "Set By", "Updated At", "Updated By"];
const SEND_SHEET = "ROUTE_SENDS", SEND_HDR = ["Send ID", "WT NO", "Lot No.", "Process", "Sent Qty", "Unit", "Vendor", "Challan No.", "Sent Date", "Entered At", "Entered By", "Remarks", "Removed At", "Removed By"];
const ROUTE_PROCS = ["PAPER CUTTING", "UV", "SPOT UV", "AQUEOUS COATING", "VARNISH", "LAMINATION", "FOILING", "EMBOSSING", "DEBOSSING", "DIE-CUTING", "CREASING", "PERFORATION", "NUMBERING", "WINDOW PATCHING",
  "FOLDING", "PASTING", "GUMMING", "BINDING", "STITCHING", "SEWING", "PACKING", "SHRINK WRAPPING"];   // standard offset post-press steps
// ANY other step (a name typed by the planner, e.g. "TEXTURE COATING") is allowed too: letters / digits / space . & / + - , up to 30 characters
const RT_RESERVED = ["PENDING", "DESIGN", "PROOF SENT", "CLIENT APPROVED", "PLATE READY", "IN PRINT", "PRINTED", "DELIVERED", "PART DELIVERY", "PART BILL", "FULL BILL"];
const rtProcOk_ = x => ROUTE_PROCS.indexOf(x) >= 0 || (/^[A-Z0-9][A-Z0-9 &.\/+\-]{1,29}$/.test(x) && RT_RESERVED.indexOf(x) < 0 && (typeof PLOG_BLOCKED === "undefined" || PLOG_BLOCKED.indexOf(x) < 0));
// the steps saved in JOB_ROUTE for this WT (+Lot): a custom step is a valid process entry only while it is in the route of that job
function routeHasProc_(wt, lot, proc) {
  const sh = routeSheet_(), last = sh.getLastRow();
  if (last < 2) return false;
  return sh.getRange(2, 1, last - 1, 3).getValues().some(r => rtUp_(r[0]) === rtUp_(wt) && (!String(lot || "").trim() || rtUp_(r[1]) === rtUp_(lot) || !String(r[1]).trim()) && String(r[2]).split(">").map(rtUp_).indexOf(proc) >= 0);
}
// READY TO DISPATCH: a job whose route is complete is confirmed here (quantity, cartons, where it is kept)
const READY_SHEET = "ROUTE_READY", READY_HDR = ["WT NO", "Lot No.", "Ready Qty", "Unit", "Cartons / Bundles", "Location", "Remarks", "Ready At", "Ready By", "Cleared At", "Cleared By"];
const readySheet_ = () => simpleSheet_(READY_SHEET, READY_HDR, ["A", "B"]);   // names that Process Tracking already knows
const routeSheet_ = () => simpleSheet_(ROUTE_SHEET, ROUTE_HDR, ["A", "B"]);
const sendSheet_ = () => simpleSheet_(SEND_SHEET, SEND_HDR, ["A", "B", "C", "H", "I"]);
const rtStamp_ = () => Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm");
const rtUp_ = v => String(v == null ? "" : v).trim().toUpperCase();

// routes: [wt, lot, "LAMINATION>FOILING", "FOILING", "NONE" or ""]   sends: [id, wt, lot, process, qty, unit, vendor, challan, date, by, remarks]
function getJobRoutes() {
  aclAny_(["ppt", "opr", "mcn", "kun", "qpr"], false, arguments);
  const t = v => String(v == null ? "" : v).trim(), rs = routeSheet_(), ss = sendSheet_(), rl = rs.getLastRow(), sl = ss.getLastRow();
  const routes = rl >= 2 ? rs.getRange(2, 1, rl - 1, 5).getValues().map(r => [t(r[0]), t(r[1]), t(r[2]), t(r[3]), t(r[4])]).filter(r => r[0]) : [];
  const sends = sl >= 2 ? ss.getRange(2, 1, sl - 1, SEND_HDR.length).getValues().filter(r => t(r[0]) && !t(r[12]))
    .map(r => [t(r[0]), t(r[1]), t(r[2]), t(r[3]), Number(r[4]) || 0, t(r[5]), t(r[6]), t(r[7]), t(r[8]), t(r[10]), t(r[11])]) : [];
  const ys = readySheet_(), yl = ys.getLastRow();
  const ready = yl >= 2 ? ys.getRange(2, 1, yl - 1, READY_HDR.length).getValues().filter(r => t(r[0]) && !t(r[9]))
    .map(r => [t(r[0]), t(r[1]), Number(r[2]) || 0, t(r[3]), t(r[4]), t(r[5]), t(r[6]), t(r[7]), t(r[8])]) : [];
  return { routes: routes, sends: sends, ready: ready };
}
// p = {wt, lot, route: ["LAMINATION", ...] in the order they are done, outside: [the steps done at a vendor], none: true = "no more process"}
function saveJobRoute_impl_(p) {
  aclAny_(["ppt", "mcn", "kun", "opr"], true, arguments);
  p = p || {};
  const wt = String(p.wt || "").trim(), lot = String(p.lot == null ? "" : p.lot).trim();
  if (!wt) throw new Error("WT Number missing");
  const seen = {}, steps = (Array.isArray(p.route) ? p.route : []).map(rtUp_).filter(x => rtProcOk_(x) && !seen[x] && (seen[x] = 1));
  const out = (Array.isArray(p.outside) ? p.outside : []).map(rtUp_).filter(x => steps.indexOf(x) >= 0);
  const none = p.none === true || p.none === 1 || p.none === "1";
  if (!none && !steps.length) throw new Error("Select at least one process, or choose 'No more process'");
  const who = whoNow_(), now = rtStamp_(), lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = routeSheet_(), last = sh.getLastRow(), v = last >= 2 ? sh.getRange(2, 1, last - 1, 2).getValues() : [];
    const i = v.findIndex(r => rtUp_(r[0]) === rtUp_(wt) && rtUp_(r[1]) === rtUp_(lot));
    const row = [none ? "" : steps.join(">"), none ? "" : out.join(","), none ? "NONE" : ""];
    if (i >= 0) { sh.getRange(i + 2, 3, 1, 3).setValues(slsSafe_([row])); sh.getRange(i + 2, 8, 1, 2).setValues(slsSafe_([[now, who]])); }
    else sh.getRange(Math.max(last, 1) + 1, 1, 1, ROUTE_HDR.length).setValues(slsSafe_([[wt, lot].concat(row, [now, who, now, who])]));
  } finally { lock.releaseLock(); }
  return { ok: true };
}
// p = {wt, lot, process, qty, unit: "sheets" | "pcs", vendor, challan, date: "yyyy-MM-dd", remarks}
function saveRouteSend_impl_(p) {
  aclAny_(["ppt", "mcn", "kun", "opr"], true, arguments);
  p = p || {};
  const s = (v, max) => String(v == null ? "" : v).trim().substring(0, max || 60);
  const wt = s(p.wt, 40), lot = s(p.lot, 40), proc = rtUp_(s(p.process, 30));
  if (!wt) throw new Error("WT Number missing");
  if (!rtProcOk_(proc)) throw new Error("Invalid process");
  const qty = Number(p.qty);
  if (!(qty > 0) || qty > 100000000) throw new Error("Enter the quantity sent");
  const unit = String(p.unit) === "pcs" ? "pcs" : "sheets", vendor = s(p.vendor, 60);
  if (!vendor) throw new Error("Enter the vendor / place it was sent to");
  const date = s(p.date, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Date must be yyyy-MM-dd");
  const id = "S" + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36), lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = sendSheet_();
    sh.getRange(Math.max(sh.getLastRow(), 1) + 1, 1, 1, SEND_HDR.length).setValues(slsSafe_([[id, wt, lot, proc, qty, unit, vendor, s(p.challan, 40), date, rtStamp_(), whoNow_(), s(p.remarks, 200), "", ""]]));
  } finally { lock.releaseLock(); }
  return { ok: true, id: id };
}
function removeRouteSend_impl_(p) {
  aclAny_(["ppt", "mcn", "kun", "opr"], true, arguments);
  const id = String((p && p.id) || "").trim();
  if (!id) throw new Error("Send id missing");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = sendSheet_(), last = sh.getLastRow(), v = last >= 2 ? sh.getRange(2, 1, last - 1, 1).getValues() : [];
    const i = v.findIndex(r => String(r[0]).trim() === id);
    if (i < 0) throw new Error("This send was not found");
    sh.getRange(i + 2, 13, 1, 2).setValues(slsSafe_([[rtStamp_(), whoNow_()]]));          // kept in the sheet, marked as removed
  } finally { lock.releaseLock(); }
  return { ok: true };
}
// p = {wt, lot, qty, unit, cartons, location, remarks}  -> confirms (or updates) "ready to dispatch" for this WT + Lot
function saveRouteReady_impl_(p) {
  aclAny_(["ppt", "mcn", "kun", "opr"], true, arguments);
  p = p || {};
  const s = (v, max) => String(v == null ? "" : v).trim().substring(0, max || 60);
  const wt = s(p.wt, 40), lot = s(p.lot, 40);
  if (!wt) throw new Error("WT Number missing");
  const qn = p.qty === "" || p.qty == null ? "" : Number(p.qty);
  if (qn !== "" && (isNaN(qn) || qn < 0 || qn > 100000000)) throw new Error("Quantity must be a number");
  const unit = String(p.unit) === "pcs" ? "pcs" : "sheets", now = rtStamp_(), who = whoNow_(), lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = readySheet_(), last = sh.getLastRow(), v = last >= 2 ? sh.getRange(2, 1, last - 1, READY_HDR.length).getValues() : [];
    const i = v.findIndex(r => rtUp_(r[0]) === rtUp_(wt) && rtUp_(r[1]) === rtUp_(lot) && !String(r[9]).trim());
    const row = [qn, unit, s(p.cartons, 30), s(p.location, 60), s(p.remarks, 200)];
    if (i >= 0) sh.getRange(i + 2, 3, 1, 5).setValues(slsSafe_([row])); else
      sh.getRange(Math.max(last, 1) + 1, 1, 1, READY_HDR.length).setValues(slsSafe_([[wt, lot].concat(row, [now, who, "", ""])]));
  } finally { lock.releaseLock(); }
  return { ok: true };
}
function clearRouteReady_impl_(p) {
  aclAny_(["ppt", "mcn", "kun", "opr"], true, arguments);
  const wt = String((p && p.wt) || "").trim(), lot = String((p && p.lot) == null ? "" : p.lot).trim();
  if (!wt) throw new Error("WT Number missing");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = readySheet_(), last = sh.getLastRow(), v = last >= 2 ? sh.getRange(2, 1, last - 1, READY_HDR.length).getValues() : [];
    const i = v.findIndex(r => rtUp_(r[0]) === rtUp_(wt) && rtUp_(r[1]) === rtUp_(lot) && !String(r[9]).trim());
    if (i < 0) throw new Error("This job was not marked ready");
    sh.getRange(i + 2, 10, 1, 2).setValues(slsSafe_([[rtStamp_(), whoNow_()]]));     // kept in the sheet, marked as cleared
  } finally { lock.releaseLock(); }
  return { ok: true };
}
// p = {wt, lot}  -> removes the route of this WT + Lot (and its "ready to dispatch" mark). Process entries are never touched.
// Needs the delete right. Refused while sends to a vendor are recorded, so no sent quantity is left without a route.
function deleteJobRoute_impl_(p) {
  aclDel_(["ppt", "mcn", "kun", "opr"], arguments);
  const wt = String((p && p.wt) || "").trim(), lot = String((p && p.lot) == null ? "" : p.lot).trim();
  if (!wt) throw new Error("WT Number missing");
  const same = (a, b) => rtUp_(a) === rtUp_(wt) && rtUp_(b) === rtUp_(lot);
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = sendSheet_(), sl = ss.getLastRow();
    if (sl >= 2 && ss.getRange(2, 1, sl - 1, SEND_HDR.length).getValues().some(r => String(r[0]).trim() && !String(r[12]).trim() && same(r[1], r[2])))
      throw new Error("Sends to a vendor are recorded for this job. Remove them first.");
    const sh = routeSheet_(), last = sh.getLastRow(), v = last >= 2 ? sh.getRange(2, 1, last - 1, 2).getValues() : [];
    const rows = [];
    v.forEach((r, i) => { if (same(r[0], r[1])) rows.push(i + 2); });
    if (!rows.length) throw new Error("This route was not found. Refresh the page.");
    for (let i = rows.length - 1; i >= 0; i--) sh.deleteRow(rows[i]);
    const ys = readySheet_(), yl = ys.getLastRow();
    if (yl >= 2) ys.getRange(2, 1, yl - 1, READY_HDR.length).getValues().forEach((r, i) => {
      if (same(r[0], r[1]) && !String(r[9]).trim()) ys.getRange(i + 2, 10, 1, 2).setValues(slsSafe_([[rtStamp_(), whoNow_()]]));
    });
  } finally { lock.releaseLock(); }
  return { ok: true };
}
function deleteJobRoute() { return aud_("deleteJobRoute", deleteJobRoute_impl_, arguments); }
function saveJobRoute() { return aud_("saveJobRoute", saveJobRoute_impl_, arguments); }
function saveRouteReady() { return aud_("saveRouteReady", saveRouteReady_impl_, arguments); }
function clearRouteReady() { return aud_("clearRouteReady", clearRouteReady_impl_, arguments); }
function saveRouteSend() { return aud_("saveRouteSend", saveRouteSend_impl_, arguments); }
function removeRouteSend() { return aud_("removeRouteSend", removeRouteSend_impl_, arguments); }
function saveDie() { return aud_("saveDie", saveDie_impl_, arguments); }


// ============================================================
// MACHINE CONSOLE v2: shared machine photos, HOLD with reason, re-order / move jobs
// ============================================================
// ---- machine photos: sheet "MACHINE_IMAGES" (one row per machine; the picture text is cut in 4 parts because a cell holds 50,000 characters)
const MIMG_SHEET = "MACHINE_IMAGES", MIMG_CHUNK = 45000, MIMG_MAX = 4 * MIMG_CHUNK, MIMG_KEY = "wt_mimg";
function mimgSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(MIMG_SHEET);
  if (!sh) {
    sh = ss.insertSheet(MIMG_SHEET);
    sh.getRange(1, 1, 1, 8).setValues([["Machine", "Updated At", "Updated By", "Parts", "Part 1", "Part 2", "Part 3", "Part 4"]]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
    sh.getRange("E:H").setNumberFormat("@");
  }
  return sh;
}
function mimgCacheClear_() {
  try {
    const c = CacheService.getScriptCache(), n = parseInt(c.get(MIMG_KEY + "_n"), 10) || 0, keys = [MIMG_KEY + "_n"];
    for (let i = 0; i < n; i++) keys.push(MIMG_KEY + "_" + i);
    c.removeAll(keys);
  } catch (e) { Logger.log("mimg cache clear: " + e); }
}
function mimgRead_() {
  const sh = mimgSheet_(), n = sh.getLastRow(), out = {};
  if (n < 2) return out;
  sh.getRange(2, 1, n - 1, 8).getValues().forEach(v => {
    const m = slsStr_(v[0]).trim(); if (!m) return;
    let s = ""; for (let i = 0; i < Math.min(4, Number(v[3]) || 0); i++) s += slsStr_(v[4 + i]);
    if (s) out[m] = s;
  });
  return out;
}
// have = the version the page already holds
function getMachineImages(have) {
  aclRead_(arguments);
  have = (typeof have === "number" || typeof have === "string") ? String(have) : "";
  try {
    const b = zcacheGetB64_(MIMG_KEY);
    if (b) { const o = zDecode_(b); if (have && o && o.v && String(o.v) === have) return { same: true, v: o.v }; return o; }
  } catch (e) { Logger.log("mimg cache get: " + e); }
  const o = { imgs: mimgRead_(), v: Date.now() };
  try { zcachePutB64_(MIMG_KEY, zEncode_(o), 21600); } catch (e) { Logger.log("mimg cache put: " + e); }
  return o;
}
// p = {machine, data ("data:image/jpeg;base64,..." or "" to remove), by}
function saveMachineImage_impl_(p) {
  aclAny_(["mcn", "kun", "opr"], true, arguments);
  p = p || {};
  mgrOk_(p, arguments);                                  // machine photos = Manager view only
  const m = slsStr_(p.machine).trim().substring(0, 60), data = slsStr_(p.data);
  if (!m) throw new Error("Machine name is missing");
  if (data) {
    if (!/^data:image\/(jpeg|png|webp);base64,/.test(data) || /[^A-Za-z0-9+\/=]/.test(data.substring(data.indexOf(",") + 1))) throw new Error("This is not a valid picture");
    if (data.length > MIMG_MAX) throw new Error("The picture is too big. Please use a smaller one.");
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = mimgSheet_(), n = sh.getLastRow();
    let row = 0;
    if (n >= 2) { const names = sh.getRange(2, 1, n - 1, 1).getValues(); for (let i = 0; i < names.length; i++) if (slsStr_(names[i][0]).trim() === m) { row = i + 2; break; } }
    if (!data) { if (row) sh.deleteRow(row); }
    else {
      const parts = []; for (let i = 0; i < data.length; i += MIMG_CHUNK) parts.push(data.substring(i, i + MIMG_CHUNK));
      const rec = [m, new Date(), mpWho_(p.by), parts.length].concat([0, 1, 2, 3].map(i => parts[i] || ""));
      if (row) sh.getRange(row, 1, 1, 8).setValues([rec]); else sh.getRange(n + 1 > 1 ? n + 1 : 2, 1, 1, 8).setValues([rec]);
    }
    mimgCacheClear_();
    return getMachineImages();
  } finally { lock.releaseLock(); }
}

// ---- HOLD from the Machine Console (resume = the normal "start" of mcnAction on a HOLD job)
// p = {ref, reason, operator, expect}
function mcnHold_impl_(p) {
  aclAny_(["mcn", "kun", "opr"], true, arguments);
  p = p || {};
  const operator = slsStr_(p.operator).substring(0, 80), why = slsStr_(p.reason).trim().substring(0, 200);
  if (!operator) throw new Error("Enter the operator name");
  if (!why) throw new Error("Select the reason for HOLD");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const x = mpFind_(slsStr_(p.ref));
    if (!x) throw new Error("This planned job was not found. Refresh the page.");
    const cur = x.o.status;
    if (p.expect && cur !== p.expect) throw new Error("The status has changed to " + cur + ". Refresh the page.");
    if (cur !== "RUNNING") throw new Error("Only a job that is IN PRINT can be put on hold (this job is " + cur + ")");
    mpSetStatus_(x, "HOLD", operator, "hold: " + why, new Date());
    try { ntf_("opr", "Machine Console", "job on HOLD", ["WT " + x.o.wt, x.o.lot ? "Lot " + x.o.lot : "", x.o.machine, why], null, { k: "job", ref: x.o.ref }, "Status RUNNING → HOLD"); } catch (e) { Logger.log("mcn ntf: " + e); }
    return { job: x.o };
  } finally { lock.releaseLock(); }
}

// ---- re-order / move a WAITING job.  p = {ref, kind: "before" | "up" | "down" | "machine", target, by}
//   before : target = ref of the job it must be put in front of (same date, machine and shift)
//   machine: target = the machine name exactly as it is written in the plan; the job goes to the END of that plan (same date and shift)
function mcnMove_impl_(p) {
  aclAny_(["mcn", "kun", "opr"], true, arguments);
  p = p || {};
  mgrOk_(p, arguments);                                  // re-order / move = Manager view only
  const kind = slsStr_(p.kind), ref = slsStr_(p.ref), target = slsStr_(p.target);
  if (["before", "up", "down", "machine"].indexOf(kind) < 0) throw new Error("Unknown move");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const all = mpAll_().filter(x => !x.removed), x = all.find(y => y.o.ref === ref), now = new Date(), who = mpWho_(p.by);
    if (!x) throw new Error("This planned job was not found. Refresh the page.");
    if (x.o.status !== "PENDING" && x.o.status !== "HOLD") throw new Error("Only a waiting job can be moved (this job is " + x.o.status + ")");
    const plan = (d, m, s) => all.filter(y => y.o.date === d && y.o.machine === m && y.o.shift === s).sort((a, b) => a.o.pri - b.o.pri);
    const renum = list => list.forEach((y, i) => { if (y.o.pri !== i + 1) { y.v[9] = i + 1; mpWrite_(y); } });
    const where = [x.o.date, x.o.machine, x.o.shift].join("|");
    if (kind === "machine") {
      if (!target || target === x.o.machine) throw new Error("Select a different machine");
      if (!all.some(y => y.o.machine === target)) throw new Error("Machine not found in the plan");
      const tgt = plan(x.o.date, target, x.o.shift);
      if (tgt.some(y => mpClash_(x.o, x.o.fp, y.o, y.o.fp))) throw new Error("WT " + x.o.wt + (x.o.lot ? " / Lot " + x.o.lot : "") + " is already in the plan of " + target + " for this date");
      const src = plan(x.o.date, x.o.machine, x.o.shift).filter(y => y !== x), from = x.o.machine;
      x.v[2] = target; x.v[9] = tgt.reduce((m, y) => Math.max(m, y.o.pri), 0) + 1; x.v[13] = now; x.v[14] = who;
      x.v[21] = [x.o.moved, where].filter(Boolean).join(";");
      mpWrite_(x); renum(src);
      try { ntf_("opr", "Machine Console", "job moved to another machine", ["WT " + x.o.wt, from + " → " + target], null, { k: "job", ref: x.o.ref }, ""); } catch (e) {}
    } else {
      const list = plan(x.o.date, x.o.machine, x.o.shift), idx = list.indexOf(x), rest = list.filter(y => y !== x);
      let at;
      if (kind === "before") {
        const y = all.find(z => z.o.ref === target);
        if (!y || y.o.date !== x.o.date || y.o.machine !== x.o.machine || y.o.shift !== x.o.shift) throw new Error("Jobs of a different date or shift cannot be re-ordered here. Use Machine Schedule Plan.");
        at = rest.indexOf(y);
      } else at = kind === "up" ? Math.max(0, idx - 1) : Math.min(rest.length, idx + 1);
      rest.splice(at, 0, x);
      x.v[13] = now; x.v[14] = who;
      rest.forEach((y, i) => { if (y.o.pri !== i + 1 || y === x) { y.v[9] = i + 1; mpWrite_(y); } });
    }
    return getMachinePlans();
  } finally { lock.releaseLock(); }
}
function mcnHold() { return aud_("mcnHold", mcnHold_impl_, arguments); }
function mcnMove() { return aud_("mcnMove", mcnMove_impl_, arguments); }
function saveMachineImage() { return aud_("saveMachineImage", saveMachineImage_impl_, arguments); }

// ---- a job that is NOT in the Machine Plan: the operator types the WT number, the counter and remarks.
// One process entry "PRINTED" is saved (it shows in Production Process Tracking). p = {wt, lot, counter, remarks, machine, operator, token, at}
function mcnQuick_impl_(p) {
  aclAny_(["mcn", "kun", "opr", "qpr"], true, arguments);
  p = p || {};
  const operator = slsStr_(p.operator).substring(0, 80), token = slsStr_(p.token).substring(0, 60), rem = slsStr_(p.remarks).trim().substring(0, 300);
  if (!operator) throw new Error("Enter the operator name");
  const s = slsStr_(p.counter).replace(/,/g, "");
  let counter = "";
  if (s !== "") { counter = Number(s); if (isNaN(counter) || counter < 0) throw new Error("Counter must be a number (0 or more)"); }
  if (!p.start && !p.hold && s === "") throw new Error("Enter the counter (sheets printed on the machine)");   // the counter is REQUIRED to complete a job
  const c = plogCheck_({ wt: p.wt, lot: p.lot, temp: p.temp === true || p.temp === "1", process: p.start ? "IN PRINT" : "PRINTED", sheets: counter, machine: p.machine, operator: operator,
    remarks: "Machine Console · WT entry" + (rem ? " · " + rem : "") }, "");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const tz = Session.getScriptTimeZone(), at = atOr_(p), email = Session.getActiveUser().getEmail() || "";
    if (p.hold) {                                                                   // "Job Hold": nothing is printed; the job is put on HOLD (added to today's plan of this machine if it is not there)
      const why = slsStr_(p.reason).trim().substring(0, 200);
      if (!why) throw new Error("Select the reason for HOLD");
      const all0 = mpAll_().filter(x => !x.removed);
      const same0 = all0.find(x => x.o.wt.toUpperCase() === c.wt.toUpperCase() && x.o.lot === c.lot && x.o.status !== "COMPLETED");
      let job0;
      if (same0) {
        if (same0.o.status === "HOLD") throw new Error("WT " + c.wt + (c.lot ? " / Lot " + c.lot : "") + " is already on HOLD");
        mpSetStatus_(same0, "HOLD", operator, "hold: " + why, at);
        job0 = same0.o;
      } else {
        const ref0 = "MPJ-" + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 8).toUpperCase();
        const date = Utilities.formatDate(at, tz, "yyyy-MM-dd"), hr = Number(Utilities.formatDate(at, tz, "H")), shift = (hr >= 8 && hr < 20) ? "DAY" : "NIGHT";
        const raw = (rawIndex_()[c.wt.toUpperCase() + "|" + c.lot]) || {};
        const pri = all0.filter(x => x.o.date === date && x.o.machine === c.machine && x.o.shift === shift).reduce((m, x) => Math.max(m, x.o.pri), 0) + 1;
        const row = [ref0, date, c.machine, shift, c.wt, c.lot, slsStr_(raw.job), raw.oq == null ? "" : raw.oq, "", pri, "HOLD", at, operator, at, operator, "", "", "", "",
          "Added on Machine Console by WT number" + (rem ? " · " + rem : ""), why, "", "", "", "", ""];
        mpAppend_("PLAN", [row]);
        mpAppend_("STA", [[at, ref0, c.wt, c.lot, "", "HOLD", operator, "hold: " + why + " (job added on Machine Console)"]]);
        job0 = mpOut_(row, tz);
      }
      try { ntf_("opr", "Machine Console", "job on HOLD", ["WT " + c.wt, c.lot ? "Lot " + c.lot : "", c.machine, why], null, { k: "job", ref: job0.ref }, "Entered by " + operator); } catch (e) { Logger.log("mcn ntf: " + e); }
      return { dup: false, hold: true, job: job0 };
    }
    const sh = plogSheet_(), last = sh.getLastRow();
    if (token && last >= 2) {                                                       // the same button sent twice: nothing is saved again
      const n = Math.min(last - 1, 200), recent = sh.getRange(last - n + 1, 1, n, PLOG_HDR.length).getValues();
      for (let i = recent.length - 1; i >= 0; i--) if (String(recent[i][11]) === token) return { dup: true, row: plogOut_(recent[i], tz) };
    }
    if (p.start) {                                                                  // "Start" from the WT box: the job is IN PRINT (it is ended later with the counter)
      const nm = s => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      const allS = mpAll_().filter(x => !x.removed);
      const sameS = allS.find(x => x.o.wt.toUpperCase() === c.wt.toUpperCase() && x.o.lot === c.lot && x.o.status !== "COMPLETED");
      if (sameS) {
        if (nm(sameS.o.machine) !== nm(c.machine)) throw new Error("WT " + c.wt + (c.lot ? " / Lot " + c.lot : "") + " is planned on " + sameS.o.machine + " (" + sameS.o.status + "). Select that machine, or move the job to this machine first.");
        if (sameS.o.status === "RUNNING") throw new Error("WT " + c.wt + (c.lot ? " / Lot " + c.lot : "") + " is already IN PRINT.");
      }
      const idS = "PE-" + Utilities.formatDate(new Date(), tz, "yyMMdd-HHmmss") + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
      const refS = sameS ? sameS.o.ref : "MPJ-" + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 8).toUpperCase();
      const remS = sameS && sameS.o.status === "HOLD" ? "Machine Console · job resumed · was on hold: " + sameS.o.hold : "Machine Console · job started" + (rem ? " · " + rem : "");
      const recS = [idS, c.wt, c.lot, c.proc, c.sheets, c.pieces, c.machine, c.operator, remS, at, email || c.operator, token, "", "", "", "", refS, c.waste, plogSrc_(p.src) || PLOG_SRC.mcn];
      sh.getRange(Math.max(last, 1) + 1, 1, 1, recS.length).setValues([recS]);
      let jobS;
      if (sameS) {
        mpSetStatus_(sameS, "RUNNING", operator, "Started on Machine Console (entered by WT number)", at);
        jobS = sameS.o;
      } else {
        const date = Utilities.formatDate(at, tz, "yyyy-MM-dd"), hr = Number(Utilities.formatDate(at, tz, "H")), shift = (hr >= 8 && hr < 20) ? "DAY" : "NIGHT";
        const raw = (rawIndex_()[c.wt.toUpperCase() + "|" + c.lot]) || {};
        const pri = allS.filter(x => x.o.date === date && x.o.machine === c.machine && x.o.shift === shift).reduce((m, x) => Math.max(m, x.o.pri), 0) + 1;
        const row = [refS, date, c.machine, shift, c.wt, c.lot, slsStr_(raw.job), raw.oq == null ? "" : raw.oq, "", pri, "RUNNING", at, operator, at, operator, "", "", "", "",
          "Added on Machine Console by WT number" + (rem ? " · " + rem : ""), "", "", "", at, "", ""];
        mpAppend_("PLAN", [row]);
        mpAppend_("STA", [[at, refS, c.wt, c.lot, "", "RUNNING", operator, "job started on Machine Console"]]);
        jobS = mpOut_(row, tz);
      }
      try { ntf_("opr", "Machine Console", "job started (IN PRINT)", ["WT " + c.wt, c.lot ? "Lot " + c.lot : "", c.machine, operator], null, { k: "job", ref: refS }, ""); } catch (e) { Logger.log("mcn ntf: " + e); }
      return { dup: false, started: true, job: jobS, row: plogOut_(recS, tz) };
    }
    // the job: a planned job of this WT / Lot that is not finished yet becomes COMPLETED; if there is none, a COMPLETED job is added to today's plan of this machine
    // (so the job shows as PRINTED in the Machine Console, the Machine Schedule Plan and Production Process Tracking)
    const all = mpAll_().filter(x => !x.removed);
    const same = all.find(x => x.o.wt.toUpperCase() === c.wt.toUpperCase() && x.o.lot === c.lot && x.o.status !== "COMPLETED");
    const forma = slsStr_(p.forma).substring(0, 20), fpages = fmaPages_(p.pages), fside = slsStr_(p.side).toUpperCase();
    const partial = !!forma && !(p.final === 1 || p.final === "1" || p.final === true);
    if (forma && ["F", "B", "F+B"].indexOf(fside) < 0) throw new Error("Select the side (Front / Back / Front + Back)");
    if (!forma && same) {                                        // SPEED: the whole log is read only when this check can stop the save
      const fs = plogSheet_(), fl = fs.getLastRow();
      if (fl >= 2) fs.getRange(2, 1, fl - 1, PLOG_HDR.length).getValues().forEach(v => {
        if (plogDeleted_(v) || String(v[3]).trim().toUpperCase() !== "PRINTED" || !String(v[19] || "").trim()) return;
        if (String(v[16] || "") === same.o.ref) throw new Error("WT " + c.wt + " is a forma job. Select the forma.");
      });
    }
    const ref = same ? same.o.ref : "MPJ-" + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 8).toUpperCase();
    const id = "PE-" + Utilities.formatDate(new Date(), tz, "yyMMdd-HHmmss") + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
    const rec = [id, c.wt, c.lot, c.proc, c.sheets, c.pieces, c.machine, c.operator, c.remarks, at, email || c.operator, token, "", "", "", "", ref, c.waste, plogSrc_(p.src) || PLOG_SRC.mcn, forma, fpages, forma ? fside : ""];
    // typed by WT number: always a NEW row (an earlier counter of the same WT / forma / artwork is never overwritten)
    sh.getRange(Math.max(last, 1) + 1, 1, 1, rec.length).setValues([rec]);
    const saved = null;
    let job = null;
    if (same) {
      if (partial) same.v[23] = ""; else if (!same.v[23]) same.v[23] = at;                               // Started At
      mpSetStatus_(same, partial ? "PENDING" : "COMPLETED", operator, "Printed on Machine Console (entered by WT number)", at);
      job = same.o;
    } else {                                                 // not in the plan: a new plan job is added for this entry
      const date = Utilities.formatDate(at, tz, "yyyy-MM-dd"), hr = Number(Utilities.formatDate(at, tz, "H")), shift = (hr >= 8 && hr < 20) ? "DAY" : "NIGHT";
      const raw = (rawIndex_()[c.wt.toUpperCase() + "|" + c.lot]) || {};
      const pri = all.filter(x => x.o.date === date && x.o.machine === c.machine && x.o.shift === shift).reduce((m, x) => Math.max(m, x.o.pri), 0) + 1;
      const row = [ref, date, c.machine, shift, c.wt, c.lot, slsStr_(raw.job), raw.oq == null ? "" : raw.oq, "", pri, partial ? "PENDING" : "COMPLETED", at, operator, at, operator, "", "", "", "", "Added on Machine Console by WT number", "", "", "", partial ? "" : at, partial ? "" : at, partial ? "" : "Manual"];
      mpAppend_("PLAN", [row]);
      mpAppend_("STA", [[at, ref, c.wt, c.lot, "", partial ? "PENDING" : "COMPLETED", operator, "job added on Machine Console"]]);
      job = mpOut_(row, tz);
    }
    try { ntf_("opr", "Machine Console", "job printed", ["WT " + c.wt, c.lot ? "Lot " + c.lot : "", c.machine, operator], null, null, counter !== "" ? "Counter " + counter + " sheets" : ""); } catch (e) { Logger.log("mcn ntf: " + e); }
    return { dup: false, row: plogOut_(saved || rec, tz), job: job };
  } finally { lock.releaseLock(); }
}
function mcnQuick() { return aud_("mcnQuick", mcnQuick_impl_, arguments); }

// ---- Quick Print Entry: take back a WRONG entry saved TODAY from Quick Print.
// p = {id (PROCESS_LOG Entry ID), kind: "undo" | "delete", by}
//   undo   : anyone who can edit Quick Print / Machine Console
//   delete : the same "Can delete" right as every other Delete (Admin or ticked people)
// The PRINTED entry is REALLY deleted (the row leaves PROCESS_LOG). The planned job it completed goes back to
// PENDING (or RUNNING if it has other entries); a job that Quick Print itself added to the plan is removed from the plan.
function qprRemove_impl_(p) {
  p = p || {};
  const kind = slsStr_(p.kind) === "delete" ? "delete" : "undo";
  if (kind === "delete") aclDel_(["qpr", "mcn", "opr"], arguments); else aclAny_(["qpr", "mcn", "kun", "opr"], true, arguments);
  const id = slsStr_(p.id).trim();
  if (!id) throw new Error("Entry not found");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const tz = Session.getScriptTimeZone(), now = new Date(), who = mpWho_(p.by);
    const sh = plogSheet_(), row = plogFindRow_(sh, id);
    if (row < 0) throw new Error("Entry not found. Refresh the page and try again.");
    const v = sh.getRange(row, 1, 1, PLOG_HDR.length).getValues()[0];
    if (plogDeleted_(v)) return { id: id, already: true, job: null, gone: "" };
    if (!/^Machine Console · (not in plan|WT entry)/.test(String(v[8] || ""))) throw new Error("Only a job saved from Quick Print can be removed here.");
    if (!(v[9] instanceof Date) || Utilities.formatDate(v[9], tz, "yyyy-MM-dd") !== Utilities.formatDate(now, tz, "yyyy-MM-dd"))
      throw new Error("Only today's Quick Print entries can be removed here. Use Production Process Tracking for older ones.");
    const rr = plogRemoveEntry_(sh, row, v, who, "Quick Print entry " + (kind === "delete" ? "deleted" : "undone"));      // the same remove as Process Tracking
    const job = rr.job, gone = rr.gone;
    try { ntf_("opr", "Machine Console", "quick print entry " + (kind === "delete" ? "deleted" : "undone"), ["WT " + v[1], v[2] ? "Lot " + v[2] : "", String(v[6] || "")], null, null, ""); } catch (e) { Logger.log("qpr ntf: " + e); }
    return { id: id, kind: kind, job: job, gone: gone };
  } finally { lock.releaseLock(); }
}
function qprRemove() { return aud_("qprRemove", qprRemove_impl_, arguments); }

// ---- Quick Print Entry: EDIT the counter and remarks of an entry saved TODAY from Quick Print.
// p = {id (PROCESS_LOG Entry ID), counter, remarks, by}.  WT, Lot and machine stay (a wrong WT: delete the entry and enter it again).
function qprEdit_impl_(p) {
  aclAny_(["qpr", "mcn", "kun", "opr"], true, arguments);
  p = p || {};
  const id = slsStr_(p.id).trim();
  if (!id) throw new Error("Entry not found");
  const s = slsStr_(p.counter).replace(/,/g, "").trim();
  let counter = "";
  if (s !== "") { counter = Number(s); if (isNaN(counter) || counter < 0) throw new Error("Counter must be a number (0 or more)"); }
  const rem = slsStr_(p.remarks).trim().substring(0, 300);
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const tz = Session.getScriptTimeZone(), now = new Date(), who = mpWho_(p.by);
    const sh = plogSheet_(), row = plogFindRow_(sh, id);
    if (row < 0) throw new Error("Entry not found. Refresh the page and try again.");
    const v = sh.getRange(row, 1, 1, PLOG_HDR.length).getValues()[0];
    if (plogDeleted_(v)) throw new Error("This entry was deleted. Refresh the page.");
    if (!/^Machine Console · (not in plan|WT entry)/.test(String(v[8] || ""))) throw new Error("Only a job saved from Quick Print can be edited here.");
    if (!(v[9] instanceof Date) || Utilities.formatDate(v[9], tz, "yyyy-MM-dd") !== Utilities.formatDate(now, tz, "yyyy-MM-dd"))
      throw new Error("Only today's Quick Print entries can be edited here. Use Production Process Tracking for older ones.");
    const newRem = "Machine Console · WT entry" + (rem ? " · " + rem : "");
    const ch = [];
    const cmp = (label, a, b) => { if (String(a == null ? "" : a) !== String(b == null ? "" : b)) ch.push(label + ": " + (String(a == null ? "" : a) || "–") + " → " + (String(b == null ? "" : b) || "–")); };
    cmp("Sheets", v[4], counter); cmp("Remarks", v[8], newRem);
    if (!ch.length) return { nochange: true, row: plogOut_(v, tz) };
    v[4] = counter; v[8] = newRem; v[12] = now;
    v[13] = (String(v[13] || "") ? String(v[13]) + " | " : "") + Utilities.formatDate(now, tz, "dd/MM/yyyy HH:mm") + " " + who + " · from Quick Print Entry — " + ch.join("; ");
    if (String(v[13]).length > 1500) v[13] = String(v[13]).slice(-1500);
    sh.getRange(row, 1, 1, PLOG_HDR.length).setValues([v]);
    try { ntf_("opr", "Machine Console", "quick print entry updated", ["WT " + v[1], v[2] ? "Lot " + v[2] : "", String(v[6] || "")], null, null, ch.join(" · ").substring(0, 400)); } catch (e) { Logger.log("qpr ntf: " + e); }
    return { nochange: false, row: plogOut_(v, tz) };
  } finally { lock.releaseLock(); }
}
function qprEdit() { return aud_("qprEdit", qprEdit_impl_, arguments); }

// ============================================================
// MACHINE CONSOLE - details of a PRINTED job: EDIT (counter / remarks / operator) and DELETE (complete)
// p = {ref (Machine Plan job ref) and / or id (PROCESS_LOG Entry ID)}
// ============================================================
const MCN_REM_RE_ = /^(Machine Console · (?:not in plan|WT entry|printed)(?: · started \d{2}\/\d{2}\/\d{4} \d{2}:\d{2})?)(?: · )?/;
// finds the PRINTED row of PROCESS_LOG: by Entry ID, else the latest PRINTED entry of the plan job. Returns { row, v } or null
function mcnFindPrinted_(sh, p) {
  const id = slsStr_(p.id).trim(), ref = slsStr_(p.ref).trim(), last = sh.getLastRow();
  if (last < 2 || (!id && !ref)) return null;
  const vals = sh.getRange(2, 1, last - 1, PLOG_HDR.length).getValues();
  for (let i = vals.length - 1; i >= 0; i--) {
    const v = vals[i];
    if (plogDeleted_(v)) continue;
    if (id ? String(v[0]).trim() === id : (String(v[16] || "").trim() === ref && String(v[3]).trim().toUpperCase() === "PRINTED")) return { row: i + 2, v: v };
  }
  return null;
}
// p = {ref, id, counter, remarks, operator, by}.  The counter and the operator are REQUIRED. WT, Lot, machine and times stay as they are.
function mcnPrintedEdit_impl_(p) {
  aclAny_(["mcn", "kun", "opr", "qpr"], true, arguments);
  p = p || {};
  const operator = slsStr_(p.operator).trim().substring(0, 80);
  if (!operator) throw new Error("Select the operator");
  const s = slsStr_(p.counter).replace(/,/g, "").trim();
  if (s === "") throw new Error("Enter the counter (sheets printed on the machine)");
  const counter = Number(s);
  if (isNaN(counter) || counter < 0) throw new Error("Counter must be a number (0 or more)");
  const rem = slsStr_(p.remarks).trim().substring(0, 300);
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const tz = Session.getScriptTimeZone(), now = new Date(), who = mpWho_(p.by);
    const sh = plogSheet_(), f = mcnFindPrinted_(sh, p);
    if (!f) throw new Error("Entry not found. Refresh the page and try again.");
    const v = f.v, m = MCN_REM_RE_.exec(String(v[8] || ""));
    const newRem = m ? m[1] + (rem ? " · " + rem : "") : rem;
    const ch = [];
    const cmp = (label, a, b) => { if (String(a == null ? "" : a) !== String(b == null ? "" : b)) ch.push(label + ": " + (String(a == null ? "" : a) || "–") + " → " + (String(b == null ? "" : b) || "–")); };
    cmp("Counter", v[4], counter); cmp("Operator", v[7], operator); cmp("Remarks", v[8], newRem);
    if (!ch.length) return { nochange: true, row: plogOut_(v, tz) };
    v[4] = counter; v[7] = operator; v[8] = newRem; v[12] = now;
    v[13] = (String(v[13] || "") ? String(v[13]) + " | " : "") + Utilities.formatDate(now, tz, "dd/MM/yyyy HH:mm") + " " + who + " · from Machine Console — " + ch.join("; ");
    if (String(v[13]).length > 1500) v[13] = String(v[13]).slice(-1500);
    sh.getRange(f.row, 1, 1, PLOG_HDR.length).setValues([v]);
    try { ntf_("opr", "Machine Console", "printed job edited", ["WT " + v[1], v[2] ? "Lot " + v[2] : "", String(v[6] || ""), operator], null, null, ch.join(" · ").substring(0, 400)); } catch (e) { Logger.log("mcn ntf: " + e); }
    return { nochange: false, row: plogOut_(v, tz) };
  } finally { lock.releaseLock(); }
}
function mcnPrintedEdit() { return aud_("mcnPrintedEdit", mcnPrintedEdit_impl_, arguments); }

// p = {ref, id, by}.  COMPLETE DELETE (cannot be undone; the Activity Log keeps who did it):
//   - every production entry of the job (IN PRINT / PRINTED ...) is REALLY deleted from PROCESS_LOG
//   - the job row is REALLY deleted from the Machine Schedule Plan sheet (and its status / priority history lines)
// A printed entry that has no plan job (older Quick Print entries) is deleted from PROCESS_LOG only.
function mcnPrintedRemove_impl_(p) {
  aclDel_(["mcn", "opr", "qpr"], arguments);
  p = p || {};
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = plogSheet_(), f = mcnFindPrinted_(sh, p);
    let ref = slsStr_(p.ref).trim();
    if (!ref && f) ref = String(f.v[16] || "").trim();
    const all = mpAll_().filter(y => !y.removed), x = ref ? all.find(y => y.o.ref === ref) : null;
    if (!f && !x) throw new Error("Entry not found. It may already be deleted. Refresh the page.");
    const wt = x ? x.o.wt : String(f.v[1]), lot = x ? x.o.lot : String(f.v[2] == null ? "" : f.v[2]), mach = x ? x.o.machine : String(f.v[6] || ""), id = f ? String(f.v[0]) : "";
    let nEnt = 0;
    if (ref) nEnt += plogDelByRefs_([ref]);                                            // REAL delete: all its rows leave PROCESS_LOG
    if (f && !ref) { sh.deleteRow(f.row); nEnt++; }                                    // an entry without a plan job
    if (x) {                                                                           // REAL delete: the job row leaves the plan sheet
      const left = all.filter(y => y.o.ref !== ref && y.o.date === x.o.date && y.o.machine === x.o.machine && y.o.shift === x.o.shift);
      mpDelRows_([x], left);
      left.sort((a, b) => a.o.pri - b.o.pri).forEach((y, i) => { if (y.o.pri !== i + 1) { y.v[9] = i + 1; mpWrite_(y); } });
    }
    try { ntf_("opr", "Machine Console", (x && x.o.status !== "COMPLETED" ? "waiting job DELETED" : "printed job DELETED"), ["WT " + wt, lot ? "Lot " + lot : "", mach], null, null, nEnt + " production entr" + (nEnt === 1 ? "y" : "ies") + (x ? " + plan job" : "") + " deleted by " + mpWho_(p.by)); } catch (e) { Logger.log("mcn ntf: " + e); }
    return { ref: ref, id: id, entries: nEnt, plan: !!x };
  } finally { lock.releaseLock(); }
}
function mcnPrintedRemove() { return aud_("mcnPrintedRemove", mcnPrintedRemove_impl_, arguments); }

// p = {ref, id}.  Deletes ONE printed forma entry; the job and its other entries stay. The last entry of a job cannot be removed here.
function mcnEntryRemove_impl_(p) {
  aclDel_(["mcn", "opr", "qpr"], arguments);
  p = p || {};
  const id = slsStr_(p.id), ref = slsStr_(p.ref);
  if (!id || !ref) throw new Error("Entry not found. Refresh the page.");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = plogSheet_(), last = sh.getLastRow();
    const vals = last < 2 ? [] : sh.getRange(2, 1, last - 1, PLOG_HDR.length).getValues();
    const mine = v => !plogDeleted_(v) && String(v[16] || "").trim() === ref && String(v[3]).trim().toUpperCase() === "PRINTED";
    const i = vals.findIndex(v => mine(v) && String(v[0]).trim() === id);
    if (i < 0) throw new Error("Entry not found. It may already be deleted. Refresh the page.");
    if (vals.filter(mine).length < 2) throw new Error("This is the only printed entry of the job. Use Delete whole job.");
    const v = vals[i];
    sh.deleteRow(i + 2);
    try { ntf_("opr", "Machine Console", "one printed entry DELETED", ["WT " + v[1], v[2] ? "Lot " + v[2] : "", String(v[19] || "") + " " + String(v[21] || ""), "Counter " + v[4]], null, null, ""); } catch (e) { Logger.log("mcn ntf: " + e); }
    return { id: id };
  } finally { lock.releaseLock(); }
}
function mcnEntryRemove() { return aud_("mcnEntryRemove", mcnEntryRemove_impl_, arguments); }

// Maintenance functions (setup / clean-up). Apps Script lets the web page call EVERY function whose name does not end with "_",
// so these must check who is calling: the owner / an editor of this spreadsheet (running it from the editor or the menu), or a signed-in Admin.
function maintOk_(args) {
  try {
    const em = slsStr_(Session.getActiveUser().getEmail()).toLowerCase();
    if (em) {
      const ss = SpreadsheetApp.getActiveSpreadsheet(), ok = ss.getEditors().map(u => String(u.getEmail()).toLowerCase());
      const ow = ss.getOwner(); if (ow) ok.push(String(ow.getEmail()).toLowerCase());
      if (ok.indexOf(em) >= 0) return;
    }
  } catch (e) {}
  aclAdmin_(args);
}

// ============================================================
// ONE-TIME CLEAN-UP (run by hand from the editor: purgeSoftDeletedRows)
// Older deletes only MARKED the row ("Deleted On" / "Removed At" / "Deleted At"). New deletes remove the row for real.
// This function removes the rows that were marked in the past, from PROCESS_LOG, the machine plan sheet and SALES_RECORDS
// (and the history / follow-up lines of those enquiries, and the status / priority log lines of those plan jobs). It cannot be undone: take a copy of the spreadsheet first.
// ============================================================
function purgeSoftDeletedRows() {
  maintOk_(arguments);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  const out = { process: 0, plan: 0, planHistory: 0, sales: 0, history: 0, followups: 0 };
  try {
    const cut = (sh, w, test) => {                                       // deletes from the bottom up; returns the rows it deleted
      const last = sh.getLastRow(), gone = [];
      if (last < 2) return gone;
      const vals = sh.getRange(2, 1, last - 1, w).getValues();
      for (let i = vals.length - 1; i >= 0; i--) if (test(vals[i])) { gone.push(vals[i]); sh.deleteRow(i + 2); }
      return gone;
    };
    out.process = cut(plogSheet_(), PLOG_HDR.length, v => String(v[0]).trim() !== "" && plogDeleted_(v)).length;
    const planGone = cut(mpSheet_("PLAN"), MP_SHEETS.PLAN[1].length, v => String(v[0]).trim() !== "" && slsStr_(v[15]) !== "");
    out.plan = planGone.length;
    out.planHistory = mpDelHistory_(planGone.map(v => v[0]));                                   // their status / priority log lines
    mpCacheClear_();
    const rec = slsSheet_("REC");
    if (rec.getMaxColumns() >= 33) {
      const ids = {};
      cut(rec, SLS_HDR.REC.length, v => String(v[0]).trim() !== "" && slsStr_(v[32]) !== "").forEach(v => { ids[slsStr_(v[0]).trim()] = true; out.sales++; });
      if (out.sales) { out.history = slsDelByEnquiry_(slsSheet_("HIS"), ids); out.followups = slsDelByEnquiry_(slsSheet_("FU"), ids); }
    }
  } finally { lock.releaseLock(); }
  Logger.log("Purged: " + JSON.stringify(out));
  return out;
}


// ============================================================
// WT PHOTOS (thumbnail of a job)  ->  sheet "WT_IMAGES"
// ONE photo per WT + LOT (a blank Lot means Lot "1", the same rule as everywhere in the app). The key is  WT NO (UPPERCASE, trimmed) + "|" + Lot.
// A photo of one Lot is NEVER used for another Lot (no fallback).
// Upload / change / delete = ADMIN ONLY, checked here on the server (aclAdmin_), whatever the page sends.
// Everybody who can open the web app may READ the photos (they are only shown on the job cards).
// The page shrinks the picture to about 240 x 240 JPEG before sending it (one cell holds 50,000 characters).
// ============================================================
const WTIMG_SHEET = "WT_IMAGES", WTIMG_HDR = ["WT NO", "Lot No.", "Photo", "Updated By", "Updated At"];
const WTIMG_MAX = 48000, WTIMG_VER = "wtimg_v", WTIMG_CHUNK = 60;       // WTIMG_MAX: longest photo text we accept; WTIMG_CHUNK: most photos sent in ONE call (the page asks again for the rest)
const wtimgKey_ = (wt, lot) => String(wt == null ? "" : wt).trim().toUpperCase() + "|" + (String(lot == null ? "" : lot).trim() || "1");
function wtimgSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(WTIMG_SHEET);
  if (!sh) {
    sh = ss.insertSheet(WTIMG_SHEET);
    sh.getRange(1, 1, 1, WTIMG_HDR.length).setValues([WTIMG_HDR]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
    sh.getRange("A:C").setNumberFormat("@");                      // WT, Lot and the photo text stay text
    sh.getRange("E:E").setNumberFormat("dd/MM/yyyy HH:mm");
    sh.setColumnWidth(1, 110); sh.setColumnWidth(2, 80); sh.setColumnWidth(3, 260); sh.setColumnWidth(4, 200); sh.setColumnWidth(5, 140);
  }
  return sh;
}
// the "version" of the photos: changes on every save / delete. The page sends the version it holds; if it is still the same nothing is read or sent.
const wtimgVer_ = () => PropertiesService.getScriptProperties().getProperty(WTIMG_VER) || "0";
const wtimgBump_ = () => { const v = String(Date.now()); PropertiesService.getScriptProperties().setProperty(WTIMG_VER, v); return v; };
const wtimgFind_ = (sh, key) => {                                  // sheet row of a WT + Lot (the first one if a row was copied by hand), or -1
  const last = sh.getLastRow();
  if (last < 2) return -1;
  const v = sh.getRange(2, 1, last - 1, 2).getValues();
  for (let i = 0; i < v.length; i++) if (String(v[i][0]).trim() !== "" && wtimgKey_(v[i][0], v[i][1]) === key) return i + 2;
  return -1;
};
// p = {v: version the page holds, have: {key: updatedAtMs of every photo the page already holds}}
// -> {same:true, v}  when nothing changed, else {v, idx: {key: [by, atMs]} of ALL photos, imgs: {key: photo} only the new / changed ones (at most WTIMG_CHUNK), more: true if the page must ask again}
function getWtImages(p) {
  aclRead_(arguments);
  p = (p && typeof p === "object") ? p : { v: p };
  const ver = wtimgVer_();
  if (String(p.v == null ? "" : p.v) === ver && ver !== "0") return { same: true, v: ver };
  const sh = wtimgSheet_(), last = sh.getLastRow(), have = (p.have && typeof p.have === "object") ? p.have : {};
  const idx = {}, imgs = {};
  let n = 0, more = false;
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, WTIMG_HDR.length).getValues().forEach(v => {
      if (String(v[0]).trim() === "" || String(v[2]).trim() === "") return;
      const k = wtimgKey_(v[0], v[1]), at = v[4] instanceof Date ? v[4].getTime() : 0;
      idx[k] = [String(v[3] || ""), at];                           // a later row of the same key wins
      if (Number(have[k]) === at && at) return;                    // the page already has exactly this photo
      if (n >= WTIMG_CHUNK) { more = true; return; }
      imgs[k] = String(v[2]); n++;
    });
  }
  if (!ver || ver === "0") wtimgBump_();
  return { v: wtimgVer_(), idx: idx, imgs: imgs, more: more };
}
// p = {wt, lot, data: "data:image/jpeg;base64,..."}   ADMIN ONLY.  A new upload replaces the old photo of the same WT + Lot (always one row).
function saveWtImage_impl_(p) {
  aclAdmin_(arguments);
  p = p || {};
  const wt = String(p.wt == null ? "" : p.wt).trim().substring(0, 40);
  const lot = String(p.lot == null ? "" : p.lot).trim().substring(0, 40) || "1";
  const data = String(p.data == null ? "" : p.data);
  if (!wt) throw new Error("WT Number missing");
  if (!/^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(data)) throw new Error("This is not a valid picture (JPEG expected)");
  if (data.length > WTIMG_MAX) throw new Error("The picture is too big. Please use a smaller one.");
  const key = wtimgKey_(wt, lot), by = whoNow_(), now = new Date();
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = wtimgSheet_(), row = wtimgFind_(sh, key);
    const rec = [wt.toUpperCase(), lot, data, by, now];
    sh.getRange(row > 0 ? row : Math.max(sh.getLastRow(), 1) + 1, 1, 1, rec.length).setValues([rec]);
    const v = wtimgBump_();
    return { ok: true, v: v, key: key, by: by, at: now.getTime() };
  } finally { lock.releaseLock(); }
}
// p = {wt, lot}   ADMIN ONLY.  The row is really deleted from WT_IMAGES.
function deleteWtImage_impl_(p) {
  aclAdmin_(arguments);
  p = p || {};
  const wt = String(p.wt == null ? "" : p.wt).trim(), lot = String(p.lot == null ? "" : p.lot).trim() || "1";
  if (!wt) throw new Error("WT Number missing");
  const key = wtimgKey_(wt, lot);
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = wtimgSheet_();
    let removed = 0, row;
    while ((row = wtimgFind_(sh, key)) > 0) { sh.deleteRow(row); removed++; if (removed > 20) break; }   // also removes a duplicate row made by hand
    const v = wtimgBump_();
    return { ok: true, v: v, key: key, removed: removed };
  } finally { lock.releaseLock(); }
}
function saveWtImage() { return aud_("saveWtImage", saveWtImage_impl_, arguments); }
function deleteWtImage() { return aud_("deleteWtImage", deleteWtImage_impl_, arguments); }


// ============================================================
// STOCK MANAGEMENT  ->  sheets  STOCK_ITEMS  /  STOCK_INWARD  /  STOCK_OUTWARD   (created here the first time they are needed)
// Item master + opening ("Initial") stock live in STOCK_ITEMS. Every later inward / outward is ONE row in STOCK_INWARD / STOCK_OUTWARD.
// Current stock = Initial stock + all inward - all outward. It is calculated here, never typed into the sheet.
// Who may do what: the ERP's normal access control, section key "stk"  (view = see, edit = enter / correct inward and outward).
// Adding an item and the one-time opening-stock import are ADMIN ONLY.
// A wrong entry is corrected with Edit; every change is written into the entry's own "Edit Log" column and into the Activity Log.
// An outward larger than the stock is allowed (the page warns first); the server reports it too.
// ============================================================
const STK_NAME = { ITEMS: "STOCK_ITEMS", IN: "STOCK_INWARD", OUT: "STOCK_OUTWARD", SUP: "STOCK_SUPPLIERS", CNT: "STOCK_COUNTS" }, STK_VER = "stk_v", STK_SRC = "ALL ITEM STOCKS";
const STK_CATS = { INK: "Ink", CHEM: "Chemicals", CONS: "Consumables", FILM: "Lamination Films" };
const STK_HDR = {
  ITEMS: ["Item ID", "Category", "Code No.", "Item Name", "Film Type", "Film Size", "UOM", "Initial Stock", "Match Key", "Active", "Created By", "Created At", "Min Stock", "Supplier", "Order Up To"],
  SUP: ["Supplier ID", "Supplier Name", "Phone / WhatsApp", "Email", "Active", "Created By", "Created At"],
  CNT: ["Session ID", "Date", "Item ID", "Category", "Item", "UOM", "System Qty", "Counted Qty", "Difference", "Adjustment Entry", "Counted By", "Counted At", "Remarks"],
  IN: ["Entry ID", "Date", "Item ID", "Category", "Item", "UOM", "Quantity", "Supplier", "Challan / Bill No.", "Remarks", "Entered By", "Entered At", "Edit Log"],
  OUT: ["Entry ID", "Date", "Item ID", "Category", "Item", "UOM", "Quantity", "Shift", "Issued To / Machine", "Remarks", "Entered By", "Entered At", "Edit Log"]
};
const stkStr_ = v => String(v == null ? "" : v).trim();
const stkN_ = s => stkStr_(s).toUpperCase().replace(/[^A-Z0-9]/g, "");                                   // spelling / spacing / punctuation differences do not matter
const stkSz_ = s => stkStr_(s).toUpperCase().replace(/INCHES|INCH|"/g, "").replace(/\bIN\b/g, "").replace(/[\s,]+/g, "");   // "14,INCH" = "14 INCH" = "14, INCH"
function stkKey_(cat, code, name, ft, fs) {                                                               // what makes an item "the same item"
  if (cat === "INK") return "INK|" + stkN_(code) + "|" + stkN_(name);                                     // Ink = Code No. + Item Name
  if (cat === "FILM") return "FILM|" + stkN_(ft) + "|" + stkSz_(fs);                                      // Film = Film Type + Film Size
  return cat + "|" + stkN_(name);                                                                         // Chemicals / Consumables = Item Name
}
function stkLabel_(x) { return x.cat === "INK" ? (x.code + " · " + x.name) : x.cat === "FILM" ? (x.ft + " · " + x.fs) : x.name; }
let stkMig_ = false;
function stkSheet_(k) {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), name = STK_NAME[k], hdr = STK_HDR[k];
  let sh = ss.getSheetByName(name);
  if (sh) {
    if (k === "ITEMS" && !stkMig_) {                                                                  // sheet made before the newer columns existed: add them once
      stkMig_ = true;
      const need = hdr.length;
      if (sh.getMaxColumns() < need) sh.insertColumnsAfter(sh.getMaxColumns(), need - sh.getMaxColumns());
      const hv = sh.getRange(1, 13, 1, need - 12).getValues()[0];
      for (let i = 0; i < hv.length; i++) if (stkStr_(hv[i]) !== hdr[12 + i]) sh.getRange(1, 13 + i).setValue(hdr[12 + i]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    }
    return sh;
  }
  sh = ss.insertSheet(name);
  sh.getRange(1, 1, 1, hdr.length).setValues([hdr]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
  sh.setFrozenRows(1);
  if (k === "ITEMS") { sh.getRange("A:G").setNumberFormat("@"); sh.getRange("I:K").setNumberFormat("@"); sh.getRange("L:L").setNumberFormat("dd/MM/yyyy HH:mm"); }
  else if (k === "SUP") { sh.getRange("A:E").setNumberFormat("@"); sh.getRange("G:G").setNumberFormat("dd/MM/yyyy HH:mm"); }
  else if (k === "CNT") { sh.getRange("A:A").setNumberFormat("@"); sh.getRange("B:B").setNumberFormat("dd/MM/yyyy"); sh.getRange("C:F").setNumberFormat("@"); sh.getRange("J:J").setNumberFormat("@"); sh.getRange("L:L").setNumberFormat("dd/MM/yyyy HH:mm"); sh.getRange("M:M").setNumberFormat("@"); }
  else { sh.getRange("A:A").setNumberFormat("@"); sh.getRange("B:B").setNumberFormat("dd/MM/yyyy"); sh.getRange("C:F").setNumberFormat("@"); sh.getRange("H:K").setNumberFormat("@"); sh.getRange("L:L").setNumberFormat("dd/MM/yyyy HH:mm"); sh.getRange("M:M").setNumberFormat("@"); }
  return sh;
}
// "version" of the stock data: changes on every save. The page sends the version it holds; if it is the same nothing is read or sent.
const stkVer_ = () => PropertiesService.getScriptProperties().getProperty(STK_VER) || "0";
const stkBump_ = () => { const v = String(Date.now()); PropertiesService.getScriptProperties().setProperty(STK_VER, v); return v; };
function stkItems_() {
  const sh = stkSheet_("ITEMS"), last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, STK_HDR.ITEMS.length).getValues().map((v, i) => ({ row: i + 2, id: stkStr_(v[0]), cat: stkStr_(v[1]), code: stkStr_(v[2]), name: stkStr_(v[3]), ft: stkStr_(v[4]), fs: stkStr_(v[5]), uom: stkStr_(v[6]), init: Number(v[7]) || 0, key: stkStr_(v[8]), active: stkStr_(v[9]).toUpperCase() !== "NO", min: stkStr_(v[12]) === "" ? 0 : (Number(v[12]) || 0), sup: stkStr_(v[13]), upto: stkStr_(v[14]) === "" ? 0 : (Number(v[14]) || 0) })).filter(x => x.id);
}
function stkEntries_(k) {
  const sh = stkSheet_(k), last = sh.getLastRow(), tz = Session.getScriptTimeZone();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, STK_HDR[k].length).getValues().map((v, i) => ({ type: k, row: i + 2, id: stkStr_(v[0]), date: v[1] instanceof Date ? Utilities.formatDate(v[1], tz, "yyyy-MM-dd") : stkStr_(v[1]), item: stkStr_(v[2]), cat: stkStr_(v[3]), label: stkStr_(v[4]), uom: stkStr_(v[5]), qty: Number(v[6]) || 0, a: stkStr_(v[7]), b: stkStr_(v[8]), rem: stkStr_(v[9]), by: stkStr_(v[10]), at: v[11] instanceof Date ? v[11].getTime() : 0, log: stkStr_(v[12]) })).filter(x => x.id);
}
const stkRound_ = n => Math.round(n * 1e6) / 1e6;                                                         // only removes 0.1+0.2 style noise; quantities themselves are limited to 4 decimals
function stkQty_(v) {
  const s = stkStr_(v).replace(/,/g, ""), n = Number(s);
  if (!s || !isFinite(n)) throw new Error("Quantity is not a number");
  if (n <= 0) throw new Error("Quantity must be more than 0");
  if (n > 1e9) throw new Error("Quantity is too big");
  if (/\.\d{5,}/.test(s)) throw new Error("Quantity can have at most 4 decimals");
  return n;
}
function stkDate_(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(stkStr_(s));
  if (!m) throw new Error("Date is not valid");
  const d = new Date(+m[1], +m[2] - 1, +m[3], 12, 0, 0);
  if (d.getMonth() !== +m[2] - 1) throw new Error("Date is not valid");
  if (d.getTime() > Date.now() + 36 * 3600000) throw new Error("Date is in the future");
  if (+m[1] < 2000) throw new Error("Date is too old");
  return d;
}
function stkNextId_(sh, pre) {          // highest number used + 1, so sorting or deleting rows never repeats an ID
  const last = sh.getLastRow(); let n = 0;
  if (last >= 2) sh.getRange(2, 1, last - 1, 1).getValues().forEach(r => { const m = /(\d+)$/.exec(stkStr_(r[0])); if (m && +m[1] > n) n = +m[1]; });
  return pre + "-" + String(n + 1).padStart(6, "0");
}
function stkStockOf_(id, init) {                                                                         // reads only Item ID + Quantity columns (C:G), not whole rows
  let t = init;
  ["IN", "OUT"].forEach(k => {
    const sh = stkSheet_(k), last = sh.getLastRow();
    if (last < 2) return;
    sh.getRange(2, 3, last - 1, 5).getValues().forEach(v => { if (stkStr_(v[0]) === id) t += (k === "IN" ? 1 : -1) * (Number(v[4]) || 0); });
  });
  return stkRound_(t);
}
// totals per item + how many entries are dated today: reads only Date..Quantity (B:G) and never formats a date per row
function stkTotals_(catOf) {
  const tot = {}, now = new Date(), tk = now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate(), cnt = { IN: 0, OUT: 0 }, byCat = {};
  ["IN", "OUT"].forEach(k => {
    const sh = stkSheet_(k), last = sh.getLastRow();
    if (last < 2) return;
    sh.getRange(2, 2, last - 1, 6).getValues().forEach(v => {
      const id = stkStr_(v[1]); if (!id) return;
      const t = tot[id] || (tot[id] = { i: 0, o: 0 });
      if (k === "IN") t.i += Number(v[5]) || 0; else t.o += Number(v[5]) || 0;
      const d = v[0], dk = d instanceof Date ? d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate() : +stkStr_(d).replace(/-/g, "");
      if (dk === tk) { cnt[k]++; if (catOf) { const c = catOf[id]; if (c) { (byCat[c] || (byCat[c] = { in: 0, out: 0 }))[k === "IN" ? "in" : "out"]++; } } }
    });
  });
  return { tot: tot, ti: cnt.IN, to: cnt.OUT, day: tk, byCat: byCat };
}
// p = {v}  ->  {same:true} when nothing changed, else {v, items: [[id, cat, code, name, filmType, filmSize, uom, initial, inward, outward], ...], today: {in, out}}
function stkGet(p) {
  acl_("stk", false, arguments);
  p = (p && typeof p === "object") ? p : {};
  const base = stkVer_(), ver = base === "0" ? "0" : base + "." + Math.floor(Date.now() / 300000);   // 5-minute slot: hand edits in the sheet show up within 5 min
  if (String(p.v == null ? "" : p.v) === ver && ver !== "0") return { same: true, v: ver };
  const cache = CacheService.getScriptCache(), ck = "stkg_" + ver, now = new Date(), tk = now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
  if (ver !== "0") { try { const c = cache.get(ck); if (c) { const o = JSON.parse(c); if (o.day === tk) return o.res; } } catch (e) {} }          // same version + same day: another user / device already built it
  const items = stkItems_(), catOf = {}, T = (items.forEach(x => { catOf[x.id] = x.cat; }), stkTotals_(catOf)), tot = T.tot, ti = T.ti, to = T.to;
  if (ver === "0") stkBump_();
  const res = { v: stkVer_() === "0" ? "0" : stkVer_() + "." + Math.floor(Date.now() / 300000), items: items.filter(x => x.active).map(x => { const t = tot[x.id] || { i: 0, o: 0 }; return [x.id, x.cat, x.code, x.name, x.ft, x.fs, x.uom, x.init, stkRound_(t.i), stkRound_(t.o), x.min, x.sup, x.upto]; }), sup: stkSupList_().filter(x => x[4]).map(x => [x[0], x[1], x[2], x[3]]), today: { in: ti, out: to, cat: T.byCat } };
  if (res.v !== "0") { try { const js = JSON.stringify({ day: tk, res: res }); if (js.length < 90000) cache.put("stkg_" + res.v, js, 21600); } catch (e) {} }
  return res;
}
// p = {v}  ->  all entries, newest first: [type, entryId, date, itemId, cat, item, uom, qty, supplier|shift, challan|machine, remarks, by, atMs, editLog]
function stkHist(p) {
  acl_("stk", false, arguments);
  p = (p && typeof p === "object") ? p : {};
  const ver = stkVer_();
  if (String(p.v == null ? "" : p.v) === ver && ver !== "0") return { same: true, v: ver };
  const all = stkEntries_("IN").concat(stkEntries_("OUT")).sort((x, y) => x.date < y.date ? 1 : x.date > y.date ? -1 : (y.at - x.at) || (x.id < y.id ? 1 : -1));
  return { v: ver, rows: all.slice(0, 5000).map(e => [e.type, e.id, e.date, e.item, e.cat, e.label, e.uom, e.qty, e.a, e.b, e.rem, e.by, e.at, e.log]), cut: all.length > 5000 };
}
// p = {id}  ->  the ledger of ONE item: opening stock, every entry (oldest first) with the running balance
function stkLedger(p) {
  acl_("stk", false, arguments);
  const id = stkStr_(p && p.id), item = stkItems_().find(x => x.id === id);
  if (!item) throw new Error("Item not found");
  const ev = stkEntries_("IN").concat(stkEntries_("OUT")).filter(e => e.item === id).sort((x, y) => x.date < y.date ? -1 : x.date > y.date ? 1 : (x.at - y.at) || (x.id < y.id ? -1 : 1));
  let bal = item.init, ti = 0, to = 0;
  const rows = ev.map(e => {
    if (e.type === "IN") { bal += e.qty; ti += e.qty; } else { bal -= e.qty; to += e.qty; }
    bal = stkRound_(bal);
    return [e.date, e.type, e.id, e.type === "IN" ? e.qty : 0, e.type === "OUT" ? e.qty : 0, bal, [e.a, e.b].filter(Boolean).join(" · "), e.rem, e.by, e.at, e.log];
  });
  return { item: [item.id, item.cat, item.code, item.name, item.ft, item.fs, item.uom, item.init], opening: item.init, rows: rows, totIn: stkRound_(ti), totOut: stkRound_(to), cur: stkRound_(bal) };
}
// p = {type: "IN"|"OUT", item, qty, date: "yyyy-MM-dd", supplier, challan | shift, machine, remarks}
// A double click / a re-sent offline entry carries the same "__q" id: aud_ saves it only once.
function stkSave_impl_(p) {
  acl_("stk", true, arguments);
  p = p || {};
  const type = p.type === "OUT" ? "OUT" : p.type === "IN" ? "IN" : "";
  if (!type) throw new Error("Entry type missing");
  const qty = stkQty_(p.qty), date = stkDate_(p.date);
  const a = stkStr_(type === "IN" ? p.supplier : p.shift).substring(0, 120), b = stkStr_(type === "IN" ? p.challan : p.machine).substring(0, 120), rem = stkStr_(p.remarks).substring(0, 300);
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const item = stkItems_().find(x => x.id === stkStr_(p.item));
    if (!item || !item.active) throw new Error("This item was not found");
    const sh = stkSheet_(type), by = whoNow_(), now = new Date(), id = stkNextId_(sh, type);
    sh.getRange(Math.max(sh.getLastRow(), 1) + 1, 1, 1, STK_HDR[type].length).setValues([[id, date, item.id, item.cat, stkLabel_(item), item.uom, qty, a, b, rem, by, now, ""]]);
    const v = stkBump_(), stock = stkStockOf_(item.id, item.init);
    return { ok: true, id: id, v: v, stock: stock, below: type === "OUT" && stock < 0 };
  } finally { lock.releaseLock(); }
}
// p = {eid, item, qty, date, supplier, challan | shift, machine, remarks}  -> changes the entry, writes what changed into its Edit Log
function stkEdit_impl_(p) {
  acl_("stk", true, arguments);
  p = p || {};
  const eid = stkStr_(p.eid), type = /^IN-/.test(eid) ? "IN" : /^OUT-/.test(eid) ? "OUT" : "";
  if (!type) throw new Error("Entry not found");
  const qty = stkQty_(p.qty), date = stkDate_(p.date);
  const a = stkStr_(type === "IN" ? p.supplier : p.shift).substring(0, 120), b = stkStr_(type === "IN" ? p.challan : p.machine).substring(0, 120), rem = stkStr_(p.remarks).substring(0, 300);
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = stkSheet_(type), old = stkEntries_(type).find(e => e.id === eid);
    if (!old) throw new Error("Entry not found");
    const item = stkItems_().find(x => x.id === stkStr_(p.item || old.item));
    if (!item || !item.active) throw new Error("This item was not found");
    if (!p.force) {
      const T = stkTotals_().tot, sg = type === "IN" ? 1 : -1, cur = id => { const t = T[id] || { i: 0, o: 0 }, it = stkItems_().find(x => x.id === id); return (it ? it.init : 0) + t.i - t.o; };
      const a1 = cur(old.item) - sg * old.qty + (item.id === old.item ? sg * qty : 0), a2 = item.id === old.item ? a1 : cur(item.id) + sg * qty;
      [[old.item, a1], [item.id, a2]].forEach(x => { if (x[1] < -1e-9 && x[1] < cur(x[0]) - 1e-9) throw new Error("NEG_STOCK:Is badlav se stock " + stkRound_(x[1]) + " (zero se neeche) ho jayega."); });
    }
    const L = [], H = STK_HDR[type], tz = Session.getScriptTimeZone();
    if (item.id !== old.item) L.push("Item " + old.label + " → " + stkLabel_(item));
    if (qty !== old.qty) L.push("Qty " + old.qty + " → " + qty);
    if (Utilities.formatDate(date, tz, "yyyy-MM-dd") !== old.date) L.push("Date " + old.date + " → " + Utilities.formatDate(date, tz, "yyyy-MM-dd"));
    if (a !== old.a) L.push(H[7] + " " + (old.a || "–") + " → " + (a || "–"));
    if (b !== old.b) L.push(H[8] + " " + (old.b || "–") + " → " + (b || "–"));
    if (rem !== old.rem) L.push("Remarks " + (old.rem || "–") + " → " + (rem || "–"));
    if (!L.length) return { ok: true, same: true, v: stkVer_() };
    const stamp = Utilities.formatDate(new Date(), tz, "dd/MM/yyyy HH:mm") + " " + whoNow_() + ": " + L.join("; ");
    const log = (old.log ? old.log + "\n" : "") + stamp;
    sh.getRange(old.row, 2, 1, 9).setValues([[date, item.id, item.cat, stkLabel_(item), item.uom, qty, a, b, rem]]);
    sh.getRange(old.row, 13).setValue(log.substring(Math.max(0, log.length - 4000)));
    const v = stkBump_(), stock = stkStockOf_(item.id, item.init);
    return { ok: true, id: eid, v: v, stock: stock, below: type === "OUT" && stock < 0 };
  } finally { lock.releaseLock(); }
}
// p = {cat, code, name, filmType, filmSize, uom, initial}   ADMIN ONLY. An item that already exists (same match key) is refused.
function stkAddItem_impl_(p) {
  aclAdmin_(arguments);
  p = p || {};
  const cat = stkStr_(p.cat);
  if (!STK_CATS[cat]) throw new Error("Category is not valid");
  const code = stkStr_(p.code).substring(0, 60), name = stkStr_(p.name).substring(0, 200), ft = stkStr_(p.filmType).substring(0, 80), fs = stkStr_(p.filmSize).substring(0, 40), uom = stkStr_(p.uom).toUpperCase().substring(0, 20);
  if (cat === "INK" && !code) throw new Error("Code No. is needed for an Ink item");
  if (cat !== "FILM" && !name) throw new Error("Item Name is needed");
  if (cat === "FILM" && (!ft || !fs)) throw new Error("Film Type and Film Size are needed");
  if (!uom) throw new Error("UOM is needed");
  const init = stkStr_(p.initial) === "" ? 0 : (isFinite(Number(p.initial)) && !/\.\d{5,}/.test(stkStr_(p.initial)) ? Number(p.initial) : NaN);
  if (isNaN(init)) throw new Error("Initial stock is not a valid number");
  const minv = stkStr_(p.min) === "" ? "" : (isFinite(Number(p.min)) && Number(p.min) >= 0 && !/\.\d{5,}/.test(stkStr_(p.min)) ? Number(p.min) : NaN);
  if (minv !== "" && isNaN(minv)) throw new Error("Minimum stock is not a valid number");
  const key = stkKey_(cat, code, name, ft, fs);
  if (key.replace(/\|/g, "").length <= cat.length) throw new Error("Item name is not valid");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const all = stkItems_(), dup = all.find(x => x.key === key);
    if (dup) throw new Error("This item already exists: " + stkLabel_(dup));
    const sh = stkSheet_("ITEMS"), id = "STK" + String(parseInt(stkNextId_(sh, "X").slice(2), 10)).padStart(4, "0");
    sh.getRange(Math.max(sh.getLastRow(), 1) + 1, 1, 1, STK_HDR.ITEMS.length).setValues([[id, cat, code, name, ft, fs, uom, init, key, "YES", whoNow_(), new Date(), minv, "", ""]]);
    return { ok: true, id: id, v: stkBump_() };
  } finally { lock.releaseLock(); }
}
// ---- one-time import of the opening stock (ADMIN ONLY) ----
// Reads ONLY the four item blocks of the sheet "ALL ITEM STOCKS" (the spreadsheet must have it; nothing is built into the code).
// Each item's BALANCE becomes its Initial Stock. Old inward / outward history is NOT imported. An item that already exists is skipped (stock unchanged),
// so running it again changes nothing.
function stkSourceRows_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(STK_SRC);
  if (!sh) throw new Error("This spreadsheet has no sheet named \""+STK_SRC+"\". Add that sheet (blocks INK STOCK, CHEMICALS STOCK, CONSUMABLES ITEM STOCK, LAMINATION FILMS STOCK in row 1, column names in row 2, items from row 3) and try again.");
  const v = sh.getDataRange().getValues(), TT = { INKSTOCK: "INK", CHEMICALSSTOCK: "CHEM", CONSUMABLESITEMSTOCK: "CONS", LAMINATIONFILMSSTOCK: "FILM", SUPPLIERS: "SUP" }, starts = [];
  (v[0] || []).forEach((c, i) => { const k = TT[stkN_(c)]; if (k) starts.push({ cat: k, col: i }); });
  if (starts.filter(s => s.cat !== "SUP").length !== 4) throw new Error("Sheet \"" + STK_SRC + "\": the four blocks (INK STOCK, CHEMICALS STOCK, CONSUMABLES ITEM STOCK, LAMINATION FILMS STOCK) were not found in row 1");
  const rows = [], skipped = [], sups = [], NEED = { INK: ["CODENO", "ITEMNAME", "UOM", "BALANCE"], CHEM: ["ITEMNAME", "UOM", "BALANCE"], CONS: ["ITEMNAME", "UOM", "BALANCE"], FILM: ["FILMTYPE", "FILMSIZE", "UOM", "BALANCE"] };
  starts.forEach((s, bi) => {
    const end = bi + 1 < starts.length ? starts[bi + 1].col : (v[1] || []).length, cols = {};
    for (let c = s.col; c < end; c++) { const h = stkN_((v[1] || [])[c]); if (h && cols[h] == null) cols[h] = c; }
    if (s.cat === "SUP") {                                                                     // suppliers block: name, phone, email
      const pick = re => { const k = Object.keys(cols).find(h => re.test(h)); return k == null ? -1 : cols[k]; };
      const cn = pick(/^(SUPPLIERNAME|SUPPLIER|NAME|PARTYNAME|PARTY)$/), cp = pick(/^(PHONE|WHATSAPP|MOBILE|CONTACT)/), ce = pick(/^(EMAIL|MAIL)/);
      if (cn < 0) throw new Error("Sheet \"" + STK_SRC + "\": column SUPPLIER NAME not found in the SUPPLIERS block");
      for (let r = 2; r < v.length; r++) {
        const nm = stkStr_(v[r][cn]).replace(/\s+/g, " ");
        if (nm) sups.push({ name: nm, phone: cp < 0 ? "" : stkStr_(v[r][cp]), email: ce < 0 ? "" : stkStr_(v[r][ce]), where: "row " + (r + 1) });
      }
      return;
    }
    NEED[s.cat].forEach(h => { if (cols[h] == null) throw new Error("Sheet \"" + STK_SRC + "\": column " + h + " not found in the " + STK_CATS[s.cat] + " block"); });
    for (let r = 2; r < v.length; r++) {
      const g = h => cols[h] == null ? "" : v[r][cols[h]];
      const x = { cat: s.cat, code: stkStr_(g("CODENO")), name: stkStr_(g("ITEMNAME")), ft: stkStr_(g("FILMTYPE")), fs: stkStr_(g("FILMSIZE")), uom: stkStr_(g("UOM")).toUpperCase(), bal: g("BALANCE"), where: "row " + (r + 1) };
      const ident = s.cat === "INK" ? (x.code || x.name) : s.cat === "FILM" ? (x.ft || x.fs) : x.name;
      if (!ident) { let any = false; for (let c = s.col; c < end; c++) if (stkStr_(v[r][c]) !== "") any = true; if (any) skipped.push(STK_CATS[s.cat] + " " + x.where + " (no item, only a serial no.)"); continue; }
      rows.push(x);
    }
  });
  return { src: "sheet \"" + STK_SRC + "\"", rows: rows, skipped: skipped, sups: sups };
}
function stkImportPlan_() {
  const S = stkSourceRows_(), exist = {};
  stkItems_().forEach(x => { exist[x.key] = x; });
  const per = {}, seen = {}, add = [], merged = [], present = [], neg = [], warn = [];
  Object.keys(STK_CATS).forEach(k => { per[k] = { read: 0, add: 0, exist: 0, merged: 0 }; });
  S.rows.forEach(x => {
    per[x.cat].read++;
    const key = stkKey_(x.cat, x.code, x.name, x.ft, x.fs), label = stkLabel_(x);
    let bal = 0;
    if (stkStr_(x.bal) === "") bal = 0;
    else if (isFinite(Number(x.bal))) bal = Number(x.bal);
    else { warn.push(label + " (" + x.where + "): balance \"" + x.bal + "\" is not a number, taken as 0"); }
    if (!x.uom) warn.push(label + " (" + x.where + "): UOM is empty");
    if (exist[key]) { per[x.cat].exist++; present.push(label); return; }
    if (seen[key]) { seen[key].init = stkRound_(seen[key].init + bal); per[x.cat].merged++; merged.push(label + " (" + x.where + "): same item as an earlier row, balance " + bal + " added"); return; }
    const it = { cat: x.cat, code: x.code, name: x.name, ft: x.ft, fs: x.fs, uom: x.uom, init: bal, key: key, label: label };
    seen[key] = it; add.push(it); per[x.cat].add++;
    if (bal < 0) neg.push(label + ": " + bal);
  });
  const supExist = {}, supSeen = {}, supAdd = [], supPresent = [];
  stkSupList_().forEach(x => { supExist[stkN_(x[1])] = true; });
  (S.sups || []).forEach(x => {
    const k = stkN_(x.name);
    if (x.name.length < 2 || x.name.length > 80) { warn.push("Supplier " + x.where + ": name must be 2 to 80 characters, skipped"); return; }
    if (supExist[k]) { supPresent.push(x.name); return; }
    if (supSeen[k]) { warn.push("Supplier " + x.name + " (" + x.where + "): same name as an earlier row, skipped"); return; }
    let ph = x.phone, em = x.email;
    const dg = ph.replace(/[^0-9]/g, "");
    if (ph && (dg.length < 8 || dg.length > 15)) { warn.push("Supplier " + x.name + " (" + x.where + "): phone \"" + ph + "\" is not valid, saved without phone"); ph = ""; }
    if (em && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { warn.push("Supplier " + x.name + " (" + x.where + "): email \"" + em + "\" is not valid, saved without email"); em = ""; }
    const o = { name: x.name, phone: ph, email: em }; supSeen[k] = true; supAdd.push(o);
  });
  return { src: S.src, per: per, add: add, present: present, merged: merged, skipped: S.skipped, negative: neg, warn: warn, supAdd: supAdd, supPresent: supPresent, hasSup: (S.sups || []).length > 0 };
}
function stkImportPreview_impl_() {
  aclAdmin_(arguments);
  const P = stkImportPlan_(), zero = P.add.filter(x => x.init === 0).length;
  return { src: P.src, per: P.per, toAdd: P.add.length, alreadyThere: P.present.length, zero: zero, merged: P.merged, skipped: P.skipped, negative: P.negative, warn: P.warn.slice(0, 30), supToAdd: P.supAdd.length, supThere: P.supPresent.length, supRead: P.supAdd.length + P.supPresent.length, supSample: P.supAdd.slice(0, 5).map(x => x.name), sample: P.add.slice(0, 5).map(x => x.label + " = " + x.init + " " + x.uom) };
}
function stkImport_impl_() {
  aclAdmin_(arguments);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const P = stkImportPlan_();
    if (!P.add.length && !P.supAdd.length) return { ok: true, added: 0, supAdded: 0, alreadyThere: P.present.length, v: stkVer_() };
    const by = whoNow_(), now = new Date();
    let added = 0, supAdded = 0;
    if (P.add.length) {
      const sh = stkSheet_("ITEMS"), last = sh.getLastRow();
      let n = 0;
      if (last >= 2) sh.getRange(2, 1, last - 1, 1).getValues().forEach(r => { const m = /(\d+)$/.exec(stkStr_(r[0])); if (m && +m[1] > n) n = +m[1]; });
      const out = P.add.map(x => { n++; return ["STK" + String(n).padStart(4, "0"), x.cat, x.code, x.name, x.ft, x.fs, x.uom, x.init, x.key, "YES", by, now, "", "", ""]; });
      sh.getRange(Math.max(last, 1) + 1, 1, out.length, STK_HDR.ITEMS.length).setValues(out);
      added = out.length;
    }
    if (P.supAdd.length) {
      const ss = stkSheet_("SUP"), all = stkSupList_();
      let n = 0; all.forEach(x => { const m = /(\d+)$/.exec(x[0]); if (m && +m[1] > n) n = +m[1]; });
      const out = P.supAdd.map(x => { n++; return ["SUP" + String(n).padStart(3, "0"), x.name, x.phone, x.email, "YES", by, now]; });
      ss.getRange(Math.max(ss.getLastRow(), 1) + 1, 1, out.length, 7).setValues(out);
      supAdded = out.length;
    }
    return { ok: true, added: added, supAdded: supAdded, alreadyThere: P.present.length, v: stkBump_() };
  } finally { lock.releaseLock(); }
}
function stkSave() { return aud_("stkSave", stkSave_impl_, arguments); }
function stkEdit() { return aud_("stkEdit", stkEdit_impl_, arguments); }
// p = {id, min}  ->  sets the minimum (alert) level of one item; empty min = no alert.
function stkSetMin_impl_(p) {
  acl_("stk", true, arguments);
  p = p || {};
  const id = stkStr_(p.id), raw = stkStr_(p.min);
  if (!id) throw new Error("Item is not valid");
  const num = (r, what) => { if (r === "") return ""; const n = Number(r); if (!isFinite(n) || n < 0 || /\.\d{5,}/.test(r)) throw new Error(what + " must be a number, 0 or more (max 4 decimals)"); return n; };
  const val = num(raw, "Minimum stock");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const it = stkItems_().find(x => x.id === id);
    if (!it) throw new Error("Item not found");
    const cur = stkSheet_("ITEMS").getRange(it.row, 13, 1, 3).getValues()[0];
    let sup = stkStr_(cur[1]), upto = cur[2];
    if (Object.prototype.hasOwnProperty.call(p, "upto")) upto = num(stkStr_(p.upto), "Order up to");
    if (Object.prototype.hasOwnProperty.call(p, "supplier")) {
      sup = stkStr_(p.supplier).substring(0, 80);
      if (sup && !stkSupList_().some(x => x[4] && x[1] === sup)) throw new Error("Supplier is not in the supplier list");
    }
    if (val !== "" && upto !== "" && Number(upto) > 0 && val > Number(upto)) throw new Error("Order up to must be at least the minimum stock");
    stkSheet_("ITEMS").getRange(it.row, 13, 1, 3).setValues([[val, sup, upto]]);
    return { ok: true, id: id, min: val === "" ? 0 : val, sup: sup, upto: upto === "" ? 0 : Number(upto), v: stkBump_() };
  } finally { lock.releaseLock(); }
}
function stkSetMin() { return aud_("stkSetMin", stkSetMin_impl_, arguments); }
function stkAddItem() { return aud_("stkAddItem", stkAddItem_impl_, arguments); }
function stkImportPreview() { return stkImportPreview_impl_.apply(null, arguments); }
function stkImport() { return aud_("stkImport", stkImport_impl_, arguments); }

// ---------------- Suppliers ----------------
// -> [[id, name, phone, email, active(bool)], ...]
function stkSupList_() {
  const sh = stkSheet_("SUP"), last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, 5).getValues().filter(v => stkStr_(v[0])).map(v => [stkStr_(v[0]), stkStr_(v[1]), stkStr_(v[2]), stkStr_(v[3]), stkStr_(v[4]).toUpperCase() !== "NO"]);
}
// p = {id?, name, phone, email, active}   no id -> new supplier
function stkSupSave_impl_(p) {
  acl_("stk", true, arguments);
  p = p || {};
  const name = stkStr_(p.name).replace(/\s+/g, " "), phone = stkStr_(p.phone), email = stkStr_(p.email), active = p.active === false || p.active === "NO" ? "NO" : "YES";
  if (name.length < 2 || name.length > 80) throw new Error("Supplier name must be 2 to 80 characters");
  const dg = phone.replace(/[^0-9]/g, "");
  if (phone && (dg.length < 8 || dg.length > 15)) throw new Error("Phone number is not valid");
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Email is not valid");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = stkSheet_("SUP"), all = stkSupList_(), id = stkStr_(p.id);
    if (all.some(x => x[0] !== id && stkN_(x[1]) === stkN_(name))) throw new Error("This supplier already exists");
    if (id) {
      const i = all.findIndex(x => x[0] === id);
      if (i < 0) throw new Error("Supplier not found");
      const old = all[i][1];
      sh.getRange(i + 2, 2, 1, 4).setValues([[name, phone, email, active]]);
      if (old !== name) {                                                                         // items that used the old name follow the new name
        const it = stkItems_().filter(x => x.sup === old), isr = stkSheet_("ITEMS");
        it.forEach(x => isr.getRange(x.row, 14).setValue(name));
      }
      return { ok: true, id: id, v: stkBump_() };
    }
    let n = 0; all.forEach(x => { const m = /(\d+)$/.exec(x[0]); if (m && +m[1] > n) n = +m[1]; });
    const nid = "SUP" + String(n + 1).padStart(3, "0");
    sh.getRange(Math.max(sh.getLastRow(), 1) + 1, 1, 1, 7).setValues([[nid, name, phone, email, active, whoNow_(), new Date()]]);
    return { ok: true, id: nid, v: stkBump_() };
  } finally { lock.releaseLock(); }
}
function stkSupSave() { return aud_("stkSupSave", stkSupSave_impl_, arguments); }
// ---------------- Physical stock count ----------------
// p = {date, note, lines: [{id, sys, counted}]}
//   sys     = the stock the page showed when the count was typed in  (if the stock moved since, nothing is saved)
//   counted = the quantity really found
// every line is written to STOCK_COUNTS; a difference also writes one inward (found more) or outward (found less) entry.
function stkCountApply_impl_(p) {
  acl_("stk", true, arguments);
  p = p || {};
  const date = stkDate_(p.date), note = stkStr_(p.note).substring(0, 200), L = Array.isArray(p.lines) ? p.lines : [];
  if (!L.length) throw new Error("Nothing counted");
  if (L.length > 500) throw new Error("Too many items in one count (max 500)");
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const items = {}; stkItems_().forEach(x => { items[x.id] = x; });
    const T = stkTotals_().tot, seen = {}, stale = [], rows = [];
    const dkOf = d => d instanceof Date ? d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate() : +stkStr_(d).replace(/-/g, ""), cut = dkOf(date), AT = {};   // stock on the count date
    ["IN", "OUT"].forEach(k => { const sh = stkSheet_(k), last = sh.getLastRow(); if (last < 2) return; sh.getRange(2, 2, last - 1, 6).getValues().forEach(v => { const id = stkStr_(v[1]); if (id && dkOf(v[0]) <= cut) AT[id] = (AT[id] || 0) + (k === "IN" ? 1 : -1) * (Number(v[5]) || 0); }); });
    L.forEach(l => {
      const id = stkStr_(l && l.id), it = items[id];
      if (!it || !it.active) throw new Error("An item in the count was not found");
      if (seen[id]) throw new Error("Item repeated: " + stkLabel_(it));
      seen[id] = 1;
      const cs = stkStr_(l.counted).replace(/,/g, ""), c = Number(cs);
      if (cs === "" || !isFinite(c) || c < 0 || c > 1e9 || /\.\d{5,}/.test(cs)) throw new Error("Counted quantity is not valid for " + stkLabel_(it));
      const t = T[id] || { i: 0, o: 0 }, sys = stkRound_(it.init + t.i - t.o);
      if (Math.abs(sys - stkRound_(Number(l.sys) || 0)) > 1e-6) stale.push(stkLabel_(it));
      const at = stkRound_(it.init + (AT[id] || 0));
      rows.push({ it: it, sys: at, c: c, d: stkRound_(c - at) });
    });
    if (stale.length) throw new Error("Stock changed while you were counting (" + stale.slice(0, 3).join(", ") + (stale.length > 3 ? " …" : "") + "). Reload and count again.");
    const shC = stkSheet_("CNT"), shI = stkSheet_("IN"), shO = stkSheet_("OUT"), by = whoNow_(), now = new Date();
    const sid = stkNextId_(shC, "CNT");
    let ni = +/(\d+)$/.exec(stkNextId_(shI, "IN"))[1], no = +/(\d+)$/.exec(stkNextId_(shO, "OUT"))[1];
    const rin = [], rout = [], rc = [];
    rows.forEach(r => {
      let adj = "";
      if (r.d !== 0) {
        const rem = ("Physical count: system " + r.sys + ", counted " + r.c + (note ? " · " + note : "")).substring(0, 300);
        if (r.d > 0) { adj = "IN-" + String(ni++).padStart(6, "0"); rin.push([adj, date, r.it.id, r.it.cat, stkLabel_(r.it), r.it.uom, r.d, "STOCK COUNT", sid, rem, by, now, ""]); }
        else { adj = "OUT-" + String(no++).padStart(6, "0"); rout.push([adj, date, r.it.id, r.it.cat, stkLabel_(r.it), r.it.uom, -r.d, "", "STOCK COUNT " + sid, rem, by, now, ""]); }
      }
      rc.push([sid, date, r.it.id, r.it.cat, stkLabel_(r.it), r.it.uom, r.sys, r.c, r.d, adj, by, now, note]);
    });
    if (rin.length) shI.getRange(Math.max(shI.getLastRow(), 1) + 1, 1, rin.length, STK_HDR.IN.length).setValues(rin);
    if (rout.length) shO.getRange(Math.max(shO.getLastRow(), 1) + 1, 1, rout.length, STK_HDR.OUT.length).setValues(rout);
    shC.getRange(Math.max(shC.getLastRow(), 1) + 1, 1, rc.length, STK_HDR.CNT.length).setValues(rc);
    return { ok: true, session: sid, counted: rc.length, adjusted: rin.length + rout.length, v: stkBump_() };
  } finally { lock.releaseLock(); }
}
function stkCountApply() { return aud_("stkCountApply", stkCountApply_impl_, arguments); }
// -> {rows: [[session, date, item, uom, system, counted, difference, adjustmentEntry, by, atMs, note], ...newest first, max 1500]}
function stkCountHist(p) {
  acl_("stk", false, arguments);
  const sh = stkSheet_("CNT"), last = sh.getLastRow(), tz = Session.getScriptTimeZone();
  if (last < 2) return { rows: [] };
  const from = Math.max(2, last - 1499);
  const rows = sh.getRange(from, 1, last - from + 1, STK_HDR.CNT.length).getValues().filter(v => stkStr_(v[0])).map(v => [stkStr_(v[0]), v[1] instanceof Date ? Utilities.formatDate(v[1], tz, "yyyy-MM-dd") : stkStr_(v[1]), stkStr_(v[4]), stkStr_(v[5]), Number(v[6]) || 0, Number(v[7]) || 0, Number(v[8]) || 0, stkStr_(v[9]), stkStr_(v[10]), v[11] instanceof Date ? v[11].getTime() : 0, stkStr_(v[12])]);
  return { rows: rows.reverse() };
}

// p = {supplier, add: [itemId...], remove: [itemId...]}  ->  sets the usual supplier of many items in ONE write
function stkSupAssign_impl_(p) {
  acl_("stk", true, arguments);
  p = p || {};
  const sup = stkStr_(p.supplier), add = Array.isArray(p.add) ? p.add.map(stkStr_) : [], rem = Array.isArray(p.remove) ? p.remove.map(stkStr_) : [];
  if (!sup || !stkSupList_().some(x => x[4] && x[1] === sup)) throw new Error("Supplier is not in the supplier list");
  if (add.length + rem.length > 1000) throw new Error("Too many items at once");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const items = stkItems_();
    if (!items.length) return { ok: true, changed: 0, v: stkVer_() };
    const sh = stkSheet_("ITEMS"), first = items[0].row, last = items[items.length - 1].row;
    const col = sh.getRange(first, 14, last - first + 1, 1).getValues(), A = {}, R = {};
    add.forEach(id => { A[id] = 1; }); rem.forEach(id => { R[id] = 1; });
    let n = 0;
    items.forEach(x => {
      const i = x.row - first, cur = stkStr_(col[i][0]);
      if (A[x.id] && cur !== sup) { col[i][0] = sup; n++; }
      else if (R[x.id] && !A[x.id] && cur === sup) { col[i][0] = ""; n++; }
    });
    if (n) { sh.getRange(first, 14, col.length, 1).setValues(col); return { ok: true, changed: n, v: stkBump_() }; }
    return { ok: true, changed: 0, v: stkVer_() };
  } finally { lock.releaseLock(); }
}
function stkSupAssign() { return aud_("stkSupAssign", stkSupAssign_impl_, arguments); }

/* ============ FMS (purchase register) - shown inside Stock Management ============ */
// Only READS the sheet tab "FMS" (it is filled automatically from another sheet). Columns are found by their heading, so their order may change.
const FMS_SHEET = "FMS";
const FMS_COLS = [["job","jobfor"],["date","date"],["billNo","billno"],["billDate","billdate"],["vendor","vendor"],["head","heads"],["cat","categories"],["item","item"],["qty","quantity"],["uqc","uqc"],["rate","rate"],["disc","disc"],["basic","basicvalue"],["freight","freight"],["igst","igst"],["cgst","cgst"],["sgst","sgst"],["amt","amountrs"]];

function fmsMeta_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(FMS_SHEET);
  if (!sh) throw new Error('Sheet "' + FMS_SHEET + '" was not found in this Google Sheet');
  const top = sh.getRange(1, 1, Math.max(1, Math.min(20, sh.getLastRow())), sh.getLastColumn() || 1).getValues();
  const norm = v => String(v).toLowerCase().replace(/[^a-z0-9]/g, "");
  for (let r = 0; r < top.length; r++) {
    const h = top[r].map(norm);
    if (h.indexOf("jobfor") < 0 || h.indexOf("item") < 0 || h.indexOf("vendor") < 0) continue;
    const col = {}, miss = [];
    FMS_COLS.forEach(c => { col[c[0]] = h.indexOf(c[1]); if (col[c[0]] < 0) miss.push(c[1]); });
    if (miss.length) throw new Error("FMS heading not found: " + miss.join(", "));
    return { sh: sh, head: r + 1, col: col, width: h.length };
  }
  throw new Error("FMS heading row (Job For, Vendor, Item) was not found in the first 20 rows");
}
function fmsData_(m) {
  const n = m.sh.getLastRow() - m.head;
  return n > 0 ? m.sh.getRange(m.head + 1, 1, n, m.width).getValues() : [];
}
const fmsUsed_ = (m, r) => ["item", "vendor", "billNo"].some(k => String(r[m.col[k]]).trim() !== "");

function fmsGet() {
  acl_("stk", false, arguments);
  const m = fmsMeta_(), tz = Session.getScriptTimeZone();
  const t = r => r[m.col.date] instanceof Date ? r[m.col.date].getTime() : 0;
  const all = fmsData_(m).filter(r => fmsUsed_(m, r)).sort((a, b) => t(b) - t(a));
  const out = v => v instanceof Date ? Utilities.formatDate(v, tz, "yyyy-MM-dd") : v;
  return { total: all.length, rows: all.slice(0, 20000).map(r => FMS_COLS.map(c => out(r[m.col[c[0]]]))) };
}


/* ============ Bill se Inward (FMS bill -> stock inward) ============ */
const BX_SHEET = "STOCK_FMS_LINKS", BX_START = "bx_start";
const BX_HDR = ["Line Key", "Item ID", "Stock Qty", "Bill Qty Used", "Entry ID", "Vendor", "Bill No.", "Bill Date", "FMS Item", "UQC", "Reversed", "Done By", "Done At"];
function bxSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(BX_SHEET);
  if (!sh) { sh = ss.insertSheet(BX_SHEET); sh.getRange(1, 1, 1, BX_HDR.length).setValues([BX_HDR]).setFontWeight("bold"); sh.getRange("A:L").setNumberFormat("@"); sh.setFrozenRows(1); }
  return sh;
}
function bxLinks_() {
  const sh = bxSheet_(), last = sh.getLastRow();
  return last < 2 ? [] : sh.getRange(2, 1, last - 1, BX_HDR.length).getValues().map((v, i) => ({ row: i + 2, key: stkStr_(v[0]), item: stkStr_(v[1]), qty: Number(v[2]) || 0, used: Number(v[3]) || 0, entry: stkStr_(v[4]), vendor: stkStr_(v[5]), bill: stkStr_(v[6]), date: stkStr_(v[7]), name: stkStr_(v[8]), uqc: stkStr_(v[9]), rev: stkStr_(v[10]), by: stkStr_(v[11]) }));
}
function bxDay_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), "yyyy-MM-dd");
  const m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/.exec(stkStr_(v));
  return m ? m[3] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[1]).slice(-2) : stkStr_(v);
}
// every bill line in FMS, identical lines of one bill added together. Row numbers are not used because FMS is refilled from another sheet.
function bxRead_() {
  const m = fmsMeta_(), map = {}, c = m.col;
  fmsData_(m).forEach(r => {
    const vendor = stkStr_(r[c.vendor]), bill = stkStr_(r[c.billNo]), name = stkStr_(r[c.item]), uqc = stkStr_(r[c.uqc]).toUpperCase(), qty = Number(stkStr_(r[c.qty]).replace(/,/g, "")) || 0;
    if (!bill || !name || qty <= 0) return;
    const date = bxDay_(r[c.billDate]), key = [stkN_(vendor), stkN_(bill), date, stkN_(name), stkN_(uqc)].join("|");
    const x = map[key] || (map[key] = { key: key, vendor: vendor, bill: bill, date: date, name: name, uqc: uqc, qty: 0 });
    x.qty = stkRound_(x.qty + qty); x.rate = Number(stkStr_(r[c.rate]).replace(/,/g, "")) || x.rate || 0;
  });
  return Object.keys(map).map(k => map[k]);
}
const bxUnit_ = u => { const s = stkN_(u); return { KGS: "KG", KILOGRAM: "KG", LTRS: "LTR", LITRE: "LTR", LITRES: "LTR", LITER: "LTR", L: "LTR", NO: "PCS", NOS: "PCS", PC: "PCS", PIECE: "PCS", PIECES: "PCS", ROL: "ROLL", ROLLS: "ROLL" }[s] || s; };
const bxWords_ = s => stkStr_(s).toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
const bxIsCode_ = w => /^[A-Z]{2,}\d{4,}$/.test(w);
// same word, allowing ONE letter missed / added / changed in words of 5+ letters (THRMAL = THERMAL). Words with numbers must be exact.
function bxSame_(a, b) {
  if (a === b) return true;
  if (/\d/.test(a + b) || Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1);
}
// bill item text -> stock item:  how = "code" | "name" (sure) | "guess" (the user must tick it) ;  null when not sure which one
function bxMatch_(name, items) {
  const bill = bxWords_(name), all = stkN_(name), one = L => L.length === 1 ? L[0] : null;
  const code = items.filter(i => { const c = stkN_(i.code); return c.length >= 4 && /\d/.test(c) && bill.indexOf(c) >= 0; });
  if (code.length) return one(code) ? { it: code[0], how: "code" } : null;
  const same = items.filter(i => [i.name, stkLabel_(i), i.ft + " " + i.fs].some(t => stkN_(t) === all || stkN_(t) === bill.filter(w => !bxIsCode_(w)).join("")));
  if (same.length) return one(same) ? { it: same[0], how: "name" } : null;
  // films: every word of the Film Type and the size number must be on the bill
  const has = (L, w) => L.some(y => bxSame_(w, y));
  const films = items.filter(i => {
    if (i.cat !== "FILM") return false;
    const type = bxWords_(i.ft).filter(w => w !== "FILM"), size = bxWords_(i.fs).filter(w => /\d/.test(w));
    return type.length && size.length && type.every(w => has(bill, w)) && size.every(w => bill.indexOf(w) >= 0 || bill.indexOf(w + "INCH") >= 0 || bill.indexOf(w + "MM") >= 0);
  });
  if (films.length) { const n = i => bxWords_(i.ft).length, m = Math.max.apply(null, films.map(n)), f = one(films.filter(i => n(i) === m)); return f ? { it: f, how: "guess" } : null; }
  const words = bill.filter(w => !bxIsCode_(w)), nums = L => L.filter(w => /\d/.test(w)).sort().join(" "), billCode = bill.some(bxIsCode_);
  let best = null, top = 0, tie = false;
  items.forEach(i => {
    if (billCode && bxIsCode_(stkN_(i.code))) return;                  // both have a code and the codes differ
    const w = bxWords_(i.cat === "FILM" ? i.ft + " " + i.fs : i.name);
    if (!w.length || nums(w) !== nums(words)) return;                  // shade / size numbers must be the same
    const score = w.filter(x => has(words, x)).length / Math.max(w.length, words.length);
    if (score > top) { top = score; best = i; tie = false; } else if (score === top) tie = true;
  });
  return best && top >= 0.6 && !tie ? { it: best, how: "guess" } : null;
}
function bxFill_(lines, links, itemsIn) {
  const done = {}, mem = {};
  links.filter(l => !l.rev).forEach(l => { done[l.key] = stkRound_((done[l.key] || 0) + l.used); mem[stkN_(l.name) + "|" + stkN_(l.uqc)] = { item: l.item, f: l.used ? l.qty / l.used : 0 }; });
  const items = (itemsIn || stkItems_()).filter(x => x.active);
  lines.forEach(x => {
    x.done = done[x.key] || 0; x.left = stkRound_(x.qty - x.done);
    let s = mem[stkN_(x.name) + "|" + stkN_(x.uqc)], how = s ? "saved" : "";
    if (!s) { const m = bxMatch_(x.name, items); if (m) { s = { item: m.it.id, f: bxUnit_(m.it.uom) === bxUnit_(x.uqc) ? 1 : 0 }; how = m.how; } }
    x.item = s ? s.item : ""; x.factor = s ? s.f : 0; x.how = how;
  });
  return lines;
}
// FMS lines kept for 10 minutes so searching is fast. Saving always reads the sheet again (cached = false).
function bxLines_(cached) {
  const c = CacheService.getScriptCache();
  if (cached) try {
    const n = Number(c.get("bx_n"));
    if (n) { const keys = Array.from({ length: n }, (_, i) => "bx_" + i), got = c.getAll(keys); if (keys.every(k => got[k])) return JSON.parse(keys.map(k => got[k]).join("")); }
  } catch (e) {}
  const lines = bxRead_();
  try {
    const s = JSON.stringify(lines), parts = {}, n = Math.ceil(s.length / 30000);
    for (let i = 0; i < n; i++) parts["bx_" + i] = s.substr(i * 30000, 30000);
    parts.bx_n = String(n); c.putAll(parts, 1800);
  } catch (e) {}
  return lines;
}
// hand-made inward entries with this challan / bill no.: only the ID and Challan columns are read, no dates are formatted
function bxManual_(q, linked) {
  const sh = stkSheet_("IN"), n = sh.getLastRow() - 1;
  if (n < 1) return [];
  const ids = sh.getRange(2, 1, n, 1).getValues(), ch = sh.getRange(2, 9, n, 1).getValues(), out = [];
  for (let i = 0; i < n; i++) if (stkN_(ch[i][0]) === q) { const id = stkStr_(ids[i][0]); if (!linked[id]) out.push(id); }
  return out;
}
function bxBill_(all, links, q, start, items) {
  const lines = bxFill_(all.filter(x => stkN_(x.bill) === q), links, items);   // item matching only for this bill
  lines.forEach(x => {                                                  // this vendor's latest earlier rate for the same item
    let p = null; all.forEach(y => { if (y.rate && y.date < x.date && stkN_(y.vendor) === stkN_(x.vendor) && stkN_(y.name) === stkN_(x.name) && (!p || y.date > p.date)) p = y; });
    x.prev = p && x.rate ? { rate: p.rate, date: p.date } : null;
  });
  const linked = {}; links.forEach(l => { linked[l.entry] = 1; });
  const manual = bxManual_(q, linked);
  const changed = links.filter(l => !l.rev && stkN_(l.bill) === q && !lines.some(x => x.key === l.key)).map(l => l.name);
  return { start: start, lines: lines, manual: manual, changed: changed };
}
// p = {bill} -> lines of that bill;  no bill -> pending bills from the start date;  p.fresh -> read FMS again
function bxGet(p) {
  acl_("stk", false, arguments);
  const links = bxLinks_(), start = PropertiesService.getScriptProperties().getProperty(BX_START) || "", q = stkN_(p && p.bill);
  let all = bxLines_(!(p && p.fresh));
  if (q) {
    if (!all.some(x => stkN_(x.bill) === q)) all = bxLines_(false);       // a bill added to FMS just now
    return bxBill_(all, links, q, start);
  }
  const done = {}, bills = {};
  links.filter(l => !l.rev).forEach(l => { done[l.key] = (done[l.key] || 0) + l.used; });
  if (start) all.filter(x => x.date >= start && x.qty - (done[x.key] || 0) > 1e-6).forEach(x => { const k = x.vendor + "|" + x.bill + "|" + x.date, b = bills[k] || (bills[k] = { vendor: x.vendor, bill: x.bill, date: x.date, n: 0 }); b.n++; });
  const hist = links.slice(-200).reverse().map(l => [l.bill, l.vendor, l.date, l.name, l.qty, l.entry, l.by, l.rev]);
  return { start: start, pending: Object.keys(bills).map(k => bills[k]).sort((a, b) => a.date < b.date ? 1 : -1).slice(0, 300), hist: hist };
}
// p = {date, lines: [{key, item, used (bill qty received), qty (stock qty)}]}
function bxAdd_impl_(p) {
  acl_("stk", true, arguments);
  const date = stkDate_(p && p.date), L = p && Array.isArray(p.lines) ? p.lines : [];
  if (!L.length || L.length > 200) throw new Error("Select 1 to 200 lines");
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const fms = {}, items = {}, seen = {};
    const all = bxLines_(false), want = {}; L.forEach(l => { want[l.key] = 1; });
    const IT = stkItems_();
    bxFill_(all.filter(x => want[x.key]), bxLinks_(), IT).forEach(x => { fms[x.key] = x; });
    IT.forEach(x => { if (x.active) items[x.id] = x; });
    const rows = L.map(l => {                       // everything is checked before anything is written
      const x = fms[l.key], it = items[l.item];
      if (!x) throw new Error("A bill line changed in FMS. Search the bill again.");
      if (!it) throw new Error("Choose the stock item for " + x.name);
      if (seen[x.key]) throw new Error("Line repeated: " + x.name);
      seen[x.key] = 1;
      const used = stkQty_(l.used), qty = stkQty_(l.qty);
      if (used > x.left + 1e-6) throw new Error(x.name + ": only " + x.left + " " + x.uqc + " is left on this bill");
      return { x: x, it: it, used: used, qty: qty };
    });
    const shI = stkSheet_("IN"), shL = bxSheet_(), by = whoNow_(), now = new Date();
    let n = +/(\d+)$/.exec(stkNextId_(shI, "IN"))[1];
    const rin = [], rl = [];
    rows.forEach(r => {
      const id = "IN-" + String(n++).padStart(6, "0"), x = r.x;
      rin.push([id, date, r.it.id, r.it.cat, stkLabel_(r.it), r.it.uom, r.qty, x.vendor, x.bill, "From FMS bill dated " + x.date, by, now, ""]);
      rl.push([x.key, r.it.id, r.qty, r.used, id, x.vendor, x.bill, x.date, x.name, x.uqc, "", by, now]);
    });
    // the link is written first: if the next write fails, the bill shows as added (undo it) instead of being added twice
    shL.getRange(shL.getLastRow() + 1, 1, rl.length, BX_HDR.length).setValues(rl);
    shI.getRange(Math.max(shI.getLastRow(), 1) + 1, 1, rin.length, STK_HDR.IN.length).setValues(rin);
    const v = stkBump_(), q = stkN_(p.bill);
    return { ok: true, added: rin.length, v: v, d: q ? bxBill_(all, bxLinks_(), q, PropertiesService.getScriptProperties().getProperty(BX_START) || "", IT) : null };
  } finally { lock.releaseLock(); }
}
// Admin only. p = {entry} -> writes an opposite Outward entry; history is kept
function bxUndo_impl_(p) {
  aclAdmin_(arguments);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const l = bxLinks_().find(x => x.entry === stkStr_(p && p.entry) && !x.rev);
    if (!l) throw new Error("Already undone or not found");
    const e = stkEntries_("IN").find(x => x.id === l.entry);
    if (e) {
      const sh = stkSheet_("OUT"), id = stkNextId_(sh, "OUT");
      sh.getRange(Math.max(sh.getLastRow(), 1) + 1, 1, 1, STK_HDR.OUT.length).setValues([[id, new Date(), e.item, e.cat, e.label, e.uom, e.qty, "", "BILL UNDO " + l.bill, "Reverses " + e.id, whoNow_(), new Date(), ""]]);
    }
    bxSheet_().getRange(l.row, 11).setValue("YES");
    return { ok: true, v: stkBump_() };
  } finally { lock.releaseLock(); }
}
function bxStart_impl_(p) {
  aclAdmin_(arguments);
  PropertiesService.getScriptProperties().setProperty(BX_START, Utilities.formatDate(stkDate_(p && p.date), Session.getScriptTimeZone(), "yyyy-MM-dd"));
  return { ok: true };
}
function bxAdd() { return aud_("bxAdd", bxAdd_impl_, arguments); }
function bxUndo() { return aud_("bxUndo", bxUndo_impl_, arguments); }
function bxStart() { return aud_("bxStart", bxStart_impl_, arguments); }
AUD_MAP.bxAdd = ["Bill inward", "Stock"]; AUD_MAP.bxUndo = ["Bill inward undo", "Stock"]; AUD_MAP.bxStart = ["Pending bills start date", "Stock"];


/* ============ Delete a wrong stock entry (Admin only). The row is removed completely from the sheet. ============ */
function stkDelete_impl_(p) {
  aclAdmin_(arguments);
  p = p || {};
  const eid = stkStr_(p.eid), type = /^IN-/.test(eid) ? "IN" : /^OUT-/.test(eid) ? "OUT" : "";
  if (!type) throw new Error("Entry not found");
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sh = stkSheet_(type), old = stkEntries_(type).find(e => e.id === eid);
    if (!old) throw new Error("Entry not found (maybe already deleted)");
    if (/^STOCK COUNT/i.test(stkStr_(old.a))) throw new Error("This entry was made by a stock count. Fix the count instead of deleting it.");
    if (type === "IN" && !p.force) {                                    // removing an inward lowers stock
      const t = stkTotals_().tot[old.item] || { i: 0, o: 0 }, it = stkItems_().find(x => x.id === old.item), after = (it ? it.init : 0) + t.i - t.o - old.qty;
      if (after < -1e-9) throw new Error("NEG_STOCK:Ye entry hatane se stock " + stkRound_(after) + " (zero se neeche) ho jayega.");
    }
    sh.deleteRow(old.row);
    if (type === "IN") { const l = bxLinks_().find(x => x.entry === eid && !x.rev); if (l) bxSheet_().getRange(l.row, 11).setValue("YES"); }   // the bill becomes pending again
    return { ok: true, v: stkBump_() };
  } finally { lock.releaseLock(); }
}
function stkDelete() { return aud_("stkDelete", stkDelete_impl_, arguments); }
AUD_MAP.stkDelete = ["Stock entry deleted", "Stock"];


/* ============ Pending Check: mark jobs as Printed by hand (saved only in PRINTED_MARK_LOG; RAW_Data is never changed) ============ */
const PML_SHEET = "PRINTED_MARK_LOG";
const PML_HDR = ["Date & Time", "WT NO", "Lot", "Client Name", "Job Name", "Rows changed", "Previous Status", "New Status", "Marked By", "User Email"];
function pmlSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(PML_SHEET);
  if (!sh) {
    sh = ss.insertSheet(PML_SHEET);
    sh.getRange(1, 1, 1, PML_HDR.length).setValues([PML_HDR]).setFontWeight("bold").setBackground("#1b2a4a").setFontColor("#ffffff");
    sh.setFrozenRows(1);
  }
  return sh;
}
// p = {by: "Imran", jobs: [{wt, lot}]}
function pndMark_impl_(p) {
  acl_("ppt", true, arguments);
  p = p || {};
  const by = String(p.by || "").trim().slice(0, 40), jobs = Array.isArray(p.jobs) ? p.jobs : [];
  if (!by) throw new Error("Choose who is marking these jobs");
  if (!jobs.length || jobs.length > 300) throw new Error("Select 1 to 300 jobs");
  const key = (w, l) => String(w).trim().toUpperCase() + "|" + String(l == null ? "" : l).trim();
  const want = {}; jobs.forEach(j => { if (j && String(j.wt || "").trim()) want[key(j.wt, j.lot)] = { wt: String(j.wt).trim(), lot: String(j.lot == null ? "" : j.lot).trim(), rows: [], prev: {}, why: "" }; });
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const raw = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(RAW_SHEET);   // read only
    if (!raw || raw.getLastRow() < 2) throw new Error("RAW_Data not found");
    const n = raw.getLastRow() - 1, nc = Math.max(C.WT, C.LOT, C.CLIENT, C.JOB, C.STATUS) + 1;
    const v = raw.getRange(2, 1, n, nc).getValues();
    const info = {};
    for (let i = 0; i < n; i++) {
      const k = key(v[i][C.WT], v[i][C.LOT]), w = want[k];
      if (!w) continue;
      const st = String(v[i][C.STATUS]).trim();
      info[k] = info[k] || { client: String(v[i][C.CLIENT]).trim(), job: String(v[i][C.JOB]).trim() };
      if (st !== "" && st.toLowerCase() !== "pending") { w.why = w.why || "Status is already " + st; continue; }
      w.rows.push(i + 2); w.prev[st || "(blank)"] = 1;
    }
    const marked = {};                                                        // already in the log: not written twice
    const old = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PML_SHEET);
    if (old && old.getLastRow() > 1) old.getRange(2, 2, old.getLastRow() - 1, 2).getValues().forEach(r => { marked[key(r[0], r[1])] = 1; });
    const email = Session.getActiveUser().getEmail() || "", now = new Date(), done = [], skipped = [], log = [];
    Object.keys(want).forEach(k => {
      const w = want[k];
      if (marked[k]) { skipped.push({ wt: w.wt, lot: w.lot, why: "Already marked Printed" }); return; }
      if (!w.rows.length) { skipped.push({ wt: w.wt, lot: w.lot, why: w.why || "Not found in RAW_Data" }); return; }
      done.push({ wt: w.wt, lot: w.lot, n: w.rows.length });
      const i = info[k] || {};
      log.push([now, w.wt, w.lot, i.client || "", i.job || "", w.rows.length, Object.keys(w.prev).join(", "), MACH_SET_STATUS, by, email]);
    });
    if (log.length) {
      const lg = pmlSheet_(), at = lg.getLastRow() + 1;
      lg.getRange(at, 2, log.length, 2).setNumberFormat("@");                  // WT / Lot stay text, so "01" does not become 1
      lg.getRange(at, 1, log.length, PML_HDR.length).setValues(log);
    }
    return { ok: true, done: done, skipped: skipped };
  } finally { lock.releaseLock(); }
}
function pndMark() { return aud_("pndMark", pndMark_impl_, arguments); }
AUD_MAP.pndMark = ["Marked as Printed by hand", "Pending Check"];
function pndMarkLog() {
  aclRead_(arguments);
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PML_SHEET);
  if (!sh || sh.getLastRow() < 2) return { rows: [] };
  const n = sh.getLastRow() - 1, tz = Session.getScriptTimeZone();
  return { rows: sh.getRange(sh.getLastRow() - n + 1, 1, n, PML_HDR.length).getValues().reverse().map(r => [Utilities.formatDate(new Date(r[0]), tz, "dd/MM/yyyy HH:mm")].concat(r.slice(1, 6), [r[6], r[8]])) };
}

/* ============ Pre-Press Management (own sheet PREPRESS_DATA; other sheets are not touched) ============ */
const PRE_SHEET = "PREPRESS_DATA", PRE_HDR = ["ID","Date","WT No","Lot No","Client Name","Job Name","Work Type","Activity","Assigned To","Stage","Status","Drive Link","Created At","Created By","Updated At","Updated By","Stage Since","Last Reminder"];
function preGet() {
  acl_("pre", false, arguments);
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PRE_SHEET);
  if (!sh || sh.getLastRow() < 2) return { rows: [] };
  return { rows: sh.getRange(2, 1, sh.getLastRow() - 1, PRE_HDR.length).getDisplayValues().map(r => r.slice(0, 12).concat(r[14], r[16] || r[12], r[17])) };
}
function preSave_impl_(p) {
  const me = acl_("pre", true, arguments);
  const t = v => { const s = String(v == null ? "" : v).trim().slice(0, 500); return /^[=+\-@]/.test(s) ? "'" + s : s; };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName(PRE_SHEET);
    if (!sh) { sh = ss.insertSheet(PRE_SHEET); sh.getRange(1, 1, 1, PRE_HDR.length).setValues([PRE_HDR]).setFontWeight("bold"); sh.setFrozenRows(1); }
    sh.getRange(1, 1, 1, PRE_HDR.length).setValues([PRE_HDR]);   // adds the newer column names to an older sheet
    const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm:ss"), who = me.name || me.id || "";
    const last = sh.getLastRow();
      if (t(p.wt) && !p.force && last > 1) {
        const key = a => a.map(v => String(v).trim().toUpperCase()).join("|"), want = key([t(p.wt), t(p.lot), t(p.type)]);
        if (sh.getRange(2, 1, last - 1, 7).getDisplayValues().some(r => r[0] !== String(p.id || "") && key([r[2], r[3], r[6]]) === want))
          throw new Error("DUPLICATE: WT " + p.wt + (p.lot ? " / Lot " + p.lot : "") + " already has a " + p.type + " entry.");
      }
    if (p.id) {                                   // quick update (Stage, Status, Link) or full edit (p.full)
      const ids = last > 1 ? sh.getRange(2, 1, last - 1, 1).getDisplayValues().map(r => r[0]) : [], i = ids.indexOf(String(p.id));
      if (i < 0) throw new Error("Entry not found");
      const old = sh.getRange(i + 2, 10, 1, 2).getDisplayValues()[0];
      if (old[0] !== t(p.stage)) sh.getRange(i + 2, 17).setNumberFormat("@").setValue(now);
      if (old[1] !== t(p.status) && /^Reminder/.test(p.status)) sh.getRange(i + 2, 18).setNumberFormat("@").setValue(now);
      if (p.full) {
        ["date","client","job","type","activity","who","stage","status"].forEach(k => { if (!t(p[k])) throw new Error("Fill all required fields"); });
        sh.getRange(i + 2, 2, 1, 8).setNumberFormat("@").setValues([[p.date, p.wt, p.lot, p.client, p.job, p.type, p.activity, p.who].map(t)]);
      }
      sh.getRange(i + 2, 10, 1, 3).setNumberFormat("@").setValues([[t(p.stage), t(p.status), t(p.link)]]);
      sh.getRange(i + 2, 15, 1, 2).setNumberFormat("@").setValues([[now, t(who)]]);
    } else {
      ["date","client","job","type","activity","who","stage","status"].forEach(k => { if (!t(p[k])) throw new Error("Fill all required fields"); });
      const row = [Utilities.getUuid(), p.date, p.wt, p.lot, p.client, p.job, p.type, p.activity, p.who, p.stage, p.status, p.link, now, who, now, who, now, ""].map(t);
      sh.getRange(last + 1, 1, 1, row.length).setNumberFormat("@").setValues([row]);
    }
    return { ok: true };
  } finally { lock.releaseLock(); }
}
function preSave() { return aud_("preSave", preSave_impl_, arguments); }
function preDelete_impl_(p) {                     // moved to PREPRESS_DELETED, so it can be brought back
  aclDel_(["pre"], arguments);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(PRE_SHEET);
    const ids = sh && sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 1).getDisplayValues().map(r => r[0]) : [], i = ids.indexOf(String(p.id));
    if (i < 0) throw new Error("Entry not found");
    let bin = ss.getSheetByName("PREPRESS_DELETED");
    if (!bin) { bin = ss.insertSheet("PREPRESS_DELETED"); bin.appendRow(PRE_HDR.concat("Deleted At")); }
    bin.appendRow(sh.getRange(i + 2, 1, 1, PRE_HDR.length).getDisplayValues()[0].map(v => /^[=+\-@]/.test(v) ? "'" + v : v).concat(new Date()));
    sh.deleteRow(i + 2);
    return { ok: true };
  } finally { lock.releaseLock(); }
}
function preDelete() { return aud_("preDelete", preDelete_impl_, arguments); }

// ---------- Route & Follow-up: edit a saved outside send, or the machine / operator / remarks of a saved entry ----------
function editRouteSaved_impl_(p) {
  aclAny_(["ppt", "mcn", "kun", "opr"], true, arguments);
  p = p || {};
  const t = v => String(v == null ? "" : v).trim().substring(0, 120), id = t(p.id), lock = LockService.getScriptLock();
  if (!id) throw new Error("Entry not found");
  lock.waitLock(15000);
  try {
    if (p.kind === "send") {
      const sh = sendSheet_(), last = sh.getLastRow(), ids = last >= 2 ? sh.getRange(2, 1, last - 1, 1).getValues() : [];
      const i = ids.findIndex(r => String(r[0]).trim() === id), qty = Number(p.qty);
      if (i < 0) throw new Error("This send was not found");
      if (!(qty > 0) || qty > 100000000) throw new Error("Enter the quantity sent");
      if (!t(p.vendor)) throw new Error("Enter the vendor");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(t(p.date))) throw new Error("Date must be yyyy-MM-dd");
      sh.getRange(i + 2, 5, 1, 5).setValues(slsSafe_([[qty, p.unit === "pcs" ? "pcs" : "sheets", t(p.vendor), t(p.challan), t(p.date)]]));
      if (t(p.remarks)) sh.getRange(i + 2, 12, 1, 1).setValues(slsSafe_([[t(p.remarks)]]));
    } else {
      const sh = plogSheet_(), row = plogFindRow_(sh, id);
      if (row < 0 || plogDeleted_(sh.getRange(row, 1, 1, PLOG_HDR.length).getValues()[0])) throw new Error("Entry not found. Refresh the page.");
      const COL = { sheets: 5, pieces: 6, machine: 7, operator: 8, remarks: 9, waste: 18, forma: 20, pages: 21, side: 22 };
      const num = { sheets: 1, pieces: 1, waste: 1 }, old = sh.getRange(row, 1, 1, PLOG_HDR.length).getValues()[0], was = [];
      const keys = Object.keys(COL).filter(k => p[k] !== undefined);              // only the changed fields arrive
      keys.forEach(k => { if (num[k] && t(p[k]) !== "" && !(Number(p[k]) >= 0 && Number(p[k]) <= 100000000)) throw new Error("Enter a valid number for " + k); });
      keys.forEach(k => {
        const val = num[k] && t(p[k]) !== "" ? Number(p[k]) : t(p[k]);
        was.push(k + ": " + old[COL[k] - 1]);
        sh.getRange(row, COL[k]).setValues(slsSafe_([[val]]));
      });
      sh.getRange(row, 13, 1, 2).setValues(slsSafe_([[rtStamp_(), "Edited in Route & Follow-up by " + whoNow_() + " (was " + was.join(", ") + ")"]]));
    }
  } finally { lock.releaseLock(); }
  return { ok: true };
}
function editRouteSaved() { return aud_("editRouteSaved", editRouteSaved_impl_, arguments); }

// ---------- Paper Stock: reads the inward_data sheet (read only) ----------
function papInward(p) {
  acl_("pap", false, arguments);
  const cache = CacheService.getScriptCache();
  if (!(p && p.fresh)) {
    const n = +cache.get("PAPIN_N");
    if (n) { const keys = Array.from({ length: n }, (_, i) => "PAPIN_" + i), got = cache.getAll(keys);
      if (keys.every(k => got[k])) return { rows: JSON.parse(keys.map(k => got[k]).join("")) }; }
  }
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheets().find(s => s.getName().trim().toLowerCase() === "inward_data");
  if (!sh) throw new Error("inward_data sheet not found");
  if (sh.getLastRow() < 2) return { rows: [] };
  const v = sh.getRange(1, 1, sh.getLastRow(), Math.min(sh.getLastColumn(), 40)).getValues(), norm = s => String(s).toLowerCase().replace(/[^a-z]/g, ""), head = v[0].map(norm);
  const names = ["DATE","EntryNo","ChallanNo","InvoiceNo","Supplier Name","In A/c","StandardSize","Width","Length","Received Size","Gsm","Category","Sub Category","Qty dec","Qty Rec inNumber","Unit"];
  const col = names.map(n => head.indexOf(norm(n)));
  const miss = names.filter((n, i) => col[i] < 0 && ["DATE","Width","Length","Gsm","Qty Rec inNumber","Unit"].indexOf(n) >= 0);
  if (miss.length) throw new Error("inward_data columns not found: " + miss.join(", "));
  const tz = Session.getScriptTimeZone();
  const rows = v.slice(1).filter(r => r.join("") !== "").map(r => col.map(c => c < 0 ? "" : r[c] instanceof Date ? Utilities.formatDate(r[c], tz, "yyyy-MM-dd") : String(r[c]).trim()));
  try {
    const s = JSON.stringify(rows), parts = {}, n = Math.ceil(s.length / 30000);
    for (let i = 0; i < n; i++) parts["PAPIN_" + i] = s.substr(i * 30000, 30000);
    parts.PAPIN_N = String(n);
    cache.putAll(parts, 300);
  } catch (e) {}                                   // too big to cache: still works, only slower
  return { rows: rows };
}