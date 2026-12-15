// Electron main. One window with a splash chooser + a left sheet-UI view and two right-hand panes
// (the VTT — Roll20 — and the character source's site). Character sources: D&D Beyond, poke5e,
// and Open5e/DDB monsters. The engine runs here in main; the renderer is a thin client over IPC.
import { app, BaseWindow, BrowserWindow, WebContentsView, ipcMain, dialog, session, clipboard, net, Notification, shell, Menu, screen } from "electron";
import type { MenuItemConstructorOptions } from "electron";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { campaignLogFileName, campaignNotesFileName } from "./archive-path.js";
import { writeFile, readFile, appendFile, mkdir, readdir, unlink } from "node:fs/promises";
import { renderSheetHtml } from "../src/sheet/sheet-pdf.js";
import { rollFrom, buildCharacter, availableToggles } from "../src/pipeline.js";
import type { CharacterData, RollRequest } from "../src/pipeline.js";
import { buildSendExpression } from "../src/roll20/inject.js";
import { displayCard, toDefaultTemplate, toPlainText } from "../src/roll20/format.js";
import { r20TokenExpr } from "../src/roll20/token.js";
import { ddbSlotsExpr, ddbHitDiceExpr, ddbInventoryExpr, ddbFetchCharExpr, type DdbHitDiceMethod } from "../src/ddb/inject.js";
import { alwaysPreparedRequests, alwaysPreparedUrl, mergeAlwaysPrepared } from "../src/ddb/always-prepared.js";
import { extractReadKey, fetchTrainer, trainerToRollModel, trainerExtras, buildInventory, fetchTrainerFeats, updateTrainerHp, updateTrainerMoney, trainerMoney, updatePokemonHp, updatePokemonStatus, updatePokemonExp, updateMovePp, updateInventoryItem, addInventoryItem, removeInventoryItem, fetchItemsCatalog, fetchHeldItems, addHeldItem, removeHeldItem, addPokemonToTeam, removePokemon, evolvePokemon, deleteTrainer, setPoke5eCredentials, getPoke5eCredentials, levelUpPokemonRow, levelUpTrainerRow } from "../src/poke5e/source.js";
import { LEVEL_CAP, pokemonHitDie, trainerHitDie, levelHpMod, averageHpGain, isPossibleGain, levelUpOverrides, pokemonLevelNotes, trainerLevelNotes, trainerAutoOverrides } from "../src/poke5e/level-up.js";
import { buildPokedex } from "../src/poke5e/pokedex.js";
import type { DexEntry } from "../src/poke5e/pokedex.js";
import { isNewer } from "../src/update/version.js";
import electronUpdater from "electron-updater";
const { autoUpdater } = electronUpdater;
import { fetchPokemon, fetchMoveset, movesMap, pokemonToCharacter, resolveAbilities, fetchPokemonFeats, pokemonMeta, pokemonTypes, type Poke5eEdition } from "../src/poke5e/pokemon.js";
import { activeFeatures, pathResource, restedResource, pokemonPathMods, trainerPathMods, pathHealing, pathActions, pathChoiceFields, tmUsesTwice, pathDef, type PathChoices, type PokemonPathMods } from "../src/poke5e/paths.js";
import { ppItemSpec, ppItemEffect, restoredPp } from "../src/poke5e/pp-items.js";
import { specCounts } from "../src/poke5e/specializations.js";
import { abilityIds, passiveAbilityEffects } from "../src/poke5e/abilities-engine.js";
import { searchMonsters, fetchMonster, monsterToCharacter } from "../src/monster/source.js";
import { searchDdbMonsters, fetchDdbMonster, ddbMonsterToCharacter } from "../src/monster/ddb.js";
import { roll20LogExpr } from "../src/roll20/log.js";
import type { RollRecord } from "../src/roll20/log.js";
import { aggregate, recordsToCSV, statsToCSV } from "../src/stats/roll-stats.js";

/** Accumulated roll history. Deduped by Roll20 message id and PERSISTED to disk, so it survives
 *  restarts and grows far beyond Roll20's ~100-message chat buffer. */
const sessionLog = new Map<string, RollRecord>();
const actionLog: Array<{ at: number; character?: string; name: string; command: string }> = []; // what WE sent
const campaignNames = new Map<string, string>(); // campaign id -> display name

const storePath = () => join(app.getPath("userData"), "roll-history.json");

// Last poke5e Supabase credentials auto-detected from the site (persisted so they're applied on
// the next launch, before the pane has a chance to re-emit them). null until first detection.
let detectedPoke5e: { url: string; anonKey: string } | null = null;

// Pokédex "seen / caught" collection, persisted in the store. Keyed by species id.
const pokedexCollection = new Map<string, "seen" | "caught">();

// A release version the user chose to "Skip" in the update prompt (so we don't nag for it again).
let updateSkip: string | null = null;

// The last Roll20 page the user was on, PERSISTED so a restart reopens that game/editor instead of the
// Roll20 home. (The login itself is kept by the persistent cookie store; this only restores WHICH page.)
let lastRoll20Url: string | null = null;
// Remembered window bounds so the app reopens at the size/position you left it (not the 1500×950 default).
let winBounds: { x: number; y: number; width: number; height: number } | null = null;
const ROLL20_HOME = "https://app.roll20.net/campaigns/"; // logged-in "My Games" dashboard (default landing)
/** A Roll20 URL worth reopening next launch: an app.roll20.net page that isn't the login flow.
 *  The /sessions exclusion is anchored to the host ROOT so it only drops the login pages
 *  (app.roll20.net/sessions[/new]) — not a campaign whose slug happens to be "sessions"
 *  (e.g. app.roll20.net/campaigns/details/123/sessions), which must still be restorable. */
function isRestorableRoll20(url: string): boolean {
  return /^https:\/\/app\.roll20\.net\//i.test(url || "") && !/^https:\/\/app\.roll20\.net\/sessions(\/|$|\?)/i.test(url);
}

// poke5e Pokémon the user has hidden from the roster switcher (a local "show only my working team"
// filter — poke5e has no team field yet). Keyed by pokemon id.
const pokeHidden = new Set<string>();

// Pending evolution ASI reminders. Conduit now allocates the ASI points inline during the evolve
// wizard, so a record is only kept when the user chose a FEAT instead (feat:true, dismiss-only —
// Conduit can't add feats to poke5e). Legacy point-based records (target = stat-total to reach) are
// still honoured and auto-clear. Keyed by pokemon id.
const evoAsi = new Map<string, { toSpecies: string; asi: number; target?: number; feat?: boolean }>();

// Trainer-path choices poke5e doesn't store (Researcher's WIS/INT, Max Potential, today's Ranger
// partner …), kept on this computer per trainer read key.
const pathChoices = new Map<string, PathChoices>();

async function loadStore() {
  try {
    const data = JSON.parse(await readFile(storePath(), "utf8"));
    for (const r of data.records ?? []) if (r?.id) sessionLog.set(r.id, r);
    if (Array.isArray(data.actions)) actionLog.push(...data.actions);
    for (const [id, name] of Object.entries(data.campaigns ?? {})) campaignNames.set(id, String(name));
    for (const [id, st] of Object.entries(data.pokedex ?? {})) {
      if (st === "seen" || st === "caught") pokedexCollection.set(id, st);
    }
    if (typeof data.updateSkip === "string") updateSkip = data.updateSkip;
    if (typeof data.lastRoll20Url === "string" && isRestorableRoll20(data.lastRoll20Url)) lastRoll20Url = data.lastRoll20Url;
    if (data.winBounds && ["x", "y", "width", "height"].every((k) => typeof data.winBounds[k] === "number")) winBounds = data.winBounds;
    for (const id of data.pokeHidden ?? []) pokeHidden.add(String(id));
    for (const [k, v] of Object.entries(data.pathChoices ?? {})) if (v && typeof v === "object") pathChoices.set(k, v as PathChoices);
    for (const [id, v] of Object.entries(data.evoAsi ?? {})) {
      if (v && typeof v === "object" && (v as any).toSpecies) evoAsi.set(String(id), v as any);
    }
    // Re-apply a previously detected poke5e key/endpoint so RPCs work before the pane reloads.
    if (data.poke5e && setPoke5eCredentials(data.poke5e)) detectedPoke5e = getPoke5eCredentials();
  } catch {
    /* no store yet — first run */
  }
}

/** Read the Roll20 pane's current campaign id + name (best-effort). */
async function readCampaign(): Promise<{ id: string | null; name: string | null }> {
  try {
    return await roll20View.webContents.executeJavaScript(
      `(function(){ try { var id=(typeof window.campaign_id!=='undefined'&&window.campaign_id!=null)?String(window.campaign_id):null; var name=(window.Campaign&&window.Campaign.get&&window.Campaign.get('name'))||null; if(!name&&document.title){name=document.title.replace(/\\s*\\|\\s*Roll20.*$/i,'').trim()||null;} return {id:id,name:name}; } catch(e){ return {id:null,name:null}; } })()`,
      true,
    );
  } catch {
    return { id: null, name: null };
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function saveStoreSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    try {
      await writeFile(storePath(), JSON.stringify({ records: [...sessionLog.values()], actions: actionLog, campaigns: Object.fromEntries(campaignNames), poke5e: detectedPoke5e, pokedex: Object.fromEntries(pokedexCollection), updateSkip, lastRoll20Url, winBounds, pokeHidden: [...pokeHidden], evoAsi: Object.fromEntries(evoAsi), pathChoices: Object.fromEntries(pathChoices) }), "utf8");
    } catch {
      /* best-effort */
    }
  }, 1500);
}

// ---- Durable per-campaign roll archive --------------------------------------------------------
// Roll20's chat buffer evicts old messages, so rolls scroll off and are lost forever. We keep an
// append-only JSON-Lines archive per campaign, capturing every roll we scrape (deduped by message
// id) from the moment you first open a campaign. This is the standardised, durable home for roll
// history — independent of the in-app session view and of roll-history.json (clearing the session
// view never touches the archive).
//
// Location — a conventional per-OS home for the durable roll archive:
//   Windows        %APPDATA%\Conduit\roll-logs   (app.getPath("appData"), the natural spot on Win)
//   macOS / Linux  ~/.conduit/roll-logs          (a hidden dot-dir keeps the home directory tidy)
// On Unix we use a dot-dir under $HOME rather than the Documents folder on purpose: macOS
// Documents/Desktop/Downloads are TCC-protected, where a sandboxed write can fail silently — a
// home-level dot-dir is not, so the archive always just works. It's still easy to find and to back
// up / sync yourself.
const rollLogsDir = () =>
  process.platform === "win32"
    ? join(app.getPath("appData"), "Conduit", "roll-logs")
    : join(app.getPath("home"), ".conduit", "roll-logs");
const archivedIds = new Set<string>(); // roll ids already written to the archive (append dedupe)
type CampaignArchive = { name: string | null; first: string | null; last: string | null; count: number; file: string };
const campaignIndex = new Map<string, CampaignArchive>();

// campaignLogFileName is a pure, unit-tested path-safety helper (electron/archive-path.ts). The
// campaign id is UNTRUSTED (window.campaign_id from a page a hostile game/player can influence);
// campaignLogFileName whitelists it (no separators/dots, length-capped, reserved-name-safe), and
// withinArchive (below) is a belt-and-suspenders containment check on the final path.
const campaignFile = (id: string) => campaignLogFileName(id);
// Defense-in-depth containment check: confirm a target path resolves strictly INSIDE the archive dir
// before writing — so no future change can be tricked into escaping it.
function withinArchive(fullPath: string): boolean {
  const rel = relative(resolve(rollLogsDir()), resolve(fullPath));
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

// ---- Per-campaign notebook -------------------------------------------------------------------
// Free-form notes tied to the Roll20 campaign currently open (window.campaign_id). One JSON file
// per campaign, in the same durable dot-dir family as the roll archive, so notes survive restarts
// and are easy to find / back up. Same untrusted-id sanitising + containment check as the archive.
const notesDir = () =>
  process.platform === "win32"
    ? join(app.getPath("appData"), "Conduit", "notebook")
    : join(app.getPath("home"), ".conduit", "notebook");
function withinNotes(fullPath: string): boolean {
  const rel = relative(resolve(notesDir()), resolve(fullPath));
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

/** Load the existing archive at startup: rebuild the id-dedupe set + per-campaign index. */
async function loadArchive() {
  try {
    await mkdir(rollLogsDir(), { recursive: true });
    for (const f of (await readdir(rollLogsDir())).filter((n) => n.endsWith(".jsonl"))) {
      let text = "";
      try { text = await readFile(join(rollLogsDir(), f), "utf8"); } catch { continue; }
      let count = 0, first: string | null = null, last: string | null = null, cid = f.replace(/\.jsonl$/, "");
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          const r = JSON.parse(line);
          if (r.id) {
            archivedIds.add(r.id);
            // Seed the session store from the durable archive so stats/leaderboards reflect the
            // ENTIRE campaign history — not just the current view, and surviving a Clear + restart.
            // Deduped by id; loadArchive runs after loadStore so the archive is authoritative.
            if (!sessionLog.has(r.id)) sessionLog.set(r.id, r as RollRecord);
          }
          count++;
          if (first == null && r.ts) first = r.ts;
          if (r.ts) last = r.ts;
          if (r.campaign) cid = r.campaign;
        } catch { /* skip a corrupt line, keep the rest */ }
      }
      campaignIndex.set(cid, { name: campaignNames.get(cid) ?? null, first, last, count, file: f });
    }
  } catch { /* first run — no archive yet */ }
}

let archiveIndexTimer: ReturnType<typeof setTimeout> | null = null;
function writeArchiveIndexSoon() {
  if (archiveIndexTimer) return;
  archiveIndexTimer = setTimeout(async () => {
    archiveIndexTimer = null;
    try {
      const campaigns = [...campaignIndex.entries()].map(([id, v]) => ({ id, ...v, name: v.name ?? campaignNames.get(id) ?? null }));
      await writeFile(join(rollLogsDir(), "index.json"), JSON.stringify({ updatedAt: Date.now(), campaigns }, null, 2), "utf8");
    } catch { /* best-effort */ }
  }, 1500);
}

/** Append every not-yet-archived roll to its campaign's JSONL file. Called on each scrape. */
async function appendToArchive(records: RollRecord[]) {
  const fresh = (records || []).filter((r) => r && r.id && !archivedIds.has(r.id));
  if (!fresh.length) return;
  try { await mkdir(rollLogsDir(), { recursive: true }); } catch { /* ignore */ }
  const byCampaign = new Map<string, RollRecord[]>();
  for (const r of fresh) {
    archivedIds.add(r.id); // reserve now so a concurrent scrape can't double-append
    const cid = r.campaign || "unknown";
    const arr = byCampaign.get(cid);
    if (arr) arr.push(r); else byCampaign.set(cid, [r]);
  }
  for (const [cid, recs] of byCampaign) {
    const file = campaignFile(cid);
    const target = join(rollLogsDir(), file);
    if (!withinArchive(target)) { recs.forEach((r) => archivedIds.delete(r.id)); continue; } // never write outside the archive dir
    try {
      // JSON.stringify safely escapes every field (quotes, newlines, control chars), so untrusted
      // scraped content can neither break the one-record-per-line JSONL framing nor inject structure.
      await appendFile(target, recs.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
    } catch {
      recs.forEach((r) => archivedIds.delete(r.id)); // write failed → let a later scrape retry
      continue;
    }
    const prev = campaignIndex.get(cid) ?? { name: null, first: null, last: null, count: 0, file };
    for (const r of recs) { if (prev.first == null && r.ts) prev.first = r.ts; if (r.ts) prev.last = r.ts; }
    prev.count += recs.length;
    prev.name = prev.name ?? campaignNames.get(cid) ?? null;
    prev.file = file;
    campaignIndex.set(cid, prev);
  }
  writeArchiveIndexSoon();
}

/** Merge freshly-scraped records into the persistent store. Returns true if anything changed. */
function mergeRecords(records: RollRecord[]): boolean {
  let changed = false;
  for (const r of records ?? []) {
    if (!r || !r.id) continue;
    const prev = sessionLog.get(r.id);
    // update if new, or if a later scrape filled in a value (e.g. rawD20 once the title rendered)
    if (!prev || JSON.stringify(prev) !== JSON.stringify(r)) { sessionLog.set(r.id, r); changed = true; }
  }
  if (changed) saveStoreSoon();
  return changed;
}

/** Background capture: scrape the Roll20 chat on a timer so rolls are stored BEFORE they scroll
 *  off Roll20's buffer — independent of the renderer's Live-display toggle. */
async function captureLoop() {
  try {
    if (!roll20View) return;
    const records: RollRecord[] = await roll20View.webContents.executeJavaScript(roll20LogExpr(), true);
    mergeRecords(records);
    void appendToArchive(records); // durable per-campaign archive (independent of the session view)
  } catch {
    /* no game open / transient */
  }
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const SHEET_W = 400;

let win: BaseWindow;
let sheetView: WebContentsView;
let roll20View: WebContentsView;
let ddbView: WebContentsView;
let splashView: WebContentsView;
let throwView: WebContentsView; // transparent full-window overlay for the ball-throw animation
let throwActive = false; // true while a throw animation is on screen (keeps the overlay full-window in layout())
let rightMode: "roll20" | "ddb" = "roll20";
let pokedexOpen = false; // Pokédex tab active → sheet pane covers the whole window
let notebookOpen = false; // Notebook tab active → sheet pane covers the whole window (same as dex)
let launched = false; // false until the user picks a source + VTT on the splash screen
let activeSource: "ddb" | "poke5e" | "monster" = "ddb";
let activeVtt: "roll20" = "roll20";

/** Currently loaded character (raw character-service data). Kept in main for roll resolution. */
let current: { data: CharacterData; name: string; id: string; model?: import("../src/engine/types.js").RollModel } | null = null;
// poke5e team context, so switching to a Pokémon doesn't re-fetch the whole trainer.
let poke5eCtx: { readKey: string; trainerId: string; trainerRow: any; team: Map<number, any>; writeKey: string } | null = null;

// poke5e.app doesn't live-update when we write HP/PP through its API, so the pane shows stale values.
// After a write settles, reload the poke5e pane (in the background) so it re-fetches the new state.
// Debounced so a burst of writes triggers a single reload, and only when the pane is on poke5e.app.
let poke5eRefreshTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePoke5ePaneRefresh() {
  if (poke5eRefreshTimer) clearTimeout(poke5eRefreshTimer);
  poke5eRefreshTimer = setTimeout(() => {
    poke5eRefreshTimer = null;
    try {
      if ((ddbView?.webContents?.getURL?.() || "").includes("poke5e.app")) ddbView.webContents.reload();
    } catch { /* pane gone / navigating — ignore */ }
  }, 2500);
}

function layout() {
  const [w, h] = win.getContentSize();
  // Before launch the splash covers the whole window and the panes sit at 0×0 behind it.
  if (splashView) splashView.setBounds(launched ? { x: 0, y: 0, width: 0, height: 0 } : { x: 0, y: 0, width: w, height: h });
  if (!launched) {
    sheetView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    roll20View.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    ddbView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    return;
  }
  // Pokédex tab: the sheet pane covers the FULL window (its list+detail layout wants the room).
  // The right panes keep their desktop-width bounds but sit BEHIND the sheet (z-order), so they're
  // hidden without resizing to 0×0 — which would flip D&D Beyond into its broken mobile layout.
  // Pokédex is a popup: the sheet goes full-window (transparent, so its right half reveals the VTT and
  // the left column keeps the character panel) with a dim scrim + device on top. Notebook is an opaque
  // full-window view. Either way the sheet covers the window; the VTT keeps its normal right-region bounds.
  const fullWidth = pokedexOpen || notebookOpen;
  sheetView.setBounds(fullWidth ? { x: 0, y: 0, width: w, height: h } : { x: 0, y: 0, width: SHEET_W, height: h });
  // BOTH right-pane views keep the full right region at all times — the inactive one sits BEHIND the
  // active one (z-order), invisible but still rendered at desktop width (a 0×0 view flips D&D Beyond
  // into its broken mobile layout).
  const right = { x: SHEET_W, y: 0, width: Math.max(1, w - SHEET_W), height: h };
  roll20View.setBounds(right);
  ddbView.setBounds(right);
  // The throw-animation overlay spans the whole window while a throw is playing, otherwise 0×0 so it
  // never intercepts clicks or paints over the panes.
  if (throwView) throwView.setBounds(throwActive ? { x: 0, y: 0, width: w, height: h } : { x: 0, y: 0, width: 0, height: 0 });
}

/** Bring the active right-pane view to the front (Electron z-order = child add order). */
function raiseRightPane() {
  const active = rightMode === "ddb" ? ddbView : roll20View;
  win.contentView.removeChildView(active);
  win.contentView.addChildView(active);
  win.contentView.removeChildView(sheetView); // keep the sheet on top
  win.contentView.addChildView(sheetView);
}

/** Write the shared session's cookies and site storage (localStorage etc.) to disk now. Set up by
 *  setupPersistentSession; awaited before an update hands over to the installer (see autoUpdate). */
let flushSessionToDisk: () => Promise<void> = async () => {};
/** Set once the session has been flushed for an update install, so before-quit doesn't hold the exit
 *  open: the Windows installer force-closes Conduit ~1.3s after it starts. */
let quittingForUpdate = false;

/** Shared, persistent session for both remote sites. We rewrite incoming Set-Cookie headers so
 *  that pure session cookies (no Expires/Max-Age) get a long Max-Age — Electron only persists
 *  cookies with an expiry to disk, so this is what keeps D&D Beyond and Roll20 logged in across
 *  app restarts. Deletion cookies (which already carry Max-Age/Expires) are left untouched. */
function setupPersistentSession(): string {
  const PARTITION = "persist:main";
  const s = session.fromPartition(PARTITION);
  const THIRTY_DAYS = 60 * 60 * 24 * 30;
  // Electron writes the cookie store to disk lazily, so a login made just before an unclean exit
  // (crash / force-kill) can be lost. Flush shortly after any Set-Cookie (debounced) and again on
  // quit, so Roll20 / D&D Beyond sessions actually survive restarts.
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const flushCookiesSoon = () => {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => { flushTimer = null; s.cookies.flushStore().catch(() => {}); }, 1500);
  };
  // Flush the cookie store to disk BEFORE the process exits — blocking, so a login made moments before
  // quit (or a Set-Cookie still inside the debounce window) can't be lost. Electron would otherwise
  // tear down while the async flush is still in flight. A `flushing` guard + safety timeout make sure
  // the quit always proceeds even if flushStore stalls.
  flushSessionToDisk = async () => {
    try { s.flushStorageData(); } catch { /* best effort */ } // localStorage / site data
    await s.cookies.flushStore().catch(() => {});
  };
  let flushing = false;
  app.on("before-quit", (e) => {
    if (flushing || quittingForUpdate) return; // second pass (after our flush), or already flushed for an update
    flushing = true;
    e.preventDefault();
    const proceed = () => app.quit();
    const guard = setTimeout(proceed, 800); // never hang the quit
    flushSessionToDisk().finally(() => { clearTimeout(guard); proceed(); });
  });
  s.webRequest.onHeadersReceived((details, cb) => {
    const headers = details.responseHeaders ?? {};
    const key = Object.keys(headers).find((k) => k.toLowerCase() === "set-cookie");
    if (key) {
      headers[key] = (headers[key] as string[]).map((c) =>
        /expires=|max-age=/i.test(c) ? c : `${c}; Max-Age=${THIRTY_DAYS}`,
      );
      flushCookiesSoon(); // persist the new/updated cookie to disk within ~1.5s
    }
    cb({ responseHeaders: headers });
  });

  // Google (and some others) refuse OAuth in browsers they flag as embedded. Beyond the UA
  // string, the real tell is User-Agent Client Hints (Sec-CH-UA), which Electron stamps with an
  // "Electron" brand. Rewrite those for Google's auth hosts so the in-app sign-in popup presents
  // as stock Chrome. Scoped to accounts.google.com so nothing else is affected.
  const cleanUa = chromeUA(app.userAgentFallback || "");
  const major = (cleanUa.match(/Chrome\/(\d+)/) || [])[1] || "130";
  const fullVer = (cleanUa.match(/Chrome\/([\d.]+)/) || [])[1] || "130.0.0.0";
  const chShort = `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not?A_Brand";v="99"`;
  const chFull = `"Chromium";v="${fullVer}", "Google Chrome";v="${fullVer}", "Not?A_Brand";v="99.0.0.0"`;
  // Auto-detect poke5e's Supabase anon key + endpoint from the site's OWN API calls. poke5e.app
  // sends the anon key as the `apikey` header on every Supabase request; we read it (observe-only)
  // and hand it to our RPC layer, which otherwise falls back to a baked-in default. This means a
  // rotated key — or even a moved Supabase project — is picked up automatically, no code change.
  s.webRequest.onSendHeaders({ urls: ["*://*.poke5e.app/*", "*://*.supabase.co/*"] }, (details) => {
    try {
      const h = details.requestHeaders || {};
      const apikey = (Object.entries(h).find(([k]) => k.toLowerCase() === "apikey") || [])[1] as string | undefined;
      const url = new URL(details.url).origin;
      if (apikey && setPoke5eCredentials({ url, anonKey: apikey })) {
        detectedPoke5e = getPoke5eCredentials();
        saveStoreSoon();
      }
    } catch {
      /* best-effort — never let sniffing break a request */
    }
  });

  s.webRequest.onBeforeSendHeaders(
    { urls: ["*://accounts.google.com/*", "*://accounts.youtube.com/*"] },
    (details, cb) => {
      const h = details.requestHeaders;
      if (cleanUa) h["User-Agent"] = cleanUa;
      for (const k of Object.keys(h)) {
        const lk = k.toLowerCase();
        if (lk === "sec-ch-ua") h[k] = chShort;
        else if (lk === "sec-ch-ua-full-version-list") h[k] = chFull;
      }
      cb({ requestHeaders: h });
    },
  );
  return PARTITION;
}

/** Navigation hardening for a view: never spawn in-app popups (route real links to the OS
 *  browser), and block navigations to dangerous schemes (javascript:/data:/file:). The local
 *  sheet view is additionally locked to file:// so it can never be navigated away from. */
// Identity-provider hosts whose sign-in popups must stay INSIDE the app (same session) so the
// auth cookie lands in our persistent session — not the system browser. Also covers the sites'
// own auth popups (dndbeyond.com / roll20.net).
function isAuthPopup(url: string): boolean {
  try {
    const h = new URL(url).host.toLowerCase();
    return (
      /(^|\.)accounts\.google\.com$/.test(h) ||
      /(^|\.)appleid\.apple\.com$/.test(h) ||
      /(^|\.)login\.(microsoftonline|live)\.com$/.test(h) ||
      /(^|\.)(facebook|discord|twitch|amazon|apple)\.com$/.test(h) ||
      /(^|\.)twitch\.tv$/.test(h) ||
      /(^|\.)dndbeyond\.com$/.test(h) ||
      /(^|\.)roll20\.net$/.test(h)
    );
  } catch {
    return false;
  }
}

// Strip the "AppName/x.y.z" and "Electron/x.y.z" tokens so the UA reads as stock Chrome — Google
// (and others) block OAuth in browsers they flag as embedded/insecure, and the Electron token is
// the tell. Leaves the correct per-platform Chrome UA otherwise.
function chromeUA(ua: string): string {
  const appToken = new RegExp(" " + app.getName().replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\/[\\d.]+", "i");
  return ua.replace(appToken, "").replace(/ Electron\/[\d.]+/i, "").replace(/\s{2,}/g, " ").trim();
}

function isGoogleAuth(url: string): boolean {
  try { return /(^|\.)accounts\.google\.com$/.test(new URL(url).host.toLowerCase()); } catch { return false; }
}

// Google blocks OAuth inside desktop apps (and defeats UA/client-hint spoofing), so we never let
// the user reach its dead-end "browser may not be secure" page. Instead, steer them to a login
// method that works in-app — email/password or Twitch. One-time; the session then persists.
async function guideToEmailLogin(spawningView: WebContentsView) {
  const toRoll20 = spawningView === roll20View;
  const site = toRoll20 ? "Roll20" : "D&D Beyond";
  const loginUrl = toRoll20 ? "https://app.roll20.net/sessions/new" : "https://www.dndbeyond.com/login";
  const { response } = await dialog.showMessageBox(win, {
    type: "info",
    title: "Google sign-in isn’t supported in apps",
    message: "Google blocks “Sign in with Google” inside desktop apps.",
    detail: `This is Google’s policy for every desktop app, not a bug here. Sign in to ${site} with email & password (or Twitch) instead — those work inside the app, and it’s a one-time thing. Open the ${site} email login now?`,
    buttons: ["Open email login", "Cancel"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) spawningView.webContents.loadURL(loginUrl);
}

// Open an OAuth/sign-in popup as an in-app child window sharing the persistent session, so the
// resulting cookies are visible to the D&D Beyond / Roll20 panes. Closes itself once the flow
// returns to the originating site, then reloads that pane to reflect the new signed-in state.
function openAuthPopup(url: string, spawningView: WebContentsView) {
  // A Google target is doomed — skip the popup entirely and guide to a login method that works.
  if (isGoogleAuth(url)) { void guideToEmailLogin(spawningView); return; }
  const popup = new BrowserWindow({
    width: 520,
    height: 700,
    parent: win,
    title: "Sign in",
    autoHideMenuBar: true,
    // contextIsolation OFF (this popup only) so oauth-preload can patch navigator.userAgentData in
    // the page's own world — the last client-side "embedded browser" tell Google checks. The popup
    // loads only trusted identity providers and exposes no IPC, so it can't reach our app internals.
    webPreferences: {
      partition: "persist:main",
      preload: join(__dirname, "oauth-preload.cjs"),
      sandbox: false,
      contextIsolation: false,
      nodeIntegration: false,
    },
  });
  const ua = chromeUA(popup.webContents.getUserAgent());
  popup.webContents.setUserAgent(ua);
  let sawExternal = false;
  let guided = false;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  const onNav = (u: string) => {
    // The instant the flow touches Google (directly, or via a D&D Beyond → Google redirect), bail
    // out and guide to email login — before the block page ever renders.
    if (!guided && isGoogleAuth(u)) {
      guided = true;
      if (!popup.isDestroyed()) popup.close();
      void guideToEmailLogin(spawningView);
      return;
    }
    let h = "";
    try { h = new URL(u).host.toLowerCase(); } catch { return; }
    const home = /(^|\.)dndbeyond\.com$/.test(h) || /(^|\.)roll20\.net$/.test(h);
    if (!home) {
      sawExternal = true; // at the identity provider — keep the popup open
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
    } else if (sawExternal) {
      // Back on the app's own site: let the OAuth callback finish writing cookies, then close.
      if (closeTimer) clearTimeout(closeTimer);
      closeTimer = setTimeout(() => { if (!popup.isDestroyed()) popup.close(); }, 1500);
    }
  };
  popup.webContents.on("will-redirect", (_e, u) => onNav(u));
  popup.webContents.on("will-navigate", (_e, u) => onNav(u));
  popup.webContents.on("did-navigate", (_e, u) => onNav(u));
  // Nested popups (rare) reuse the same in-app treatment.
  popup.webContents.setWindowOpenHandler(({ url: u }) => {
    if (isAuthPopup(u)) openAuthPopup(u, spawningView);
    else shell.openExternal(u).catch(() => {});
    return { action: "deny" };
  });
  popup.on("closed", () => { if (!guided) spawningView.webContents.reload(); }); // pick up the new session
  popup.loadURL(url, { userAgent: ua });
}

// A controlled, minimal context menu for OUR OWN UI panes (sheet + splash). We deliberately do
// NOT attach this to the remote Roll20/DDB panes — those sites drive their own right-click menus
// (e.g. Roll20's token menu), and a native popup would clash with them. "Inspect Element" is
// exposed ONLY in development builds, so packaged apps can't open DevTools on our renderer.
function installContextMenu(view: WebContentsView) {
  const wc = view.webContents;
  wc.on("context-menu", (_e, params) => {
    const items: MenuItemConstructorOptions[] = [];
    const ef = params.editFlags;

    // Spellcheck fixes first, when right-clicking a misspelled word in an editable field.
    if (params.isEditable && params.misspelledWord && params.dictionarySuggestions.length) {
      for (const s of params.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
      items.push({ type: "separator" });
    }
    if (params.linkURL) {
      items.push(
        { label: "Copy Link", click: () => clipboard.writeText(params.linkURL) },
        { label: "Open Link in Browser", click: () => shell.openExternal(params.linkURL).catch(() => {}) },
        { type: "separator" },
      );
    }
    if (params.isEditable) {
      items.push(
        { label: "Cut", role: "cut", enabled: ef.canCut },
        { label: "Copy", role: "copy", enabled: ef.canCopy },
        { label: "Paste", role: "paste", enabled: ef.canPaste },
        { type: "separator" },
        { label: "Select All", role: "selectAll" },
      );
    } else if (params.selectionText) {
      items.push({ label: "Copy", role: "copy", enabled: ef.canCopy });
    }
    // Dev-only escape hatch — never present in a packaged/production build.
    if (!app.isPackaged) {
      if (items.length) items.push({ type: "separator" });
      items.push({ label: "Inspect Element", click: () => wc.inspectElement(params.x, params.y) });
    }
    if (!items.length) return; // nothing actionable → show no menu at all
    Menu.buildFromTemplate(items).popup({ window: win });
  });
}

function hardenView(view: WebContentsView, opts: { externalLinks?: boolean; lockToFile?: boolean; ownUi?: boolean }) {
  const wc = view.webContents;
  if (opts.ownUi) installContextMenu(view); // controlled menu on our panes only
  wc.setWindowOpenHandler(({ url }) => {
    // Sign-in popups stay in-app (shared session); other links open in the system browser.
    if (!opts.lockToFile && isAuthPopup(url)) { openAuthPopup(url, view); return { action: "deny" }; }
    if (opts.externalLinks && /^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });
  wc.on("will-navigate", (e, url) => {
    if (opts.lockToFile) { if (!url.startsWith("file://")) e.preventDefault(); return; }
    let proto = "";
    try { proto = new URL(url).protocol; } catch { e.preventDefault(); return; }
    if (proto !== "http:" && proto !== "https:") e.preventDefault(); // block javascript:/data:/file:/...
  });
}

function createWindow() {
  // Reopen at the last size/position when it still lands on a connected display (a disconnected monitor
  // would otherwise strand the window off-screen); otherwise the default, centered. Enforce a floor so
  // the right pane can't be squeezed to nothing.
  const onScreen = (b: { x: number; y: number; width: number; height: number }) => {
    try {
      return screen.getAllDisplays().some((d) => {
        const a = d.workArea;
        return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y;
      });
    } catch { return false; }
  };
  const restored = winBounds && onScreen(winBounds) ? winBounds : null;
  win = new BaseWindow({
    ...(restored ?? { width: 1500, height: 950 }),
    minWidth: 900, minHeight: 600,
    title: `Conduit v${app.getVersion()}`,
  });
  // Remember size/position as the user changes it (debounced through saveStoreSoon).
  const rememberBounds = () => { try { if (!win.isMinimized()) { winBounds = win.getBounds(); saveStoreSoon(); } } catch { /* ignore */ } };
  win.on("resize", rememberBounds);
  win.on("move", rememberBounds);
  // Packaged builds carry the Conduit icon via electron-builder; an unpackaged `electron .` run shows
  // the default Electron icon, so set the dock icon by hand in dev (macOS) from build/icon.png.
  if (!app.isPackaged && process.platform === "darwin") {
    try { app.dock?.setIcon(join(__dirname, "..", "build", "icon.png")); } catch { /* dev cosmetic only */ }
  }

  const partition = setupPersistentSession();
  // Remote panes: explicit hardening (don't rely on Electron defaults) — sandboxed, isolated,
  // no Node, web security on, and NO preload, so a compromised remote page can't reach our IPC.
  const remotePrefs = { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true };
  roll20View = new WebContentsView({ webPreferences: remotePrefs });
  ddbView = new WebContentsView({ webPreferences: remotePrefs });
  sheetView = new WebContentsView({
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true, // the preload uses only contextBridge/ipcRenderer, which work sandboxed
    },
  });
  hardenView(roll20View, { externalLinks: true });
  hardenView(ddbView, { externalLinks: true });
  hardenView(sheetView, { externalLinks: true, lockToFile: true, ownUi: true });
  // Remember the Roll20 page across restarts: save the last real app.roll20.net URL it navigates to
  // (top-level + in-page/SPA), so the next launch reopens that game/editor instead of the home page.
  const rememberRoll20 = (url: string) => { if (isRestorableRoll20(url)) { lastRoll20Url = url; saveStoreSoon(); } };
  roll20View.webContents.on("did-navigate", (_e, url) => rememberRoll20(url));
  roll20View.webContents.on("did-navigate-in-page", (_e, url, isMainFrame) => { if (isMainFrame) rememberRoll20(url); });
  // The sheet view composites with alpha so the Pokédex can float as a transparent popup OVER the
  // VTT. Normally the page paints an opaque body, so this is invisible; only the dex-overlay state
  // makes the body transparent and lets the Roll20 pane (expanded full-window in layout()) show through.
  sheetView.setBackgroundColor("#00000000");

  // The inactive pane is sized 0×0 (see layout()); Chromium would otherwise throttle its
  // timers/React re-render when hidden, making slot write-backs to the background DDB pane
  // flaky. Keep both live panes running at full speed.
  roll20View.webContents.setBackgroundThrottling(false);
  ddbView.webContents.setBackgroundThrottling(false);

  // Splash: a full-window chooser (character source | VTT) shown before the panes.
  splashView = new WebContentsView({
    webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  hardenView(splashView, { externalLinks: true, lockToFile: true, ownUi: true });

  // Throw-animation overlay: a transparent view that composites OVER every pane (incl. the VTT) while a
  // ball is thrown, then shrinks to 0×0. Same alpha trick as the sheet so the panes show through.
  throwView = new WebContentsView({
    webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  hardenView(throwView, { lockToFile: true, ownUi: true });
  throwView.setBackgroundColor("#00000000");
  throwView.setBounds({ x: 0, y: 0, width: 0, height: 0 }); // 0×0 until a throw plays (never intercept clicks, incl. over the splash)
  throwView.webContents.setBackgroundThrottling(false); // keep the animation smooth when unfocused

  win.contentView.addChildView(ddbView); // bottom of the right stack
  win.contentView.addChildView(roll20View); // active by default (rightMode = 'roll20')
  win.contentView.addChildView(sheetView); // left pane
  win.contentView.addChildView(splashView); // on top until the user launches
  win.contentView.addChildView(throwView); // top-most; 0×0 until a throw plays
  layout();
  win.on("resize", layout);

  // The VTT can warm up behind the splash; the character-source pane and the sheet UI load at
  // launch (they depend on whether you picked D&D Beyond or poke5e).
  // Reopen the last Roll20 page from a previous session (the game/editor the user was in); otherwise
  // the logged-in "My Games" home. Cookies (restored above) keep the login.
  roll20View.webContents.loadURL(lastRoll20Url && isRestorableRoll20(lastRoll20Url) ? lastRoll20Url : ROLL20_HOME);
  splashView.webContents.loadFile(join(__dirname, "splash.html"));
  throwView.webContents.loadFile(join(__dirname, "throw-overlay.html"));

  // Continuously capture rolls into the persistent store so nothing is lost past Roll20's buffer.
  setInterval(captureLoop, 25000);
}

/** The splash's "Enter the table" button: record the chosen source/VTT, load the source pane,
 *  then reveal the three-pane layout. */
ipcMain.handle("launch-app", (_e, config: { source: string; vtt: string }) => {
  activeSource = config?.source === "poke5e" ? "poke5e" : config?.source === "monster" ? "monster" : "ddb";
  // (Roll20 is the only VTT for now; activeVtt stays "roll20".)
  const paneUrl =
    activeSource === "poke5e" ? "https://poke5e.app/" : activeSource === "monster" ? "https://open5e.com/" : "https://www.dndbeyond.com/";
  ddbView.webContents.loadURL(paneUrl);
  // Load the sheet UI now that the source is known, so its init reads the right config.
  sheetView.webContents.loadFile(join(__dirname, "sheet.html"));
  launched = true;
  win.contentView.removeChildView(splashView); // reveal the panes
  layout();
  raiseRightPane();
  return { ok: true };
});

/** Let the sheet renderer learn which source/VTT the user chose on the splash. */
ipcMain.handle("get-config", () => ({ source: activeSource, vtt: activeVtt }));

/** Return to the splash to pick a different character source / VTT. */
ipcMain.handle("show-splash", () => {
  launched = false;
  win.contentView.addChildView(splashView); // back on top of the panes
  splashView.webContents.reload(); // fresh selection
  layout();
  return { ok: true };
});

/** Monster/NPC search + load via the free Open5e API (read-only; HP tracked locally). */
ipcMain.handle("search-monsters", async (_e, query: string) => {
  try {
    return { ok: true, results: await searchMonsters(query) };
  } catch (err) {
    return { ok: false, error: String(err), results: [] };
  }
});
/** D&D Beyond monster search + load (your owned Monster Manual etc.; SRD when not signed in). */
ipcMain.handle("search-ddb-monsters", async (_e, query: string) => {
  try {
    const token = await mintDdbToken();
    return { ok: true, results: await searchDdbMonsters(token, query) };
  } catch (err) {
    return { ok: false, error: String(err), results: [] };
  }
});
ipcMain.handle("load-ddb-monster", async (_e, id: string) => {
  try {
    const token = await mintDdbToken();
    const m = await fetchDdbMonster(token, id);
    if (!m) return { ok: false, error: "Monster not found" };
    const { model, hp, weapons, ac } = ddbMonsterToCharacter(m);
    current = { data: {} as CharacterData, name: model.name, id, model };
    return {
      ok: true, model, hp, weapons, spellcasting: null, spellSlots: [], hitDice: null,
      inventory: [], conditions: [], defenses: { resist: [], immune: [], vulnerable: [] }, writable: false, ac,
    };
  } catch (err) {
    return { ok: false, error: "Couldn't reach D&D Beyond monsters: " + String(err) };
  }
});

ipcMain.handle("load-monster", async (_e, slug: string) => {
  try {
    const m = await fetchMonster(slug);
    if (!m) return { ok: false, error: "Monster not found" };
    const { model, hp, weapons } = monsterToCharacter(m);
    current = { data: {} as CharacterData, name: model.name, id: slug, model };
    return {
      ok: true,
      model,
      hp,
      weapons,
      spellcasting: null,
      spellSlots: [],
      hitDice: null,
      inventory: [],
      conditions: [],
      defenses: { resist: [], immune: [], vulnerable: [] },
      writable: false, // monsters never write back — HP is a local session value
      ac: typeof (m as any).armor_class === "number" ? (m as any).armor_class : undefined,
    };
  } catch (err) {
    return { ok: false, error: "Couldn't reach Open5e: " + String(err) };
  }
});

/** Load a poke5e trainer from a pasted share link or read key. Read-only; no auth needed. */
/** Auto-discover the user's poke5e trainers from the poke5e pane's own localStorage (the site
 *  keeps a comma-separated list of read keys under "trainers"), so they get a picker instead of
 *  pasting a link — like the D&D Beyond character list. */
// Reload the poke5e web pane (right side) so its own trainer list re-renders — e.g. after a trainer
// is deleted elsewhere. Awaits the page load (with a safety timeout) so a follow-up list read is fresh.
ipcMain.handle("poke5e-reload-pane", async () => {
  try {
    const wc = ddbView?.webContents;
    if (!wc || !(wc.getURL?.() || "").includes("poke5e.app")) return { ok: false };
    await new Promise<void>((resolve) => {
      const done = () => { try { wc.off("did-finish-load", done); } catch { /* ignore */ } resolve(); };
      wc.once("did-finish-load", done);
      wc.reload();
      setTimeout(done, 6000); // don't hang if the load stalls
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

ipcMain.handle("list-poke5e-trainers", async (_e, extraKeys: string[] = []) => {
  try {
    const raw: string = await ddbView.webContents
      .executeJavaScript(`(function(){try{return localStorage.getItem("trainers")||"";}catch(e){return "";}})()`, true)
      .catch(() => "");
    // Union of poke5e's own local list and any keys the app itself has remembered.
    const keys = [...new Set([...String(raw).split(","), ...(extraKeys ?? [])].map((s) => s.trim()).filter(Boolean))];
    if (!keys.length) return { ok: true, trainers: [] as any[] };
    const trainers: { readKey: string; name: string; level: number }[] = [];
    for (const key of keys.slice(0, 40)) {
      const row = await fetchTrainer(key).catch(() => null);
      if (row) trainers.push({ readKey: key, name: row.name || "Trainer", level: Number(row.level) || 0 });
    }
    return { ok: true, trainers };
  } catch (err) {
    return { ok: false, trainers: [], error: String(err) };
  }
});

/** GM view: every remembered trainer WITH its team and write-access, for the grouped roster
 *  switcher. poke5e has no campaign concept, so "the GM's party" is just the union of trainers the
 *  user has loaded/opened (poke5e's own list + the app's remembered keys). */
ipcMain.handle("poke5e-gm-roster", async (_e, extraKeys: string[] = []) => {
  try {
    const raw: string = await ddbView.webContents
      .executeJavaScript(`(function(){try{return localStorage.getItem("trainers")||"";}catch(e){return "";}})()`, true)
      .catch(() => "");
    const keys = [...new Set([...String(raw).split(","), ...(extraKeys ?? [])].map((s) => s.trim()).filter(Boolean))].slice(0, 40);
    const trainers: any[] = [];
    for (const key of keys) {
      const row = await fetchTrainer(key).catch(() => null);
      if (!row) continue;
      const [team, wk] = await Promise.all([
        fetchPokemon((row as any).id).catch(() => []),
        ddbView.webContents
          .executeJavaScript(`(function(){try{return localStorage.getItem("write:"+${JSON.stringify(key)})||"";}catch(e){return "";}})()`, true)
          .catch(() => ""),
      ]);
      trainers.push({
        readKey: key,
        name: (row as any).name || "Trainer",
        writable: !!wk,
        team: (Array.isArray(team) ? team : []).map((p: any) => ({
          id: p.id,
          name: (p.nickname && String(p.nickname).trim()) || p.species || "Pokémon",
        })),
      });
    }
    return { ok: true, trainers };
  } catch (err) {
    return { ok: false, trainers: [], error: String(err) };
  }
});

/** Write HP back to poke5e (trainer or the active Pokémon) via a full-row upsert with the write key. */
ipcMain.handle("poke5e-set-hp", async (_e, curHp: number, maxHp: number) => {
  if (!poke5eCtx?.writeKey || !current) return { ok: false, error: "This trainer is read-only (no write key)" };
  try {
    if (String(current.id).startsWith("pmon:")) {
      const pid = Number(String(current.id).slice(5));
      const pk = poke5eCtx.team.get(pid);
      if (!pk) return { ok: false, error: "Pokémon not loaded" };
      const ok = await updatePokemonHp(poke5eCtx.writeKey, pk, curHp, maxHp);
      if (ok) { pk.hp_cur = curHp; pk.hp_max = maxHp; schedulePoke5ePaneRefresh(); }
      return ok ? { ok: true } : { ok: false, error: "poke5e rejected the write (check your write key)" };
    }
    const ok = await updateTrainerHp(poke5eCtx.writeKey, poke5eCtx.trainerRow, curHp, maxHp);
    if (ok) { poke5eCtx.trainerRow.hp_cur = curHp; poke5eCtx.trainerRow.hp_max = maxHp; schedulePoke5ePaneRefresh(); }
    return ok ? { ok: true } : { ok: false, error: "poke5e rejected the write (check your write key)" };
  } catch (err) {
    return { ok: false, error: "Couldn't reach poke5e: " + String(err) };
  }
});

/** Set the trainer's money (₽) on poke5e (full-row update_trainer; needs write key). Money is a
 *  trainer-level field, so this always targets the trainer row (never a Pokémon). */
ipcMain.handle("poke5e-set-money", async (_e, money: number) => {
  if (!poke5eCtx?.writeKey) return { ok: false, error: "This trainer is read-only (no write key)" };
  const amount = Math.max(0, Math.round(Number(money) || 0));
  try {
    const ok = await updateTrainerMoney(poke5eCtx.writeKey, poke5eCtx.trainerRow, amount);
    if (ok) { poke5eCtx.trainerRow.money = amount; schedulePoke5ePaneRefresh(); }
    return ok ? { ok: true, money: amount } : { ok: false, error: "poke5e rejected the write (check your write key)" };
  } catch (err) {
    return { ok: false, error: "Couldn't reach poke5e: " + String(err) };
  }
});

/** Write a Pokémon move's remaining PP back to poke5e (targeted update_move; needs write key). */
ipcMain.handle("poke5e-set-pp", async (_e, learnedId: number, moveId: string, ppCur: number, ppMax: number, notes?: string) => {
  if (!poke5eCtx?.writeKey) return { ok: false, error: "read-only" };
  try {
    // Pass the move's existing notes through — update_move upserts notes too, so omitting them would blank the field.
    const ok = await updateMovePp(poke5eCtx.writeKey, learnedId, moveId, ppCur, ppMax, notes ?? "");
    if (ok) schedulePoke5ePaneRefresh();
    return ok ? { ok: true } : { ok: false, error: "poke5e rejected the PP write" };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/** Surface the loaded trainer's own poke5e keys so the user can back them up (the write key is a
 *  secret only cached in the poke5e pane's localStorage; there's no way to regenerate it if lost). */
ipcMain.handle("poke5e-keys", async () => {
  if (!poke5eCtx) return { ok: false, error: "Load a trainer first" };
  return {
    ok: true,
    name: poke5eCtx.trainerRow?.name || "Trainer",
    readKey: poke5eCtx.readKey,
    writeKey: poke5eCtx.writeKey || "", // empty = trainer was loaded read-only (no write key cached)
  };
});

// The rules edition the reader picked in poke5e (its localStorage "rules-version", default 2024 — sets the
// "default" STAB) and the move data its sheet shows (2018 unless the "Preview Updated Moves" toggle is
// on). Read from the poke5e pane; remembered for when that pane is on another site.
let poke5eEditionsSeen: { rules: Poke5eEdition; moves: Poke5eEdition } = { rules: "2024", moves: "2018" };
async function poke5eEditions(): Promise<{ rules: Poke5eEdition; moves: Poke5eEdition }> {
  const wc = ddbView?.webContents;
  if (!wc || !(wc.getURL?.() || "").includes("poke5e.app")) return poke5eEditionsSeen;
  const raw: string = await wc
    .executeJavaScript(`(function(){try{return JSON.stringify([localStorage.getItem("rules-version"),localStorage.getItem("feature-toggle::PreviewUpdatedMoves")]);}catch(e){return "[]";}})()`, true)
    .catch(() => "[]");
  let rv: unknown = null, preview: unknown = null;
  try { [rv, preview] = JSON.parse(raw); } catch { /* keep the defaults */ }
  const rules: Poke5eEdition = rv === "2018" ? "2018" : "2024";
  poke5eEditionsSeen = { rules, moves: preview != null ? rules : "2018" };
  return poke5eEditionsSeen;
}

/** A Features entry on a Pokémon listing what its trainer's path does to it (and what it can't apply). */
function pokemonPathSummary(pathName: string, m: PokemonPathMods): { name: string; description: string } | null {
  const sg = (n: number) => (n >= 0 ? `+${n}` : `${n}`);
  const bits = [
    ...m.attack.map((x) => `${sg(x.value)} to attack rolls (${x.label})`),
    ...m.damage.map((x) => `${sg(x.value)} to damage (${x.label})`),
    ...m.stab.map((x) => `${sg(x.value)} STAB (${x.label})`),
    ...(m.stabAnyMove ? [`STAB on any damaging move (${m.stabAnyMove})`] : []),
    ...m.skillAll.map((x) => `${sg(x.value)} to skill checks (${x.label})`),
    ...(m.skillUnproficient ? [`${sg(m.skillUnproficient.value)} to skills it isn't proficient in (${m.skillUnproficient.label})`] : []),
    ...m.saveAll.map((x) => `${sg(x.value)} to saving throws (${x.label})`),
    ...m.saveProf.map((x) => `proficient in ${x.ability} saves (${x.label})`),
    ...m.abilities.map((x) => `${sg(x.value)} ${x.ability.toUpperCase()} (${x.label})`),
    ...(m.speed ? [`${sg(m.speed.value)} ft speed (${m.speed.label})`] : []),
    ...m.resist.map((x) => `resists ${x.type} (${x.label})`),
    ...(m.moveAdvantageTypes ? [`advantage on ${m.moveAdvantageTypes.types.join("/")} moves (${m.moveAdvantageTypes.label})`] : []),
    ...m.feats.map((x) => `has the ${x} feat today (Skill Switch)`),
  ];
  if (!bits.length && !m.notes.length) return null;
  const head = pathName ? `Trainer path — ${pathName}` : "Trainer";
  return { name: head, description: [bits.length ? `Applied: ${bits.join("; ")}.` : "", ...m.notes].filter(Boolean).join(" ") };
}

/** The Path panel's data for the loaded trainer: resource, actions, choices and healing rules. */
function pathPanel(edition: Poke5eEdition) {
  const row = poke5eCtx?.trainerRow;
  if (!row || !pathDef(row.path_name, edition)) return null;
  const choices = pathChoices.get(poke5eCtx!.readKey) ?? {};
  const team = [...poke5eCtx!.team.values()].map((p: any) => ({ id: Number(p.id), name: (p.nickname && String(p.nickname).trim()) || String(p.species || "Pokémon") }));
  return {
    name: pathDef(row.path_name, edition)!.name,
    edition,
    resource: pathResource(row, edition),
    actions: pathActions(row, edition, choices),
    choiceFields: pathChoiceFields(row, edition, choices, team),
    choices,
    healing: pathHealing(row, edition, choices),
    tmTwice: tmUsesTwice(row, edition, choices),
    catchBonus: trainerPathMods(row, edition, choices).catchBonus,
    // Ranger 2024: Capture Styler's +10, and Poké Assist's advantage on Pokémon sharing a type with the partner.
    captureStyler: edition === "2024" && activeFeatures(row, edition, choices).has("Ranger|5"),
    evolutionExpert: activeFeatures(row, edition, choices).has("Researcher|9"), // 2 evolution points may buy a feat
    assistTypes: edition === "2024" && activeFeatures(row, edition, choices).has("Ranger|15") && choices.partnerPokemonId != null
      ? pokemonTypes(poke5eCtx!.team.get(Number(choices.partnerPokemonId)) ?? {}) : [],
    trainerKey: poke5eCtx!.readKey,
    writable: !!poke5eCtx!.writeKey,
    // The trainer's own checks a path action rolls (Analyst, Gotta Catch 'Em All, Field Medic), so they
    // roll right from a Pokémon's sheet too.
    trainerName: row.name || "Trainer",
    trainerSkills: (({ skills }) => ({ investigation: skills.investigation.mod, "animal-handling": skills["animal-handling"].mod, medicine: skills.medicine.mod }))(trainerToRollModel(row, edition, choices).model),
  };
}

/** Write the path resource count back to poke5e (full-row update_trainer overriding _path_resource). */
async function setPathResource(value: number): Promise<{ ok: boolean; value?: number; error?: string }> {
  if (!poke5eCtx?.writeKey || !poke5eCtx.trainerRow) return { ok: false, error: "This trainer is read-only (no write key)" };
  const v = Math.max(0, Math.round(value));
  try {
    const ok = await levelUpTrainerRow(poke5eCtx.writeKey, poke5eCtx.trainerRow, { _path_resource: v });
    if (!ok) return { ok: false, error: "poke5e rejected the write (check your write key)" };
    poke5eCtx.trainerRow.path_resource = v;
    schedulePoke5ePaneRefresh();
    return { ok: true, value: v };
  } catch (err) {
    return { ok: false, error: "Couldn't reach poke5e: " + String(err) };
  }
}
// Spend (positive) or give back (negative) uses of the path resource; refuses to go below zero.
ipcMain.handle("poke5e-path-spend", async (_e, n: number) => {
  const { rules } = await poke5eEditions();
  const res = poke5eCtx?.trainerRow ? pathResource(poke5eCtx.trainerRow, rules) : null;
  if (!res) return { ok: false, error: "This trainer's path has no resource to spend yet" };
  const next = res.current - Math.round(Number(n) || 0);
  if (next < 0) return { ok: false, error: `Not enough ${res.name} — ${res.current} left` };
  const r = await setPathResource(Math.min(next, Math.max(res.max, res.current)));
  return r.ok ? { ...r, max: res.max, name: res.name } : r;
});
// The rest of a trainer's long rest, after HP: hit dice back to full and the path resource refilled
// (poke5e's TrainerResting.Long — RestoreHitDice + RestorePathResource), in one update_trainer write.
ipcMain.handle("poke5e-trainer-rest", async () => {
  if (!poke5eCtx?.writeKey || !poke5eCtx.trainerRow) return { ok: false, error: "This trainer is read-only (no write key)" };
  const row = poke5eCtx.trainerRow;
  const { rules } = await poke5eEditions();
  const overrides: Record<string, unknown> = {};
  const hdMax = Number(row.hit_dice_max) || 0;
  if (hdMax && (Number(row.hit_dice_cur) || 0) < hdMax) overrides._hit_dice_cur = hdMax;
  const res = restedResource(row, rules);
  if (res != null && res !== Number(row.path_resource)) overrides._path_resource = res;
  if (!Object.keys(overrides).length) return { ok: true, hitDice: false, resource: res };
  try {
    const ok = await levelUpTrainerRow(poke5eCtx.writeKey, row, overrides);
    if (!ok) return { ok: false, error: "poke5e rejected the write (check your write key)" };
    if (overrides._hit_dice_cur != null) row.hit_dice_cur = overrides._hit_dice_cur;
    if (overrides._path_resource != null) row.path_resource = overrides._path_resource;
    schedulePoke5ePaneRefresh();
    return { ok: true, hitDice: overrides._hit_dice_cur != null, resource: res };
  } catch (err) {
    return { ok: false, error: "Couldn't reach poke5e: " + String(err) };
  }
});
ipcMain.handle("poke5e-path-choices-set", (_e, choices: PathChoices) => {
  if (!poke5eCtx?.readKey) return { ok: false, error: "Load your trainer first" };
  const clean: PathChoices = {};
  for (const [k, v] of Object.entries(choices || {})) if (v !== "" && v != null) (clean as any)[k] = k === "partnerPokemonId" ? Number(v) : k === "statsOnPoke5e" ? !!v : v;
  pathChoices.set(poke5eCtx.readKey, clean);
  saveStoreSoon();
  return { ok: true };
});

/** Load one of the trainer's Pokémon (from the cached team) with its moves as rollable "spells". */
ipcMain.handle("load-poke5e-pokemon", async (_e, pokemonId: number) => {
  if (!poke5eCtx) return { ok: false, error: "Load your trainer first" };
  const pk = poke5eCtx.team.get(Number(pokemonId));
  if (!pk) return { ok: false, error: "Pokémon not found on this trainer" };
  try {
    const editions = await poke5eEditions();
    const [moveset, moves, abilities, pfeats, heldItems] = await Promise.all([
      fetchMoveset(Number(pokemonId)),
      movesMap(editions.moves),
      resolveAbilities(pk),
      fetchPokemonFeats(Number(pokemonId)),
      fetchHeldItems(Number(pokemonId)).catch(() => []),
    ]);
    // The trainer's path: what it does to this Pokémon (Ace Trainer's +1, Type Master's STAB …).
    const choices = pathChoices.get(poke5eCtx.readKey) ?? {};
    const partner = choices.partnerPokemonId != null ? poke5eCtx.team.get(Number(choices.partnerPokemonId)) : null;
    const pathMods = poke5eCtx.trainerRow
      ? pokemonPathMods(poke5eCtx.trainerRow, editions.rules, choices, { id: Number(pk.id), types: pokemonTypes(pk), bondLevel: Number(pk.bond_level) || 0, level: Number(pk.level) || 1 }, partner ? pokemonTypes(partner) : [])
      : undefined;
    const featNames = [...(Array.isArray(pfeats) ? pfeats : []).map((f: any) => f.name).filter(Boolean), ...(pathMods?.feats ?? [])];
    // Speed + evolution live on the SPECIES (pokemon.json), not the pokémon row — look them up.
    const dex = await ensurePokedex().catch(() => [] as DexEntry[]);
    const speciesEntry = dex.find((e) => e.id === String(pk.species));
    const { model, hp, spellcasting } = pokemonToCharacter(pk, moveset, moves, featNames, speciesEntry?.speedModes ?? [], speciesEntry?.name ?? "", specCounts(poke5eCtx.trainerRow), editions.rules, pathMods);
    // 2018 rules: one initiative roll covers the trainer and their Pokémon, using the TRAINER's bonus
    // (/rules/combat). 2024: each Pokémon rolls its own, with its own bonus (its DEX — the default).
    if (editions.rules === "2018" && poke5eCtx.trainerRow) model.initiative = trainerToRollModel(poke5eCtx.trainerRow, editions.rules, choices).model.initiative;
    current = { data: {} as CharacterData, name: model.name, id: `pmon:${pokemonId}`, model };
    // A Pokémon's "feats" section = its passive abilities (Blaze, …) plus any Pokémon feats.
    const pathEntry = pathMods && poke5eCtx.trainerRow ? pokemonPathSummary(poke5eCtx.trainerRow.path_name, pathMods) : null;
    const feats = [...abilities, ...pfeats, ...(pathEntry ? [pathEntry] : [])];
    // Pokémon-wide passives (resist/immunity/AC/form/…) surfaced as live, condition-lit reminders,
    // plus the type its trainer's Type Master path makes it resist.
    const passives = [...passiveAbilityEffects(abilityIds(pk)), ...(pathMods?.resist ?? []).map((r) => ({ ability: r.label, cond: "always", effect: `resistance to ${r.type}` }))];
    // Evolution targets (write-key gated). Gate on level + gender (hard, stored); other conditions
    // (item/time/friendship/…) are shown as labels for the table to adjudicate. Each target carries
    // the evolved form's AC, hit die, and types. HP carries over on evolution (poke5e accumulates HP
    // per level; a bigger die only affects the NEXT level-up), so we don't recompute it here — the
    // wizard defaults Max HP to the current value with an optional roll/avg for a coincident level-up.
    const level = Number(pk.level) || 1;
    const pkGender = String(pk.gender || "").toLowerCase();
    const evolveTargets = (poke5eCtx.writeKey ? speciesEntry?.evoTargets ?? [] : [])
      .filter((t) => t.level == null || level >= t.level)
      .filter((t) => !t.gender || !pkGender || t.gender === pkGender)
      .map((t) => {
        const te = dex.find((e) => e.id === t.id);
        return { ...t, ac: te?.ac ?? null, hitDie: te?.hitDice ?? null, types: te?.types ?? [] };
      });
    return {
      ok: true, model, hp, weapons: [], spellcasting, spellSlots: [], hitDice: null,
      inventory: [], conditions: [], defenses: { resist: [], immune: [], vulnerable: [] }, writable: !!poke5eCtx.writeKey,
      ac: typeof pk.ac === "number" ? pk.ac : undefined,
      feats, passives,
      poke: { ...pokemonMeta(pk), species: speciesEntry?.name || pk.species || "", sprite: speciesEntry?.art || speciesEntry?.sprite || "" }, // proper-cased name + species art (for the printable sheet)
      trainerName: poke5eCtx.trainerRow?.name || "", // the owning trainer — a real Roll20 speaker for rolls
      heldItems, // this Pokémon's held items (its own per-Pokémon list, distinct from the trainer bag)
      teamCount: poke5eCtx.team.size, // # of Pokémon on this trainer (gates the "whole team" rest option)
      evolveTargets,
      evolveFrom: { ac: typeof pk.ac === "number" ? pk.ac : null, hitDie: speciesEntry?.hitDice ?? null, hpMax: Number(pk.hp_max) || null },
      asiPending: evoAsiStatus(String(pokemonId), pk, dex),
      path: pathPanel(editions.rules),
      rulesEdition: editions.rules, // poke5e's rules edition (2018 Loyalty vs 2024 Bond wording)
      // The scores as stored on poke5e, before any path increase — what the evolve dialog writes back from.
      storedScores: { STR: Number(pk.strength) || 10, DEX: Number(pk.dexterity) || 10, CON: Number(pk.constitution) || 10, INT: Number(pk.intelligence) || 10, WIS: Number(pk.wisdom) || 10, CHA: Number(pk.charisma) || 10 },
    };
  } catch (err) {
    return { ok: false, error: "Couldn't load Pokémon: " + String(err) };
  }
});

ipcMain.handle("load-poke5e", async (_e, input: string) => {
  const key = extractReadKey(input);
  if (!key) return { ok: false, error: "Paste your poke5e share link or read key" };
  try {
    const row = await fetchTrainer(key);
    if (!row) return { ok: false, error: "No trainer found for that link/key — check it and try again" };
    const { rules } = await poke5eEditions(); // specializations and paths differ between the 2018 and 2024 rules
    const choices = pathChoices.get(key) ?? {};
    const { model, hp } = trainerToRollModel(row, rules, choices);
    current = { data: {} as CharacterData, name: model.name, id: key, model };
    const [inventory, trainerFeats, team] = await Promise.all([
      buildInventory(key).catch(() => []),
      fetchTrainerFeats(key).catch(() => []),
      fetchPokemon((row as any).id).catch(() => []),
    ]);
    // Surface the trainer's Path + Specialisation(s) (read off the trainer row) ahead of their feats.
    const feats = [...trainerExtras(row, rules, choices), ...trainerFeats];
    // The write key poke5e stores locally ("write:<readKey>") — presence = we can save back.
    const writeKey: string = await ddbView.webContents
      .executeJavaScript(`(function(){try{return localStorage.getItem("write:"+${JSON.stringify(key)})||"";}catch(e){return "";}})()`, true)
      .catch(() => "");
    // Cache the team + trainer row so switching / write-back doesn't re-fetch the whole trainer.
    poke5eCtx = { readKey: key, trainerId: (row as any).id, trainerRow: row, team: new Map(team.map((p: any) => [p.id, p])), writeKey };
    // Roster: the Trainer plus each Pokémon, as switchable chips (like GM-mode).
    const roster = [
      { ref: key, name: model.name, mine: true },
      ...team.map((p: any) => ({ ref: `pmon:${p.id}`, name: (p.nickname && String(p.nickname).trim()) || p.species || "Pokémon", mine: true })),
    ];
    return {
      ok: true,
      model,
      hp,
      weapons: [],
      spellcasting: null,
      spellSlots: [],
      hitDice: null,
      inventory,
      conditions: [],
      defenses: { resist: [], immune: [], vulnerable: [] },
      writable: !!writeKey, // read/write if we hold this trainer's write key, else read-only
      ac: typeof (row as any).ac === "number" ? (row as any).ac : undefined,
      money: trainerMoney(row), // ₽ shown/edited in the Inventory section (syncs via update_trainer)
      readKey: key, // resolved key, so the app can remember it for the auto-load picker
      feats,
      roster,
      teamCount: poke5eCtx.team.size, // # of Pokémon on this trainer (gates the "whole team" rest option)
      path: pathPanel(rules),
    };
  } catch (err) {
    return { ok: false, error: "Couldn't reach poke5e: " + String(err) };
  }
});

// ---- IPC: character loading + rolling --------------------------------------

// Always-prepared spells (Oath / Domain spells, 2024 class spells) live outside the character JSON —
// fetch them per class and subclass and fold them in. Game data, so cached for the session; a failed
// or slow lookup just leaves those spells out rather than holding up the load.
const alwaysPreparedCache = new Map<string, any[]>();
async function withAlwaysPrepared(data: CharacterData): Promise<CharacterData> {
  const byClass = new Map<number, any[]>();
  await Promise.all(alwaysPreparedRequests(data).map(async ({ classEntryId, defId, level }) => {
    const key = `${defId}@${level}`;
    let spells = alwaysPreparedCache.get(key);
    if (!spells) {
      try {
        const res = await fetch(alwaysPreparedUrl(defId, level), { signal: AbortSignal.timeout(5000) });
        const json: any = res.ok ? await res.json() : null;
        if (!json?.success || !Array.isArray(json.data)) return;
        spells = json.data as any[];
        alwaysPreparedCache.set(key, spells);
      } catch { return; }
    }
    byClass.set(classEntryId, [...(byClass.get(classEntryId) ?? []), ...spells]);
  }));
  return byClass.size ? mergeAlwaysPrepared(data, byClass) : data;
}

ipcMain.handle("load-character", async (_e, id: string) => {
  try {
    const cleanId = String(id).trim().match(/\d+/)?.[0];
    if (!cleanId) return { ok: false, error: "Enter a numeric character ID" };

    let data: CharacterData | null = null;
    // Prefer the authenticated DDB pane — this works for PRIVATE characters too (the plain,
    // unauthenticated endpoint 403s on private sheets even for the owner).
    try {
      const authed: any = await ddbView.webContents.executeJavaScript(ddbFetchCharExpr(cleanId), true);
      if (authed?.ok && authed.data) data = authed.data as CharacterData;
    } catch { /* DDB pane not ready — fall back below */ }
    // Fallback: the public unauthenticated endpoint (public characters, or DDB not signed in).
    if (!data) {
      const res = await fetch(`https://character-service.dndbeyond.com/character/v5/character/${cleanId}`);
      if (res.ok) {
        const json: any = await res.json();
        if (json?.success && json?.data) data = json.data as CharacterData;
      }
    }
    if (!data) {
      return { ok: false, error: "Couldn't load this character. If it's private, open the D&D Beyond pane and make sure you're signed in, then try again." };
    }
    // Point the embedded DDB sheet at this character so slot writes hit the right sheet.
    ddbView.webContents.loadURL(`https://www.dndbeyond.com/characters/${cleanId}`);
    data = await withAlwaysPrepared(data);
    const character = buildCharacter(data);
    current = { data, name: data.name, id: cleanId, model: character.model };
    // Writable only if the signed-in user OWNS this character; a public/other's sheet loads
    // read-only (play with it, track HP locally, but never write back).
    const uid = await ddbUserId();
    const ownerId = (data as any).userId;
    const writable = !!uid && ownerId != null && String(ownerId) === uid;
    // The character sheet carries its whole campaign roster — expose it for GM-mode's switcher.
    const camp = (data as any).campaign;
    const campaign = camp
      ? {
          id: camp.id,
          name: camp.name,
          dmUserId: camp.dmUserId,
          characters: (camp.characters ?? []).map((c: any) => ({
            characterId: c.characterId,
            characterName: c.characterName,
            avatarUrl: c.avatarUrl,
            userId: c.userId,
            privacyType: c.privacyType,
          })),
        }
      : null;
    return { ok: true, model: character.model, weapons: character.weapons, spellcasting: character.spellcasting, spellSlots: character.spellSlots, hitDice: character.hitDice, inventory: character.inventory, hp: character.hp, conditions: character.conditions, defenses: character.defenses, writable, campaign, userId: uid, currencies: ddbCurrencies(data) };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

ipcMain.handle("list-toggles", async (_e, request: RollRequest) => {
  if (!current || !(current.data as { stats?: unknown }).stats) return []; // non-DDB sources have no rule toggles
  return availableToggles(current.data, request).map((r) => ({ id: r.id, name: r.name }));
});

// ---- Never post a blank card ---------------------------------------------------------------------
// A message naming a roll template the game's character sheet doesn't define renders EMPTY in Roll20
// (or not at all), and some sheets restyle even the built-in `default` card. So every card message is
// read back after posting. If the new chat message is empty — or none appears — it is re-posted one
// step plainer: a D&D sheet card (`simple` / `atkdmg`) on `default` (and that game is remembered as
// default-only), then a `default` card as plain chat text, which always shows. It only acts on an
// empty message seen twice, or on no message at all, so a card that rendered is never duplicated.
// Posts are serialized so one check can't mistake another post's message for its own.
const TEMPLATE_RE = /&\{template:[^}]+\}/;
const SHEET_TEMPLATE_RE = /&\{template:(?:simple|atkdmg)\}/;
const CHAT_MARK_JS = `(function(){var ms=document.querySelectorAll('#textchat .content .message');for(var i=0;i<ms.length;i++)ms[i].setAttribute('data-conduit-seen','1');return ms.length;})()`;
const CHAT_CHECK_JS = `(function(){var key=String(window.campaign_id||(window.Campaign&&window.Campaign.id)||'');var ms=document.querySelectorAll('#textchat .content .message:not([data-conduit-seen])');var blank=0;for(var i=0;i<ms.length;i++){var c=ms[i].cloneNode(true);var junk=c.querySelectorAll('.by,.tstamp,.avatar,.spacer,.flyout');for(var j=0;j<junk.length;j++)junk[j].remove();if(!(c.textContent||'').trim()&&!c.querySelector('.inlinerollresult,img'))blank++;}return{key:key,count:ms.length,blank:blank};})()`;
let chatChain: Promise<unknown> = Promise.resolve();

/** The injector's errors are DOM-level ("no #textchat-input"); say what the player can do about it. */
function friendlySendError(err?: string): string {
  if (!err || /textchat|textarea|button/i.test(err)) return "open a Roll20 game first";
  return err;
}

/** Post `command` to the Roll20 chat (as `speakingAs`). A card is verified as above: a sheet card is
 *  re-posted as `fallback()` and then as plain text, a `default` card as plain text, if it didn't
 *  render. Resolves to the injector's result (+ fellBack when a plainer version was posted). */
function postToChat(command: string, speakingAs: string | undefined, fallback: () => string): Promise<any> {
  const run = async () => {
    if (!roll20View) return { ok: false, error: friendlySendError() };
    const send = (cmd: string) => roll20View.webContents.executeJavaScript(buildSendExpression(cmd, speakingAs), true).catch((err) => ({ ok: false, error: String(err) }));
    const check = (): Promise<{ key: string; count: number; blank: number } | null> => roll20View.webContents.executeJavaScript(CHAT_CHECK_JS, true).catch(() => null);
    // Send one message and watch for it: rendered = a new message with content appeared.
    const post = async (cmd: string) => {
      await roll20View.webContents.executeJavaScript(CHAT_MARK_JS, true).catch(() => 0);
      const injected: any = await send(cmd);
      if (!injected?.ok) return { injected, rendered: true, key: "" }; // not sent at all — nothing to fall back from
      let state: { key: string; count: number; blank: number } | null = null;
      for (let waited = 0; waited < 3000; waited += 200) {
        await sleep(200);
        state = await check();
        if (state && state.count > state.blank) return { injected, rendered: true, key: state.key };
        if (state && state.blank > 0) {
          await sleep(600); // give a slow render one more chance before deciding it's blank
          state = await check();
          if (state && state.count > state.blank) return { injected, rendered: true, key: state.key };
          break;
        }
      }
      return { injected, rendered: false, key: state?.key ?? "" };
    };
    // `delivery` tells the sheet how it arrived: "card" as sent, "default" re-sent on the plain card,
    // "plain" re-sent as text, or "unconfirmed" — sent, but no new chat message was seen.
    const done = (r: { injected: any; rendered: boolean }, delivery: string, fellBack = delivery !== "card") =>
      r.injected?.ok ? { ...r.injected, fellBack, delivery: r.rendered ? delivery : "unconfirmed" } : { ...r.injected, error: friendlySendError(r.injected?.error) };
    let r = await post(command);
    if (r.rendered || !TEMPLATE_RE.test(command)) return done(r, "card");
    let last = command;
    if (SHEET_TEMPLATE_RE.test(command)) {
      // This game can't show the D&D card — post it on `default`.
      if (r.key) sheetStyleCache = { key: r.key, style: "default" };
      last = fallback();
      r = await post(last);
      if (r.rendered) return done(r, "default");
    }
    // Not even the `default` card showed: post the same thing as plain text.
    const plain = toPlainText(last);
    if (!plain) return done(r, "default");
    return done(await post(plain), "plain", true);
  };
  const p = chatChain.then(run, run);
  chatChain = p.catch(() => {});
  return p;
}

ipcMain.handle("roll", async (_e, request: RollRequest, enabledToggleIds: string[]) => {
  if (!current) return { ok: false, error: "No character loaded" };
  const { command, request: merged } = rollFrom(current.data, request, enabledToggleIds ?? [], current.model);
  const cur = current;
  const injected: any = await postToChat(command, merged.speakingAs, () =>
    rollFrom(cur.data, { ...request, templateStyle: "default" }, enabledToggleIds ?? [], cur.model).command);
  // Only record the action once it actually reached Roll20 — don't log rolls that never sent.
  if (injected?.ok) {
    actionLog.push({ at: Date.now(), character: merged.speakingAs, name: request.key ?? request.kind, command });
    saveStoreSoon();
  }
  return { ok: injected?.ok === true, command, injected };
});

// ---- IPC: D&D Beyond slot sync (drives the real sheet, writes back to DDB) --------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ddbExec(method: "ensureSpellsTab" | "read" | "spend" | "restore" | "restoreAll" | "loggedIn", arg?: number) {
  return ddbView.webContents.executeJavaScript(ddbSlotsExpr(method, arg), true);
}

/** Ensure the DDB Spells tab is rendered (its slot managers exist), retrying briefly. */
async function ensureSlots(): Promise<boolean> {
  for (let i = 0; i < 8; i++) {
    const ready = await ddbExec("ensureSpellsTab").catch(() => false);
    if (ready) return true;
    await sleep(500);
  }
  return false;
}

/** Read the current used-slot count for a level (or 0 if that level isn't present). */
function usedAt(slots: any[], level: number): number {
  const s = (slots || []).find((x: any) => x.level === level);
  return s ? s.used : 0;
}

/** Poll read() up to `tries`×`waitMs` until `done(slots)` holds, then return the last read.
 *  A background DDB pane can lag its React re-render, so we can't trust a single fixed sleep. */
async function pollRead(done: (slots: any[]) => boolean, tries = 5, waitMs = 400): Promise<any[]> {
  let slots = await ddbExec("read").catch(() => []);
  for (let i = 0; i < tries && !done(slots); i++) {
    await sleep(waitMs);
    slots = await ddbExec("read").catch(() => []);
  }
  return slots;
}

// ---- Authenticated D&D Beyond requests from the MAIN process ---------------------------------
// Uses net.request with the shared session's cookies + the short-lived cobalt→JWT. This is
// decoupled from the ddbView page state, so it never breaks when that pane reloads/navigates
// (unlike executeJavaScript-in-the-pane writes) and it works for PRIVATE characters too.

/** The signed-in D&D Beyond user id (from the cobalt→JWT's nameidentifier claim), or null. */
async function ddbUserId(): Promise<string | null> {
  const token = await mintDdbToken();
  if (!token) return null;
  try {
    const p = JSON.parse(Buffer.from(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    const uid = p["http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier"] || p.sub;
    return uid ? String(uid) : null;
  } catch {
    return null;
  }
}

function mintDdbToken(): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (t: string | null) => { if (!done) { done = true; resolve(t); } };
    try {
      const req = net.request({ method: "POST", url: "https://auth-service.dndbeyond.com/v1/cobalt-token", session: session.fromPartition("persist:main"), useSessionCookies: true });
      let body = "";
      req.on("response", (r) => { r.on("data", (c) => (body += c.toString())); r.on("end", () => { try { finish(JSON.parse(body).token || null); } catch { finish(null); } }); });
      req.on("error", () => finish(null));
      setTimeout(() => finish(null), 6000);
      req.end();
    } catch { finish(null); }
  });
}

function ddbApiRequest(method: string, url: string, token: string, body?: unknown): Promise<{ ok: boolean; status: number; json: any; error?: string }> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: { ok: boolean; status: number; json: any; error?: string }) => { if (!done) { done = true; resolve(v); } };
    try {
      const req = net.request({ method, url, session: session.fromPartition("persist:main"), useSessionCookies: true });
      req.setHeader("Authorization", "Bearer " + token);
      if (body !== undefined) req.setHeader("Content-Type", "application/json");
      let buf = "";
      req.on("response", (r) => {
        r.on("data", (c) => (buf += c.toString()));
        r.on("end", () => { let j: any = null; try { j = JSON.parse(buf); } catch { /* non-JSON */ } finish({ ok: r.statusCode! >= 200 && r.statusCode! < 300 && (j?.success ?? true), status: r.statusCode!, json: j }); });
      });
      req.on("error", (e) => finish({ ok: false, status: 0, json: null, error: String(e) }));
      setTimeout(() => finish({ ok: false, status: 0, json: null, error: "timeout" }), 8000);
      if (body !== undefined) req.write(JSON.stringify(body));
      req.end();
    } catch (e) { finish({ ok: false, status: 0, json: null, error: String(e) }); }
  });
}

ipcMain.handle("set-right-pane", (_e, mode: "roll20" | "ddb") => {
  rightMode = mode === "ddb" ? "ddb" : "roll20";
  layout();
  raiseRightPane();
  return { mode: rightMode };
});

ipcMain.handle("ddb-status", async () => {
  const loggedIn = await ddbExec("loggedIn").catch(() => false);
  return { loggedIn: !!loggedIn };
});

/** Reliable "signed in to D&D Beyond?" check. Runs in the MAIN process against the shared
 *  session's cookies (net.request + useSessionCookies), so it does NOT depend on the DDB pane
 *  having finished navigating/rendering — a slow character load can't make it miss or hang. */
ipcMain.handle("ddb-auth", async () => {
  return new Promise<{ authed: boolean }>((resolve) => {
    let done = false;
    const finish = (authed: boolean) => { if (!done) { done = true; resolve({ authed }); } };
    try {
      const req = net.request({
        method: "POST",
        url: "https://auth-service.dndbeyond.com/v1/cobalt-token",
        session: session.fromPartition("persist:main"),
        useSessionCookies: true,
      });
      let body = "";
      req.on("response", (r) => {
        r.on("data", (c) => (body += c.toString()));
        r.on("end", () => {
          try { finish(r.statusCode === 200 && !!JSON.parse(body).token); }
          catch { finish(r.statusCode === 200); }
        });
      });
      req.on("error", () => finish(false));
      setTimeout(() => finish(false), 6000); // never hang the chip
      req.end();
    } catch {
      finish(false);
    }
  });
});

ipcMain.handle("ddb-sync", async () => {
  const ok = await ensureSlots();
  if (!ok) return { ok: false, slots: [] };
  const slots = await ddbExec("read").catch(() => []);
  return { ok: true, slots };
});

// Gentle read-only poll — does NOT click tabs; returns [] if the spell managers aren't
// currently rendered (e.g. user navigated the DDB pane elsewhere), so it never disrupts.
ipcMain.handle("ddb-peek", async () => {
  const slots = await ddbExec("read").catch(() => []);
  return { slots };
});

ipcMain.handle("ddb-spend", async (_e, level: number) => {
  if (!(await ensureSlots())) return { ok: false, error: "DDB sheet not ready — open the D&D Beyond pane and sign in" };
  const before = await ddbExec("read").catch(() => []);
  const prevUsed = usedAt(before, level);
  const res = await ddbExec("spend", level).catch((e) => ({ ok: false, error: String(e) }));
  // Only wait for a change when we actually clicked a slot; otherwise a single read is enough.
  const slots = res && (res as any).ok
    ? await pollRead((s) => usedAt(s, level) > prevUsed)
    : await ddbExec("read").catch(() => []);
  return { ...res, slots };
});

ipcMain.handle("ddb-restore", async (_e, level: number) => {
  if (!(await ensureSlots())) return { ok: false, error: "DDB sheet not ready" };
  const before = await ddbExec("read").catch(() => []);
  const prevUsed = usedAt(before, level);
  const res = await ddbExec("restore", level).catch((e) => ({ ok: false, error: String(e) }));
  const slots = res && (res as any).ok
    ? await pollRead((s) => usedAt(s, level) < prevUsed)
    : await ddbExec("read").catch(() => []);
  return { ...res, slots };
});

ipcMain.handle("ddb-restore-all", async () => {
  if (!(await ensureSlots())) return { ok: false, slots: [] };
  await ddbExec("restoreAll").catch(() => ({}));
  // Restore-all clears every used slot; wait until the re-render shows them all free.
  const slots = await pollRead((s) => (s || []).every((x: any) => x.used === 0));
  return { ok: true, slots };
});

// ---- IPC: D&D Beyond hit-dice / short rest (Short Rest sidebar; stage -> commit) ----------

async function ddbHd(method: DdbHitDiceMethod, a1?: number | string | boolean | null, a2?: number) {
  return ddbView.webContents.executeJavaScript(ddbHitDiceExpr(method, a1, a2), true);
}

/** Ensure the Short Rest sidebar (its hit-dice pane) is rendered, retrying briefly. */
async function ensureShortRest(): Promise<boolean> {
  for (let i = 0; i < 10; i++) {
    const open = await ddbHd("open").catch(() => false);
    if (open) return true;
    await sleep(400);
  }
  return false;
}

/** Read hit-dice pools from the Short Rest pane (opens it if needed). */
ipcMain.handle("ddb-hd-read", async () => {
  if (!(await ensureShortRest())) return { ok: false, pools: [] };
  const pools = await ddbHd("read").catch(() => []);
  return { ok: true, pools };
});

/** Stage `count` spent dice in a class's row (any class if omitted) WITHOUT committing — for previewing. */
ipcMain.handle("ddb-hd-stage", async (_e, count: number, cls?: string) => {
  if (!(await ensureShortRest())) return { ok: false, error: "Short Rest pane not ready — open the D&D Beyond pane and sign in" };
  const res = await ddbHd("stage", cls ?? null, count).catch((e) => ({ ok: false, error: String(e) }));
  const pools = await ddbHd("read").catch(() => []);
  return { ...res, pools };
});

/** Revert any staged spend (no server change). */
ipcMain.handle("ddb-hd-reset", async () => {
  const res = await ddbHd("reset").catch((e) => ({ ok: false, error: String(e) }));
  const pools = await ddbHd("read").catch(() => []);
  return { ...res, pools };
});

/** Per-class hitDiceUsed as D&D Beyond's server has it (authenticated read through the DDB pane).
 *  The Short Rest pane shows staged dice as ticked too, so only the server can confirm a commit. */
async function serverHitDiceUsed(): Promise<Record<string, number> | null> {
  if (!current?.id) return null;
  const r: any = await ddbView.webContents.executeJavaScript(ddbFetchCharExpr(current.id), true).catch(() => null);
  if (!r?.ok || !r.data?.classes) return null;
  const out: Record<string, number> = {};
  for (const c of r.data.classes) out[String(c.definition?.name ?? "").toLowerCase()] = c.hitDiceUsed ?? 0;
  return out;
}

/** Full short-rest driver: open -> stage each class's spent dice -> commit. Commits with DDB's
 *  "Automatically apply healing" OFF — the sheet already rolled every Hit Point Die in Roll20 and
 *  applied that exact result, so DDB must only record the spent dice, not roll and heal again. The
 *  user's setting is restored afterwards. A real, user-initiated mutation of the live sheet — only
 *  ever runs on an explicit click. */
ipcMain.handle("ddb-short-rest", async (_e, spends: { cls: string; count: number }[]) => {
  if (!(await ensureShortRest())) return { ok: false, error: "Short Rest pane not ready — open the D&D Beyond pane and sign in" };
  const before = (spends ?? []).some((x) => x.count > 0) ? await serverHitDiceUsed() : null;
  for (const { cls, count } of spends ?? []) {
    if (!(count > 0)) continue;
    const staged = await ddbHd("stage", cls, count).catch((e) => ({ ok: false, error: String(e) }));
    if (!staged || !(staged as any).ok) {
      await ddbHd("reset").catch(() => ({}));
      return { ok: false, error: `could only stage ${(staged as any)?.staged ?? 0}/${count} ${cls} hit dice` };
    }
  }
  const autoHealWas = await ddbHd("autoHeal").catch(() => null);
  if (autoHealWas === true && (await ddbHd("setAutoHeal", false).catch(() => null)) !== false) {
    await ddbHd("reset").catch(() => ({}));
    return { ok: false, error: "couldn't switch off D&D Beyond's automatic hit-die healing — nothing was committed" };
  }
  const res: any = await ddbHd("commit").catch((e) => ({ ok: false, error: String(e) }));
  await sleep(700);
  // Re-open (if it closed) to restore the user's setting and report the persisted state.
  let pools: any[] = [];
  let autoHealRestored = true;
  if (await ensureShortRest()) {
    if (autoHealWas === true) autoHealRestored = (await ddbHd("setAutoHeal", true).catch(() => null)) === true;
    pools = await ddbHd("read").catch(() => []);
  } else if (autoHealWas === true) autoHealRestored = false;
  // Confirm the spent dice actually stuck on the server: each class's hitDiceUsed must have risen.
  if (res?.ok && before) {
    const after = await serverHitDiceUsed();
    const missing = (spends ?? []).filter(({ cls, count }) => count > 0 && (after?.[cls.toLowerCase()] ?? 0) < (before[cls.toLowerCase()] ?? 0) + count);
    if (!after || missing.length) {
      return { ok: false, error: `D&D Beyond didn't record the spent ${missing.map((m) => m.cls).join(" / ") || "Hit"} dice — check its Short Rest pane`, pools, autoHealRestored };
    }
  }
  return { ...res, pools, autoHealRestored };
});

/** Long rest on D&D Beyond: open its Long Rest pane and press "Take Long Rest", which applies the
 *  sheet's own rules (5.5e: all Hit Dice back; 5e: half), HP, slots, Pact Magic, limited-use features
 *  and exhaustion. The sheet re-loads the character afterwards to pick all of that up. */
ipcMain.handle("ddb-long-rest", async () => {
  let open = false;
  for (let i = 0; i < 10 && !open; i++) {
    open = !!(await ddbHd("openLong").catch(() => false));
    if (!open) await sleep(400);
  }
  if (!open) return { ok: false, error: "Long Rest pane not ready — open the D&D Beyond pane and sign in" };
  const res = await ddbHd("commitLong").catch((e) => ({ ok: false, error: String(e) }));
  await sleep(1200); // let DDB persist before the sheet re-reads the character
  return res;
});

// ---- IPC: inventory (quantity write-back via DDB's own API; add/search via native UI) ----

/** Set one inventory row's quantity on D&D Beyond (drives the real endpoint the sheet uses),
 *  then CONFIRM the write landed by re-reading the row from character-service — so a write can
 *  never silently no-op (e.g. a stale row id). Returns the server-confirmed quantity. */
ipcMain.handle("ddb-item-set-qty", async (_e, id: number, quantity: number) => {
  if (!current) return { ok: false, error: "No character loaded" };
  const q = Math.max(0, Math.floor(quantity));
  const res: any = await ddbView.webContents
    .executeJavaScript(ddbInventoryExpr("setQuantity", Number(current.id), id, q), true)
    .catch((err) => ({ ok: false, error: String(err) }));
  if (!res || !res.ok) return res;
  // Verify against the source of truth (character-service reflects writes immediately, uncached).
  try {
    const r = await fetch(`https://character-service.dndbeyond.com/character/v5/character/${current.id}`);
    const j: any = await r.json();
    const row = (j?.data?.inventory ?? []).find((x: any) => x.id === id);
    if (j?.data) current = { ...current, data: j.data as CharacterData };
    if (!row) return { ok: false, stale: true, error: "Item not on D&D Beyond anymore — re-syncing" };
    if (row.quantity !== q) return { ok: false, error: `D&D Beyond kept quantity at ${row.quantity}`, quantity: row.quantity };
    scheduleDdbReload(); // the embedded DDB sheet's React view won't reflect an API write until it re-fetches
    return { ok: true, quantity: row.quantity, confirmed: true };
  } catch {
    scheduleDdbReload();
    return res; // driver said ok; couldn't double-check — trust the 200
  }
});

// A direct character-service write updates DDB's server but not the open sheet's in-memory
// React state, so the embedded DDB pane shows stale quantities until it re-fetches. Reload it
// (debounced, so a burst of ± clicks triggers a single reload) to keep the pane in sync.
let ddbReloadTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleDdbReload() {
  if (ddbReloadTimer) clearTimeout(ddbReloadTimer);
  ddbReloadTimer = setTimeout(() => {
    ddbReloadTimer = null;
    if (current) ddbView.webContents.reload();
  }, 1500);
}

/** List the logged-in user's own D&D Beyond characters (for the picker). Read-only.
 *  Runs entirely in the MAIN process against the shared session's cookies (the same
 *  proven path as HP/condition writes), so it does NOT depend on the DDB pane having
 *  navigated to a dndbeyond.com page — which is why it was failing after loading a
 *  character sheet or on a fresh machine. */
ipcMain.handle("list-characters", async () => {
  try {
    const token = await mintDdbToken();
    if (!token) return { ok: false, error: "Not signed in to D&D Beyond", characters: [] };
    // Derive the user id from the cobalt→JWT's nameidentifier claim.
    let uid: string | undefined;
    try {
      const payload = JSON.parse(
        Buffer.from(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"),
      );
      uid = payload["http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier"] || payload.sub;
    } catch { /* malformed token */ }
    if (!uid) return { ok: false, error: "Could not determine your D&D Beyond user id", characters: [] };
    const r = await ddbApiRequest(
      "GET",
      `https://character-service.dndbeyond.com/character/v5/characters/list?userId=${encodeURIComponent(String(uid))}`,
      token,
    );
    if (!r.ok) return { ok: false, error: `Character list HTTP ${r.status}`, characters: [] };
    const characters = ((r.json?.data?.characters ?? []) as any[])
      .map((c) => ({
        id: c.id,
        name: c.name || "Character " + c.id,
        level: c.level || 0,
        classDescription: c.classDescription || "",
        raceName: c.raceName || "",
        campaignName: c.campaignName || "",
        lastModified: c.lastModifiedDate || "",
      }))
      .sort((a, b) => String(b.lastModified).localeCompare(String(a.lastModified)));
    return { ok: true, characters };
  } catch (err) {
    return { ok: false, error: String(err), characters: [] };
  }
});

/** Sign out: wipe the shared session (cookies + storage + cache) so the next launch
 *  behaves like a fresh install. Reloads both panes back to their signed-out landing
 *  pages. Handy for testing the first-run experience without a clean profile. */
ipcMain.handle("logout", async () => {
  try {
    const s = session.fromPartition("persist:main");
    await s.clearStorageData(); // cookies, localStorage, IndexedDB, service workers, cache…
    await s.clearCache();
    current = null;
    lastRoll20Url = null; saveStoreSoon(); // forget the remembered Roll20 page too
    roll20View?.webContents.loadURL(ROLL20_HOME);
    ddbView?.webContents.loadURL("https://www.dndbeyond.com/");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/** Re-fetch the character and recompute the inventory (reflects DDB-side add/edit/use). */
ipcMain.handle("inventory-refresh", async () => {
  if (!current) return { ok: false, items: [] };
  try {
    const res = await fetch(`https://character-service.dndbeyond.com/character/v5/character/${current.id}`);
    if (!res.ok) return { ok: false, items: [], error: `HTTP ${res.status}` };
    const json: any = await res.json();
    if (!json?.data) return { ok: false, items: [] };
    current = { ...current, data: json.data as CharacterData };
    return { ok: true, items: buildCharacter(json.data as CharacterData).inventory };
  } catch (err) {
    return { ok: false, items: [], error: String(err) };
  }
});

/** Set HP on D&D Beyond (damage taken + temp), then confirm against character-service and
 *  refresh the embedded sheet so its view isn't stale (same pattern as inventory quantity). */
ipcMain.handle("ddb-set-hp", async (_e, removed: number, temp: number) => {
  if (!current) return { ok: false, error: "No character loaded" };
  const r = Math.max(0, Math.floor(removed));
  const t = Math.max(0, Math.floor(temp));
  const token = await mintDdbToken();
  if (!token) return { ok: false, error: "Not signed in to D&D Beyond" };
  const res = await ddbApiRequest(
    "PUT",
    "https://character-service.dndbeyond.com/character/v5/life/hp/damage-taken",
    token,
    { characterId: Number(current.id), removedHitPoints: r, temporaryHitPoints: t },
  );
  if (!res.ok) return { ok: false, error: res.json?.message || res.error || `HTTP ${res.status}` };
  // Confirm against the source of truth (authenticated — works for private characters too).
  const confirmed = await ddbApiRequest("GET", `https://character-service.dndbeyond.com/character/v5/character/${current.id}`, token);
  if (confirmed.ok && confirmed.json?.data) current = { ...current, data: confirmed.json.data as CharacterData };
  scheduleDdbReload(); // refresh the VISUAL pane only — the write path above no longer needs it
  return {
    ok: true,
    removed: confirmed.json?.data?.removedHitPoints ?? r,
    temp: confirmed.json?.data?.temporaryHitPoints ?? t,
  };
});

/** A character's five coin counts (cp/sp/ep/gp/pp), defaulted to 0, from a character-service row. */
function ddbCurrencies(data: any): { cp: number; sp: number; ep: number; gp: number; pp: number } {
  const c = data?.currencies || {};
  return { cp: Number(c.cp) || 0, sp: Number(c.sp) || 0, ep: Number(c.ep) || 0, gp: Number(c.gp) || 0, pp: Number(c.pp) || 0 };
}

const DDB_CHARACTER_ENTITY_TYPE = 1581111423; // DDB's entity-type id for a character (currency destination)
type CoinKey = "cp" | "sp" | "ep" | "gp" | "pp";
const COIN_KEYS: CoinKey[] = ["cp", "sp", "ep", "gp", "pp"];

/** Change a character's currency on D&D Beyond via its coin-TRANSACTION endpoint (the exact call the
 *  sheet's own currency control makes): PUT …/inventory/currency/transaction with per-coin DELTAS
 *  (positive = add, negative = remove) deposited to the character entity. The renderer sends either
 *  `add` (deltas, for the ± adjuster) or `set` (absolute targets, for the direct-edit fields); we read
 *  the character's CURRENT coins fresh so a "set" (and the never-go-negative clamp) is exact even if
 *  the amount drifted on DDB meanwhile, then confirm against a re-GET. */
ipcMain.handle("ddb-currency", async (_e, op: { set?: Partial<Record<CoinKey, number>>; add?: Partial<Record<CoinKey, number>> }) => {
  if (!current) return { ok: false, error: "No character loaded" };
  const token = await mintDdbToken();
  if (!token) return { ok: false, error: "Not signed in to D&D Beyond" };
  const cid = Number(current.id);
  // Fresh current coins (authenticated — works for private sheets) so deltas are exact.
  const got0 = await ddbApiRequest("GET", `https://character-service.dndbeyond.com/character/v5/character/${cid}`, token);
  if (!got0.ok) return { ok: false, error: got0.json?.message || got0.error || `Couldn't read current currency (HTTP ${got0.status})` };
  const cur = ddbCurrencies(got0.json?.data);
  if (got0.json?.data) current = { ...current, data: got0.json.data as CharacterData };
  // Build the per-coin delta from `add` (relative) and/or `set` (absolute → target − current), and the
  // balance we EXPECT afterwards (so a timed-out-but-applied write can be recognised, not re-applied).
  const body: Record<string, number> = { characterId: cid, destinationEntityId: cid, destinationEntityTypeId: DDB_CHARACTER_ENTITY_TYPE };
  const expected: Record<CoinKey, number> = { ...cur };
  let any = false;
  for (const k of COIN_KEYS) {
    let d = 0;
    if (op?.add && typeof op.add[k] === "number") d += Math.trunc(op.add[k]!);
    if (op?.set && typeof op.set[k] === "number") d += Math.max(0, Math.trunc(op.set[k]!)) - cur[k];
    if (cur[k] + d < 0) d = -cur[k]; // never drive a coin below zero
    if (d !== 0) { body[k] = d; expected[k] = cur[k] + d; any = true; }
  }
  if (!any) return { ok: true, currencies: cur }; // nothing to change
  const res = await ddbApiRequest("PUT", "https://character-service.dndbeyond.com/character/v5/inventory/currency/transaction", token, body);
  // ALWAYS re-read the true balance. The adjuster sends a non-idempotent DELTA and ddbApiRequest's
  // timeout doesn't abort the request, so a slow PUT can land server-side while reporting failure —
  // re-reading lets us (a) never show a stale balance under a success message, and (b) recognise a
  // timed-out-but-applied write so the user isn't told to retry (which would double-apply the delta).
  const coinsEq = (a: Record<CoinKey, number>, b: Record<CoinKey, number>) => COIN_KEYS.every((k) => a[k] === b[k]);
  const got = await ddbApiRequest("GET", `https://character-service.dndbeyond.com/character/v5/character/${cid}`, token);
  if (got.ok && got.json?.data) {
    current = { ...current, data: got.json.data as CharacterData };
    const now = ddbCurrencies(got.json.data);
    scheduleDdbReload();
    if (res.ok || coinsEq(now, expected)) return { ok: true, currencies: now }; // landed (even if the PUT timed out)
    return { ok: false, error: res.json?.message || res.error || `D&D Beyond rejected the currency update (HTTP ${res.status})`, currencies: now };
  }
  // Couldn't re-read to confirm: trust a PUT that reported success (show the expected balance), but
  // never claim a save we couldn't verify.
  scheduleDdbReload();
  if (res.ok) return { ok: true, currencies: expected };
  return { ok: false, error: res.error || res.json?.message || "Couldn't reach D&D Beyond to confirm the currency change — try again." };
});

/** Add/remove a condition on D&D Beyond (PUT to apply, DELETE to clear — the exact calls the
 *  sheet's condition toggles make), authenticated from the main process. */
ipcMain.handle("ddb-set-condition", async (_e, id: number, active: boolean, level: number | null) => {
  if (!current) return { ok: false, error: "No character loaded" };
  const token = await mintDdbToken();
  if (!token) return { ok: false, error: "Not signed in to D&D Beyond" };
  const cid = Number(current.id);
  const url = "https://character-service.dndbeyond.com/character/v5/condition";
  const totalHp = (current.data as any)?.overrideHitPoints ?? undefined;
  const res = active
    ? await ddbApiRequest("PUT", url, token, { characterId: cid, id, level: level ?? null, totalHp })
    : await ddbApiRequest("DELETE", url, token, { characterId: cid, id });
  if (!res.ok) return { ok: false, error: res.json?.message || res.error || `HTTP ${res.status}` };
  scheduleDdbReload();
  return { ok: true };
});

/** Push HP to the matching Roll20 token's HP bar (by name). Only writes tokens you may edit;
 *  a linked bar (driven by a sheet attribute) is reported so the UI can say so. */
ipcMain.handle("r20-token-hp", async (_e, name: string, current: number, max: number, temp?: number) => {
  try {
    return await roll20View.webContents.executeJavaScript(r20TokenExpr("setHp", name, current, max, temp ?? null), true);
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/** The token the GM currently has selected on the Roll20 map (for binding HP to one specific NPC). */
ipcMain.handle("r20-selected-token", async () => {
  try {
    return await roll20View.webContents.executeJavaScript(r20TokenExpr("selected"), true);
  } catch (err) {
    return { ok: false, reason: String(err) };
  }
});

/** All object-layer tokens on the active Roll20 page, for the "bind HP to token" picker. */
ipcMain.handle("r20-list-tokens", async () => {
  try {
    return await roll20View.webContents.executeJavaScript(r20TokenExpr("list"), true);
  } catch (err) {
    return { ok: false, tokens: [], error: String(err) };
  }
});

/** Write HP to ONE token by id (used after the GM binds to a selected token). */
ipcMain.handle("r20-token-hp-by-id", async (_e, id: string, current: number, max: number, temp?: number) => {
  try {
    return await roll20View.webContents.executeJavaScript(r20TokenExpr("setHpById", id, current, max, temp ?? null), true);
  } catch (err) {
    return { ok: false, reason: String(err) };
  }
});

/** Rename ONE Roll20 token (by id) AND the character it represents — used to push poke5e's name
 *  (the source of truth for character info) into Roll20 so the token, its character, and the chat
 *  speaker all match the sheet. Only affects objects the trainer controls (enforced in the page). */
ipcMain.handle("r20-token-rename", async (_e, id: string, name: string) => {
  try {
    return await roll20View.webContents.executeJavaScript(r20TokenExpr("renameById", id, name), true);
  } catch (err) {
    return { ok: false, reason: String(err) };
  }
});

/** Detect whether the open Roll20 game has the D&D 5e sheet's roll-template styling loaded. If so
 *  the app can send the prettier sheet templates (simple/atkdmg); otherwise it uses the universal
 *  default template (which renders in ANY game, just plainer). Checks loaded CSS, so it works even
 *  before any roll has been made. The DOM fallback matches the 5e templates BY NAME: Roll20 stamps
 *  its own built-in default card with `sheet-rolltemplate-default` in every game, so a bare
 *  `[class*=sheet-rolltemplate-]` match on chat history misreports a non-5e game (e.g. Pokémon) as
 *  "sheet" — and every 5e card then renders as an empty message. */
// Which roll-card style the open Roll20 game can render. The D&D 5e sheet cards need BOTH templates we
// emit — `simple` (checks, saves) and `atkdmg` (attacks) — so "sheet" only when both exist; a game whose
// own sheet defines just one of those names (or an unrelated `spell` / `atk`) got empty attack cards.
// Asked before every roll, so switching the Roll20 pane to another game is picked up. Roll20's game URL
// is the same for every game (/editor/), so the answer is cached per CAMPAIGN id, checked in the page.
let sheetStyleCache: { key: string; style: "sheet" | "default" } | null = null;
ipcMain.handle("roll20-sheet-style", async () => {
  try {
    const res: { key: string; found?: string[] } = await roll20View.webContents.executeJavaScript(
      `(function(cached){var key=String(window.campaign_id||(window.Campaign&&window.Campaign.id)||'');if(key&&key===cached)return{key:key};var re=/sheet-rolltemplate-(simple|atkdmg)\\b/g,seen={};function scan(t){var m;re.lastIndex=0;while((m=re.exec(t)))seen[m[1]]=1;}try{for(const ss of document.styleSheets){let rules;try{rules=ss.cssRules;}catch(e){continue;}if(!rules)continue;for(const r of rules){if(r.selectorText)scan(r.selectorText);}}}catch(e){}Array.prototype.forEach.call(document.querySelectorAll('[class*=sheet-rolltemplate-]'),function(el){scan(el.className);});return{key:key,found:Object.keys(seen)};})(${JSON.stringify(sheetStyleCache?.key ?? "")})`,
      true,
    );
    if (!res.found && sheetStyleCache && res.key === sheetStyleCache.key) return { style: sheetStyleCache.style };
    const found = res.found ?? [];
    const style = found.includes("simple") && found.includes("atkdmg") ? "sheet" : "default";
    sheetStyleCache = res.key ? { key: res.key, style } : null; // cache only once inside a game
    return { style };
  } catch {
    return { style: "default" };
  }
});

/** Post a plain message to the Roll20 chat as the given character (e.g. a condition announcement).
 *  Reuses the same chat injector rolls use. Fails softly if no game is open. */
ipcMain.handle("roll20-say", async (_e, message: string, speakingAs?: string) => {
  const msg = String(message);
  return postToChat(msg, speakingAs, () => toDefaultTemplate(msg));
});

// Ball-throw animation: expand the transparent overlay to the whole window, raise it to the top, run
// the throw sequence in its renderer, then shrink it back to 0×0. Purely cosmetic — the catch roll is
// fired independently by the sheet. We await the overlay's own promise (so the view hides exactly when
// the animation ends), with a hard timeout so a stuck/early-nav overlay can never leave the window
// covered by a click-stealing view.
async function showThrowOverlay(ballId: string) {
  if (!throwView || !launched || throwActive) return;
  throwActive = true;
  win.contentView.removeChildView(throwView);
  win.contentView.addChildView(throwView); // top-most for the duration
  layout(); // full-window bounds
  const play = throwView.webContents
    .executeJavaScript(`window.playThrow && window.playThrow(${JSON.stringify(String(ballId))})`, true)
    .catch(() => {});
  const timeout = new Promise((r) => setTimeout(r, 6000));
  try { await Promise.race([play, timeout]); } finally {
    throwActive = false;
    layout(); // back to 0×0
  }
}
ipcMain.handle("throw-ball-anim", async (_e, ballId: string) => {
  try { await showThrowOverlay(String(ballId ?? "")); } catch { /* cosmetic — never surface */ }
  return { ok: true };
});

// "Display in VTT" — post the WORDING of a move/spell/feat/item to the Roll20 table as a
// `&{template:default}` info card. Formatting (HTML-strip, template-delimiter neutralization,
// length cap) is done by the pure, unit-tested displayCard(); the renderer only passes raw text.
ipcMain.handle("display-in-vtt", async (_e, payload: { name?: string; body?: string; meta?: string; label?: string; speakingAs?: string }) => {
  const command = displayCard({ name: payload?.name ?? "", body: payload?.body ?? "", meta: payload?.meta, label: payload?.label });
  if (!command) return { ok: false, error: "nothing to display" };
  const injected: any = await postToChat(command, payload?.speakingAs, () => command);
  return { ...injected, ok: injected?.ok === true, command };
});

// ---- Pokédex: species reference + seen/caught collection --------------------------------------
let pokedexCache: DexEntry[] | null = null;
async function ensurePokedex(): Promise<DexEntry[]> {
  if (pokedexCache) return pokedexCache;
  const [pj, mj] = await Promise.all([
    fetch("https://poke5e.app/pokemon.json").then((r) => r.json()),
    fetch("https://poke5e.app/moves.json").then((r) => r.json()),
  ]);
  pokedexCache = buildPokedex((pj as any).items || [], (mj as any).moves || []);
  return pokedexCache;
}
ipcMain.handle("pokedex-load", async () => {
  try {
    return { ok: true, species: await ensurePokedex(), collection: Object.fromEntries(pokedexCollection) };
  } catch (err) {
    return { ok: false, error: String(err), species: [], collection: {} };
  }
});
ipcMain.handle("pokedex-view", (_e, open: boolean) => {
  pokedexOpen = !!open;
  layout();
  raiseRightPane(); // keeps the sheet pane on top (it now covers the whole window)
  return { ok: true };
});
ipcMain.handle("notebook-view", (_e, open: boolean) => {
  notebookOpen = !!open;
  layout();
  raiseRightPane(); // sheet pane on top, covering the window (same model as the Pokédex tab)
  return { ok: true };
});
// Screenshot the Roll20 view into a note. capturePage grabs the live VTT pane; we downscale wide
// captures and JPEG-encode so the data URI stays small (the notebook autosaves the whole page HTML).
ipcMain.handle("capture-roll20", async () => {
  try {
    if (!roll20View) return { ok: false, error: "Roll20 isn't open yet" };
    const img = await roll20View.webContents.capturePage();
    if (img.isEmpty()) return { ok: false, error: "Nothing to capture from Roll20" };
    const scaled = img.getSize().width > 1600 ? img.resize({ width: 1600 }) : img;
    const jpeg = scaled.toJPEG(82);
    return { ok: true, dataUrl: `data:image/jpeg;base64,${jpeg.toString("base64")}` };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});
// A manual, persisted dex flag: "seen" (encounter the DM confirms) or "caught" (marked by hand,
// e.g. after an inventory Poké Ball throw). Team membership is layered on top as caught at read time.
ipcMain.handle("pokedex-mark", (_e, id: string, state: "seen" | "caught" | null) => {
  if (!id) return { ok: false };
  if (state === "seen" || state === "caught") pokedexCollection.set(id, state);
  else pokedexCollection.delete(id);
  saveStoreSoon();
  return { ok: true };
});
// Hidden-Pokémon filter for the roster switcher (local "working team" view; poke5e has no team yet).
ipcMain.handle("poke5e-hidden-get", () => ({ ids: [...pokeHidden] }));
ipcMain.handle("poke5e-hidden-set", (_e, id: string, hidden: boolean) => {
  if (!id) return { ok: false };
  if (hidden) pokeHidden.add(String(id)); else pokeHidden.delete(String(id));
  saveStoreSoon();
  return { ok: true };
});

// Species the loaded trainer owns (their team) = "caught" in the dex. Derived live from poke5e.
ipcMain.handle("pokedex-caught", () => {
  const species = poke5eCtx?.team
    ? [...poke5eCtx.team.values()].map((p: any) => String(p.species || "").toLowerCase()).filter(Boolean)
    : [];
  return { ok: true, species: [...new Set(species)] };
});

// Write a bag row's new count. At 0 the row is deleted (as poke5e's own ✕ does), so a used-up item
// leaves the bag rather than sitting at ×0. Removals are tracked so an Undo waits for them to land.
const pendingBagRemovals = new Map<number, Promise<unknown>>();
async function setBagQty(writeKey: string, item: { rowId: number; itemId?: string | null; name?: string; customName?: string | null; note?: string }, quantity: number) {
  if (quantity > 0) return updateInventoryItem(writeKey, item, quantity);
  const rowId = Number(item.rowId);
  const p = removeInventoryItem(writeKey, rowId).finally(() => pendingBagRemovals.delete(rowId));
  pendingBagRemovals.set(rowId, p.catch(() => {}));
  return p;
}

// Set a bag item's quantity — writes back to poke5e when we hold the write key, else local-only.
ipcMain.handle("poke5e-item-qty", async (_e, item: { rowId: number; itemId?: string | null; name?: string; customName?: string | null; note?: string }, quantity: number) => {
  if (!poke5eCtx?.writeKey) return { ok: true, persisted: false }; // read-only trainer → caller decrements locally
  try {
    await setBagQty(poke5eCtx.writeKey, item, Math.max(0, quantity));
    schedulePoke5ePaneRefresh();
    return { ok: true, persisted: true };
  } catch (err) {
    return { ok: false, persisted: false, error: String(err) };
  }
});

// Undo a used-up item: put one back in the bag (a fresh row — the old one was deleted at 0). Waits
// for any in-flight removal first, so the re-add can't be overtaken by the delete.
ipcMain.handle("poke5e-restore-item", async (_e, item: { itemId?: string | null; customName?: string | null; note?: string | null }) => {
  if (!poke5eCtx?.writeKey) return { ok: false, error: "This trainer is read-only (no write key)." };
  const { writeKey, readKey } = poke5eCtx;
  await Promise.all(pendingBagRemovals.values());
  try {
    const bag = await buildInventory(readKey).catch(() => [] as any[]);
    const existing = item.itemId ? bag.find((it: any) => it.itemId && String(it.itemId) === String(item.itemId)) : null;
    if (existing) await updateInventoryItem(writeKey, existing, (Number(existing.quantity) || 0) + 1);
    else await addInventoryItem(writeKey, item.itemId || null, 1, { name: item.customName, description: item.note });
    schedulePoke5ePaneRefresh();
    return { ok: true, inventory: await buildInventory(readKey).catch(() => bag) };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

// The poke5e standard-item catalogue (id, name, type) for the "add item" picker.
ipcMain.handle("poke5e-items-catalog", async () => {
  try { return { ok: true, items: await fetchItemsCatalog() }; } catch (err) { return { ok: false, items: [], error: String(err) }; }
});
// ---- Held items (per-Pokémon list — add/remove/get, keyed by pokémon id, NOT the trainer bag) ----
ipcMain.handle("poke5e-held-items", async (_e, pokemonId: number) => {
  try { return { ok: true, heldItems: await fetchHeldItems(Number(pokemonId)) }; }
  catch (err) { return { ok: false, error: String(err) }; }
});
// Give a Pokémon a standard held item (appended at the end of its list). Returns the rebuilt list.
// Add several catalogue items to the bag in one pass (the picker's multi-select). The bag is read once;
// an item already held stacks onto its row, a new one gets a row. Each write is independent, so one
// failure doesn't stop the rest — the reply lists what was added and what wasn't.
ipcMain.handle("poke5e-add-items", async (_e, picks: { itemId: string; quantity: number }[]) => {
  if (!poke5eCtx?.writeKey) return { ok: false, error: "This trainer is read-only (no write key) — add items on poke5e." };
  const writeKey = poke5eCtx.writeKey;
  const list = (Array.isArray(picks) ? picks : [])
    .map((p) => ({ itemId: String(p?.itemId ?? ""), quantity: Math.min(99, Math.max(1, Math.floor(Number(p?.quantity) || 1))) }))
    .filter((p) => p.itemId);
  if (!list.length) return { ok: false, error: "Nothing selected" };
  const before = await buildInventory(poke5eCtx.readKey).catch(() => [] as any[]);
  const added: string[] = [], failed: string[] = [];
  for (const p of list) {
    const existing = before.find((it: any) => it.itemId && String(it.itemId) === p.itemId);
    try {
      if (existing) await updateInventoryItem(writeKey, existing, (Number(existing.quantity) || 0) + p.quantity);
      else await addInventoryItem(writeKey, p.itemId, p.quantity);
      added.push(p.itemId);
    } catch { failed.push(p.itemId); }
  }
  const inventory = await buildInventory(poke5eCtx.readKey).catch(() => before);
  schedulePoke5ePaneRefresh();
  return { ok: added.length > 0, inventory, added, failed, error: added.length ? undefined : "Couldn't add those items" };
});
ipcMain.handle("poke5e-add-held-item", async (_e, pokemonId: number, itemId: string) => {
  if (!poke5eCtx?.writeKey) return { ok: false, error: "This trainer is read-only (no write key) — add held items on poke5e." };
  try {
    const before = await fetchHeldItems(Number(pokemonId)).catch(() => []);
    await addHeldItem(poke5eCtx.writeKey, Number(pokemonId), String(itemId), before.length); // rank = append
    const heldItems = await fetchHeldItems(Number(pokemonId)).catch(() => before);
    schedulePoke5ePaneRefresh();
    return { ok: true, heldItems };
  } catch (err) { return { ok: false, error: String(err) }; }
});
// Remove one held item (by its held_items row id). Returns the rebuilt list.
ipcMain.handle("poke5e-remove-held-item", async (_e, pokemonId: number, rowId: number) => {
  if (!poke5eCtx?.writeKey) return { ok: false, error: "This trainer is read-only (no write key)" };
  try {
    await removeHeldItem(poke5eCtx.writeKey, Number(rowId));
    const heldItems = await fetchHeldItems(Number(pokemonId)).catch(() => []);
    schedulePoke5ePaneRefresh();
    return { ok: true, heldItems };
  } catch (err) { return { ok: false, error: String(err) }; }
});

// Long rest the WHOLE team: every Pokémon → full HP, every move's PP → max, status cleared. (The
// single-Pokémon long rest lives in the renderer; this is the "all Pokémon" option.) Writes each
// Pokémon via the same RPCs as the single rest; best-effort per write, with a tally of failures.
// Heal every Pokémon on the loaded trainer's team in one pass. A long rest (`full`) also cures status
// and refills every move's PP; a Pokécentre visit only restores HP — PP and status stay as they are.
// What resting does to a Pokémon, as poke5e's PokemonResting has it: a long rest restores HP, hit dice,
// status and PP; a Pokécentre restores HP and status (2024) or everything a long rest does (2018).
// Nurse 2018's Joy fully heals and cures status. (Bond points also come back on poke5e, but Conduit's
// update_pokemon call can't write them.)
type RestKind = "long" | "centre" | "joy";
function restPlan(kind: RestKind, edition: Poke5eEdition) {
  const full = kind === "long" || (kind === "centre" && edition === "2018");
  return { hp: true, status: true, hitDice: full, pp: full };
}
async function restPokemon(writeKey: string, pk: any, plan: ReturnType<typeof restPlan>): Promise<number> {
  let failed = 0;
  const maxHp = Number(pk.hp_max) || 0;
  const overrides: Record<string, unknown> = { _hp_cur: maxHp, _hp_max: maxHp };
  if (plan.status) overrides._status = null;
  if (plan.hitDice) overrides._hit_dice_cur = Number(pk.hit_dice_max) || Number(pk.level) || 1;
  try {
    if (await levelUpPokemonRow(writeKey, pk, overrides)) {
      pk.hp_cur = maxHp;
      if (plan.status) pk.status = null;
      if (plan.hitDice) pk.hit_dice_cur = overrides._hit_dice_cur;
    } else failed++;
  } catch { failed++; }
  if (plan.pp) {
    try {
      const moveset = await fetchMoveset(Number(pk.id)).catch(() => [] as any[]);
      for (const lm of moveset) {
        const cur = Number(lm.pp_cur) || 0, max = Number(lm.pp_max) || 0;
        if (max > 0 && cur < max) {
          const ok = await updateMovePp(writeKey, Number(lm.id), String(lm.move_id), max, max, (lm as any).notes ?? "").catch(() => false);
          if (!ok) failed++;
        }
      }
    } catch { failed++; }
  }
  return failed;
}
async function healTeam(kind: RestKind) {
  if (!poke5eCtx?.writeKey) return { ok: false, error: "This trainer is read-only (no write key)" };
  const writeKey = poke5eCtx.writeKey;
  const { rules } = await poke5eEditions();
  const plan = restPlan(kind, rules);
  // Joy heals "up to six Pokémon of your choice" — the first six on the team.
  const team = [...poke5eCtx.team.values()].slice(0, kind === "joy" ? 6 : undefined);
  let rested = 0, failed = 0;
  for (const pk of team) { failed += await restPokemon(writeKey, pk, plan); rested++; }
  schedulePoke5ePaneRefresh();
  return { ok: true, rested, failed, plan, edition: rules };
}
ipcMain.handle("poke5e-long-rest-team", () => healTeam("long"));
ipcMain.handle("poke5e-pokecentre", () => healTeam("centre"));
ipcMain.handle("poke5e-joy", () => healTeam("joy"));
// One Pokémon (the one on screen): the same rest rules, for a single-Pokémon long rest or Pokécentre.
ipcMain.handle("poke5e-rest-pokemon", async (_e, kind: RestKind) => {
  if (!poke5eCtx?.writeKey || !current || !String(current.id).startsWith("pmon:")) return { ok: false, error: "Open one of this trainer's Pokémon (with its write key)" };
  const pk = poke5eCtx.team.get(Number(String(current.id).slice(5)));
  if (!pk) return { ok: false, error: "Pokémon not loaded" };
  const { rules } = await poke5eEditions();
  const plan = restPlan(kind, rules);
  const failed = await restPokemon(poke5eCtx.writeKey, pk, plan);
  schedulePoke5ePaneRefresh();
  return { ok: !failed, failed, plan, edition: rules, error: failed ? "Some of the rest wasn't saved to poke5e" : undefined };
});

// Forget a trainer's keys in the poke5e web pane's own local list (so its page drops it too).
async function forgetTrainerInPane(readKey: string) {
  try {
    await ddbView.webContents.executeJavaScript(
      `(function(){try{var t=(localStorage.getItem("trainers")||"").split(",").filter(function(k){return k&&k!==${JSON.stringify(readKey)}});localStorage.setItem("trainers",t.join(","));localStorage.removeItem("write:"+${JSON.stringify(readKey)});localStorage.removeItem("read:"+${JSON.stringify(readKey)});}catch(e){}})()`,
      true,
    );
  } catch { /* best effort */ }
}

// "Remove" — forget the loaded trainer from the local list only (poke5e's own behaviour). The trainer
// row stays in the database and can be re-added with its read key. No confirmation (non-destructive).
ipcMain.handle("poke5e-remove-trainer", async () => {
  if (!poke5eCtx?.readKey) return { ok: false, error: "No trainer loaded." };
  const readKey = poke5eCtx.readKey;
  await forgetTrainerInPane(readKey);
  poke5eCtx = null;
  return { ok: true, readKey };
});

// Permanently delete the currently-loaded poke5e trainer (write-key gated), behind a confirmation
// dialog so an accidental click can't erase a trainer.
ipcMain.handle("poke5e-delete-trainer", async () => {
  if (!poke5eCtx?.writeKey || !poke5eCtx.trainerId) return { ok: false, error: "This trainer is read-only (no write key) — it can't be deleted from here." };
  const name = poke5eCtx.trainerRow?.name || "this trainer";
  const readKey = poke5eCtx.readKey;
  const { response } = await dialog.showMessageBox(win, {
    type: "warning",
    title: "Delete trainer",
    message: `Delete “${name}” permanently?`,
    detail: "This removes the trainer and all of its Pokémon from poke5e for anyone with the link. This cannot be undone.",
    buttons: ["Cancel", "Delete permanently"],
    defaultId: 0,
    cancelId: 0,
  });
  if (response !== 1) return { ok: true, canceled: true };
  try {
    const gone = await deleteTrainer(poke5eCtx.writeKey, poke5eCtx.trainerId);
    if (!gone) return { ok: false, error: "Delete failed — the trainer no longer exists or the write key is wrong." };
    await forgetTrainerInPane(readKey);
    poke5eCtx = null;
    return { ok: true, deleted: true, readKey };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

// Sum of a Pokémon's six ability scores — the signal we watch to know an evolution's ASI was spent.
const POKE_STAT_COLS = ["strength", "dexterity", "constitution", "intelligence", "wisdom", "charisma"];
function pokemonStatSum(pk: any): number {
  return POKE_STAT_COLS.reduce((a, c) => a + (Number(pk?.[c]) || 0), 0);
}
// The pending-ASI banner state for a Pokémon: null when nothing is owed (or it's been allocated —
// in which case we clear the record). `remaining` counts down as stats are raised on poke5e.
function evoAsiStatus(pokemonId: string, pk: any, dex: DexEntry[]): { toSpecies: string; asi: number; remaining: number; feat?: boolean } | null {
  const rec = evoAsi.get(pokemonId);
  if (!rec) return null;
  const name = dex.find((e) => e.id === rec.toSpecies)?.name || rec.toSpecies;
  if (rec.feat) return { toSpecies: name, asi: rec.asi, remaining: rec.asi, feat: true }; // dismiss-only
  const remaining = (rec.target ?? 0) - pokemonStatSum(pk);
  if (remaining <= 0) { evoAsi.delete(pokemonId); saveStoreSoon(); return null; }
  return { toSpecies: name, asi: rec.asi, remaining };
}

// Evolve a Pokémon IN PLACE (same roster entry), matching poke5e's evolve wizard: swap species/type,
// re-stat AC + HP to the evolved form, and apply the ASI the renderer collected (points folded into
// the ability scores, or a feat → a dismiss-only reminder since Conduit can't add feats to poke5e).
ipcMain.handle("poke5e-evolve", async (_e, pokemonId: number, targetSpeciesId: string, alloc: any) => {
  if (!poke5eCtx?.writeKey) return { ok: false, error: "This trainer is read-only (no write key) — evolve on poke5e." };
  const pid = Number(pokemonId);
  const pk = poke5eCtx.team.get(pid);
  if (!pk) return { ok: false, error: "That Pokémon isn't on this trainer." };
  const dex = await ensurePokedex().catch(() => [] as DexEntry[]);
  const from = dex.find((e) => e.id === String(pk.species));
  const target = (from?.evoTargets ?? []).find((t) => t.id === String(targetSpeciesId));
  const targetEntry = dex.find((e) => e.id === String(targetSpeciesId));
  if (!target || !targetEntry) return { ok: false, error: "That evolution isn't available for this Pokémon." };
  const level = Number(pk.level) || 1;
  if (target.level != null && level < target.level) return { ok: false, error: `${pk.species} must be level ${target.level} to evolve.` };
  const pkGender = String(pk.gender || "").toLowerCase();
  if (target.gender && pkGender && target.gender !== pkGender) return { ok: false, error: `Only ${target.gender} ${pk.species} can evolve into ${target.name}.` };
  // Re-stat overrides. Ability scores come from the wizard (current + allocated ASI points); AC/HP
  // follow the evolved species. Preserve damage taken by shifting current HP by the max delta.
  const a = alloc?.abilities || {};
  const score = (v: unknown, fallback: number) => Math.max(1, Math.min(30, Math.round(Number(v ?? fallback) || fallback)));
  const oldMax = Number(pk.hp_max) || 0;
  const oldCur = pk.hp_cur != null ? Number(pk.hp_cur) : oldMax;
  const newMax = Math.max(1, Math.round(Number(alloc?.hpMax) || oldMax));
  const newCur = Math.max(0, Math.min(newMax, oldCur + (newMax - oldMax)));
  const overrides: Record<string, unknown> = {
    _species: target.id,
    _type: targetEntry.types,
    _ac: typeof targetEntry.ac === "number" ? targetEntry.ac : pk.ac,
    _hp_max: newMax,
    _hp_cur: newCur,
    _strength: score(a.STR, pk.strength), _dexterity: score(a.DEX, pk.dexterity), _constitution: score(a.CON, pk.constitution),
    _intelligence: score(a.INT, pk.intelligence), _wisdom: score(a.WIS, pk.wisdom), _charisma: score(a.CHA, pk.charisma),
  };
  try {
    await evolvePokemon(poke5eCtx.writeKey, pk, overrides);
    // ASI bookkeeping: taking a feat leaves a dismiss-only reminder (add it on poke5e); points were
    // folded into the scores above, so no reminder is needed.
    if (alloc?.tookFeat && target.asi > 0) { evoAsi.set(String(pid), { toSpecies: target.id, asi: target.asi, feat: true }); saveStoreSoon(); }
    else if (evoAsi.has(String(pid))) { evoAsi.delete(String(pid)); saveStoreSoon(); }
    const team = await fetchPokemon(poke5eCtx.trainerId).catch(() => null);
    if (Array.isArray(team)) poke5eCtx.team = new Map(team.map((p: any) => [p.id, p]));
    schedulePoke5ePaneRefresh();
    return { ok: true, evolved: true, pokemonId: pid, toName: target.name, asi: target.asi, tookFeat: !!alloc?.tookFeat };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

// Set (or clear) a Pokémon's poke5e status — the write-key-gated backend for the condition chips
// that map to a poke5e status (Poisoned → "Poisoned", Paralyzed → "Paralysis"). `status` is a
// poke5e status id or null to clear. Non-mapped conditions / trainers / read-only never reach here
// (the renderer keeps those local), so this only ever writes a value poke5e's `_status` accepts.
ipcMain.handle("poke5e-set-status", async (_e, pokemonId: number, status: string | null) => {
  if (!poke5eCtx?.writeKey) return { ok: false, error: "This trainer is read-only (no write key) — set status on poke5e." };
  const pid = Number(pokemonId);
  const pk = poke5eCtx.team.get(pid);
  if (!pk) return { ok: false, error: "That Pokémon isn't on this trainer." };
  try {
    const ok = await updatePokemonStatus(poke5eCtx.writeKey, pk, status);
    if (!ok) return { ok: false, error: "poke5e didn't apply the status change." };
    pk.status = status ?? ""; // keep the cached row in sync so re-opening the Pokémon reflects it
    schedulePoke5ePaneRefresh();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

// ── PP-restore items (Ether family) ────────────────────────────────────────────────────────────
// These live in the loaded trainer's bag and restore PP on one of its Pokémon's moves.

/** The trainer's PP-restore items (Ether/Elixir/Leppa), for the "Restore PP" picker. */
ipcMain.handle("poke5e-pp-items", async () => {
  if (!poke5eCtx) return { items: [], writable: false };
  const bag = await buildInventory(poke5eCtx.readKey).catch(() => [] as any[]);
  const items = bag
    .filter((i: any) => i.itemId && ppItemSpec(i.itemId) && (Number(i.quantity) || 0) > 0)
    .map((i: any) => { const s = ppItemSpec(i.itemId)!; return { itemId: i.itemId, name: i.name, quantity: Number(i.quantity) || 0, restore: s.restore, scope: s.scope, effect: ppItemEffect(s) }; });
  return { items, writable: !!poke5eCtx.writeKey };
});

/** A Pokémon's PP-tracked moves with current/max PP — so the picker can show what a restore will fill. */
ipcMain.handle("poke5e-pokemon-moves-pp", async (_e, pokemonId: number) => {
  const [moveset, moves] = await Promise.all([fetchMoveset(Number(pokemonId)).catch(() => [] as any[]), poke5eEditions().then((e) => movesMap(e.moves)).catch(() => ({} as any))]);
  const list = (Array.isArray(moveset) ? moveset : [])
    .filter((m: any) => (Number(m.pp_max) || 0) > 0)
    .map((m: any) => ({ learnedId: m.id, moveId: m.move_id, name: moves[m.move_id]?.name || String(m.move_id), ppCur: Number(m.pp_cur) || 0, ppMax: Number(m.pp_max) || 0 }));
  return { moves: list };
});

/** Use a PP-restore item on a Pokémon: restore the target move (or all moves for an Elixir), then
 *  consume one of the item from the trainer's bag. Write-key gated; strictly poke5e. */
ipcMain.handle("poke5e-use-pp-item", async (_e, pokemonId: number, itemId: string, learnedId: number | null) => {
  if (!poke5eCtx?.writeKey) return { ok: false, error: "This trainer is read-only (no write key)." };
  const spec = ppItemSpec(String(itemId));
  if (!spec) return { ok: false, error: "That item doesn't restore PP." };
  const pid = Number(pokemonId);
  if (!poke5eCtx.team.get(pid)) return { ok: false, error: "That Pokémon isn't on this trainer." };
  const bag = await buildInventory(poke5eCtx.readKey).catch(() => [] as any[]);
  const item = bag.find((i: any) => i.itemId === String(itemId) && (Number(i.quantity) || 0) > 0);
  if (!item) return { ok: false, error: "None left in the bag." };
  const moveset = await fetchMoveset(pid).catch(() => [] as any[]);
  const targets = spec.scope === "all" ? moveset : moveset.filter((m: any) => m.id === Number(learnedId));
  if (!targets.length) return { ok: false, error: "No matching move to restore." };
  try {
    const restored: { learnedId: number; ppCur: number; ppMax: number }[] = [];
    for (const m of targets) {
      const max = Number(m.pp_max) || 0;
      if (max <= 0) continue;
      const next = restoredPp(Number(m.pp_cur) || 0, max, spec.restore);
      if (next !== (Number(m.pp_cur) || 0)) await updateMovePp(poke5eCtx.writeKey, m.id, m.move_id, next, max, m.notes || "");
      restored.push({ learnedId: m.id, ppCur: next, ppMax: max });
    }
    await setBagQty(poke5eCtx.writeKey, item, Math.max(0, (Number(item.quantity) || 1) - 1));
    schedulePoke5ePaneRefresh();
    return { ok: true, restored, itemName: item.name, remaining: Math.max(0, (Number(item.quantity) || 1) - 1), pokemonId: pid };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

// Set a Pokémon's experience (poke5e's `_exp`), write-key gated. Leveling itself stays on poke5e.
ipcMain.handle("poke5e-set-exp", async (_e, pokemonId: number, exp: number) => {
  if (!poke5eCtx?.writeKey) return { ok: false, error: "This trainer is read-only (no write key) — set EXP on poke5e." };
  const pid = Number(pokemonId);
  const pk = poke5eCtx.team.get(pid);
  if (!pk) return { ok: false, error: "That Pokémon isn't on this trainer." };
  const next = Math.max(0, Math.round(Number(exp) || 0));
  try {
    const ok = await updatePokemonExp(poke5eCtx.writeKey, pk, next);
    if (!ok) return { ok: false, error: "poke5e didn't apply the EXP change." };
    pk.exp = next; // keep the cached row in sync
    schedulePoke5ePaneRefresh();
    return { ok: true, exp: next };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

// ── Level up (poke5e's Level Up: +1 level, +1 hit die, HP by a hit-die roll) ──────────────────────
// Targets whatever is loaded — the trainer or one of its Pokémon. Works from a FRESH row (so a level
// gained on poke5e meanwhile isn't overwritten) and refuses if the level isn't the one the dialog showed.
async function levelUpSubject(): Promise<{ kind: "pokemon" | "trainer"; row: any; name: string; die: number; conMod: number; featBonus: number; mod: number; edition: Poke5eEdition } | { error: string }> {
  if (!poke5eCtx?.writeKey || !current) return { error: "This trainer is read-only (no write key) — level up on poke5e." };
  const edition = (await poke5eEditions()).rules;
  if (String(current.id).startsWith("pmon:")) {
    const pid = Number(String(current.id).slice(5));
    const team = await fetchPokemon(poke5eCtx.trainerId).catch(() => null);
    const row = (Array.isArray(team) ? team : []).find((p: any) => p.id === pid);
    if (!row) return { error: "Couldn't fetch that Pokémon from poke5e." };
    const [feats, dex] = await Promise.all([fetchPokemonFeats(pid).catch(() => []), ensurePokedex().catch(() => [] as DexEntry[])]);
    const species = dex.find((e) => e.id === String(row.species));
    // A path's CON increase (Max Potential / Tactical Mastery) counts towards the level's HP.
    const pm = poke5eCtx.trainerRow ? pokemonPathMods(poke5eCtx.trainerRow, edition, pathChoices.get(poke5eCtx.readKey) ?? {}, { id: Number(row.id), types: pokemonTypes(row) }) : null;
    const conBonus = (pm?.abilities ?? []).filter((a) => a.ability === "con").reduce((n, a) => n + a.value, 0);
    const hp = levelHpMod((Number(row.constitution) || 10) + conBonus, (Array.isArray(feats) ? feats : []).map((f: any) => f.name));
    const name = (row.nickname && String(row.nickname).trim()) || species?.name || row.species || "Pokémon";
    return { kind: "pokemon", row, name, die: pokemonHitDie(row, species?.hitDice), ...hp, edition };
  }
  const row = await fetchTrainer(poke5eCtx.readKey).catch(() => null);
  if (!row) return { error: "Couldn't fetch the trainer from poke5e." };
  const feats = await fetchTrainerFeats(poke5eCtx.readKey).catch(() => []);
  const hp = levelHpMod(row.constitution, feats.map((f) => f.name));
  return { kind: "trainer", row, name: row.name || "Trainer", die: trainerHitDie(row, edition), ...hp, edition };
}

ipcMain.handle("poke5e-level-up-info", async () => {
  try {
    const s = await levelUpSubject();
    if ("error" in s) return { ok: false, error: s.error };
    const level = Number(s.row.level) || 1;
    if (level >= LEVEL_CAP) return { ok: false, error: `${s.name} is already level ${LEVEL_CAP}.` };
    const notes = s.kind === "pokemon" ? pokemonLevelNotes(level + 1) : trainerLevelNotes(level + 1, s.edition);
    return {
      ok: true, kind: s.kind, name: s.name, level, die: s.die, conMod: s.conMod, featBonus: s.featBonus, mod: s.mod,
      average: averageHpGain(s.die, s.mod), hpMax: Number(s.row.hp_max) || 0, notes,
    };
  } catch (err) {
    return { ok: false, error: "Couldn't reach poke5e: " + String(err) };
  }
});

ipcMain.handle("poke5e-level-up", async (_e, fromLevel: number, gain: number) => {
  try {
    const s = await levelUpSubject();
    if ("error" in s) return { ok: false, error: s.error };
    const level = Number(s.row.level) || 1;
    if (level !== Number(fromLevel)) return { ok: false, error: `${s.name} is level ${level} on poke5e now — reload and try again.` };
    if (level >= LEVEL_CAP) return { ok: false, error: `${s.name} is already level ${LEVEL_CAP}.` };
    if (!isPossibleGain(Number(gain), s.die, s.mod)) return { ok: false, error: `${gain} isn't a possible HP roll for 1d${s.die}${s.mod ? ` ${s.mod > 0 ? "+" : "−"} ${Math.abs(s.mod)}` : ""}.` };
    const overrides = levelUpOverrides(s.row, Number(gain));
    let ok: boolean;
    if (s.kind === "pokemon") {
      ok = await levelUpPokemonRow(poke5eCtx!.writeKey, s.row, overrides);
      if (ok) poke5eCtx!.team.set(s.row.id, { ...s.row, ...Object.fromEntries(Object.entries(overrides).map(([k, v]) => [k.slice(1), v])) });
    } else {
      Object.assign(overrides, trainerAutoOverrides(s.row, level + 1));
      ok = await levelUpTrainerRow(poke5eCtx!.writeKey, s.row, overrides);
      if (ok) poke5eCtx!.trainerRow = { ...s.row, ...Object.fromEntries(Object.entries(overrides).map(([k, v]) => [k.slice(1), v])) };
    }
    if (!ok) return { ok: false, error: "poke5e didn't apply the level-up (check your write key)." };
    schedulePoke5ePaneRefresh();
    const notes = s.kind === "pokemon" ? pokemonLevelNotes(level + 1) : trainerLevelNotes(level + 1, s.edition);
    return { ok: true, name: s.name, level: level + 1, hpMax: overrides._hp_max, hpCur: overrides._hp_cur, gain: Number(gain), notes };
  } catch (err) {
    return { ok: false, error: "Couldn't reach poke5e: " + String(err) };
  }
});

// Dismiss a pending evolution-ASI reminder (the user allocated the points, or doesn't want the nag).
ipcMain.handle("poke5e-evo-dismiss", async (_e, pokemonId: number) => {
  evoAsi.delete(String(Number(pokemonId)));
  saveStoreSoon();
  return { ok: true };
});

// Permanently remove ONE Pokémon from the loaded trainer (poke5e's `remove_pokemon`, write-key
// gated), behind a confirmation dialog. Refetches the team so the roster drops it.
ipcMain.handle("poke5e-remove-pokemon", async (_e, pokemonId: number) => {
  if (!poke5eCtx?.writeKey) return { ok: false, error: "This trainer is read-only (no write key) — remove Pokémon on poke5e." };
  const pid = Number(pokemonId);
  const pk = poke5eCtx.team.get(pid);
  if (!pk) return { ok: false, error: "That Pokémon isn't on this trainer." };
  const name = (pk.nickname && String(pk.nickname).trim()) || pk.species || "this Pokémon";
  const trainerName = poke5eCtx.trainerRow?.name || "the trainer";
  const { response } = await dialog.showMessageBox(win, {
    type: "warning",
    title: "Remove Pokémon",
    message: `Remove ${name} from ${trainerName}?`,
    detail: "This permanently removes the Pokémon from the trainer on poke5e. This cannot be undone.",
    buttons: ["Cancel", "Remove permanently"],
    defaultId: 0,
    cancelId: 0,
  });
  if (response !== 1) return { ok: true, canceled: true };
  try {
    await removePokemon(poke5eCtx.writeKey, pid);
    // Re-pull the team so the roster reflects the removal (fall back to a local drop on failure).
    const team = await fetchPokemon(poke5eCtx.trainerId).catch(() => null);
    if (Array.isArray(team)) poke5eCtx.team = new Map(team.map((p: any) => [p.id, p]));
    else poke5eCtx.team.delete(pid);
    schedulePoke5ePaneRefresh();
    return { ok: true, removed: true, pokemonId: pid };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

// Add a caught Pokémon (by species id, at a wild level) to the trainer's team on poke5e.
ipcMain.handle("poke5e-add-team", async (_e, speciesId: string, level: number) => {
  if (!poke5eCtx?.writeKey) return { ok: false, error: "This trainer is read-only (no write key) — add it on poke5e." };
  const entry = (pokedexCache || []).find((p) => p.id === speciesId);
  if (!entry) return { ok: false, error: "Unknown species" };
  try {
    await addPokemonToTeam(poke5eCtx.writeKey, entry, Math.max(1, Number(level) || entry.minLevel || 1), poke5eCtx.trainerId);
    // Refresh the cached team so the dex immediately shows it as caught.
    const team = await fetchPokemon(poke5eCtx.trainerId).catch(() => null);
    if (Array.isArray(team)) poke5eCtx.team = new Map(team.map((p: any) => [p.id, p]));
    schedulePoke5ePaneRefresh();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/** Scrape the Roll20 chat and return the roll records (no persist) — used to read a roll's
 *  RESULT back into the app right after sending it. */
ipcMain.handle("roll20-scrape", async () => {
  try {
    return await roll20View.webContents.executeJavaScript(roll20LogExpr(), true);
  } catch {
    return [];
  }
});

/** The token id whose turn it is (top of the Roll20 turn order), for "your turn" alerts. */
ipcMain.handle("r20-turn-top", async () => {
  try {
    return await roll20View.webContents.executeJavaScript(r20TokenExpr("turnTop"), true);
  } catch {
    return null;
  }
});

// The current Roll20 player's display name — lets the renderer pick its OWN rolls out of the shared chat.
ipcMain.handle("r20-me", async () => {
  try {
    return await roll20View.webContents.executeJavaScript(r20TokenExpr("me"), true);
  } catch (err) {
    return { ok: false, name: "" };
  }
});

// Add/update an entry in Roll20's initiative tracker (used by the sheet's initiative roll). `id` is the
// bound token's id or null (→ a custom-label row); `pr` is the rolled initiative total.
ipcMain.handle("r20-turn-add", async (_e, id: string | null, label: string, pr: number) => {
  try {
    return await roll20View.webContents.executeJavaScript(r20TokenExpr("turnAdd", id ?? null, String(label ?? ""), Number(pr)), true);
  } catch (err) {
    return { ok: false, reason: String(err) };
  }
});

/** Show an OS notification (e.g. "your turn"). */
ipcMain.handle("notify", (_e, title: string, body: string) => {
  try {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  } catch { /* ignore */ }
  return { ok: true };
});

/** Read the computed Armor Class straight off the D&D Beyond sheet (it's already correct there —
 *  computing AC from scratch, with armor/dex-cap/shield/magic/feats, is error-prone). */
ipcMain.handle("ddb-read-ac", async () => {
  try {
    const ac = await ddbView.webContents.executeJavaScript(
      `(function(){var e=document.querySelector('.ddbc-armor-class-box__value');if(!e)return null;var n=parseInt((e.textContent||'').trim(),10);return isNaN(n)?null:n;})()`,
      true,
    );
    return { ac: typeof ac === "number" ? ac : null };
  } catch {
    return { ac: null };
  }
});

/** Look up the matching Roll20 token(s) for a character name (for load-time reconciliation). */
ipcMain.handle("r20-token-find", async (_e, name: string, max: number) => {
  try {
    const tokens = await roll20View.webContents.executeJavaScript(r20TokenExpr("find", name, max), true);
    return { ok: true, tokens };
  } catch (err) {
    return { ok: false, tokens: [], error: String(err) };
  }
});

/** Raise the D&D Beyond pane on the Inventory tab so the user can search/add items natively. */
ipcMain.handle("ddb-open-inventory", async () => {
  rightMode = "ddb";
  layout();
  raiseRightPane();
  const res = await ddbView.webContents
    .executeJavaScript(ddbInventoryExpr("openInventory"), true)
    .catch((err) => ({ ok: false, error: String(err) }));
  return res;
});

// ---- IPC: session log & statistics (scraped from the connected Roll20 game) --------------

/** Scrape the Roll20 chat, merge new rolls into the session log, return log + stats + actions. */
ipcMain.handle("session-sync", async () => {
  try {
    const records: RollRecord[] = await roll20View.webContents.executeJavaScript(roll20LogExpr(), true);
    mergeRecords(records); // dedup + persist (session view)
    void appendToArchive(records); // durable per-campaign archive
  } catch {
    /* chat not available (no game open) — return what we have */
  }
  return sessionPayload(await currentCampaignId());
});

/** Open the durable roll-log folder in the OS file manager. */
ipcMain.handle("roll-logs-open", async () => {
  try {
    await mkdir(rollLogsDir(), { recursive: true });
    const err = await shell.openPath(rollLogsDir());
    return { ok: !err, dir: rollLogsDir(), error: err || undefined };
  } catch (e) {
    return { ok: false, dir: rollLogsDir(), error: String(e) };
  }
});

/** Current campaign id, also recording its name for the dropdown. */
async function currentCampaignId(): Promise<string | null> {
  const c = await readCampaign();
  if (c.id) { if (c.name) campaignNames.set(c.id, c.name); saveStoreSoon(); }
  return c.id;
}

// ---- Notebook IPC ----------------------------------------------------------------------------
// Load reads the campaign currently open in Roll20 (one round-trip); save takes the campaign id back
// from the renderer so autosaves don't re-probe the page every keystroke and can't race a game switch.
type NotebookDoc = { pages?: unknown[]; activeId?: string | null };
ipcMain.handle("notebook-load", async () => {
  const cid = (await currentCampaignId()) || "unknown";
  const name = campaignNames.get(cid) || null;
  const target = join(notesDir(), campaignNotesFileName(cid));
  let data: NotebookDoc = { pages: [], activeId: null };
  if (withinNotes(target)) {
    try { data = JSON.parse(await readFile(target, "utf8")); } catch { /* no notebook for this campaign yet */ }
  }
  return { ok: true, campaign: cid, name, data };
});
ipcMain.handle("notebook-save", async (_e, campaign: string, doc: NotebookDoc) => {
  const cid = (campaign || "unknown"); // untrusted, but campaignNotesFileName whitelists it
  const target = join(notesDir(), campaignNotesFileName(cid));
  if (!withinNotes(target)) return { ok: false, error: "path" };
  try {
    await mkdir(notesDir(), { recursive: true });
    await writeFile(target, JSON.stringify(doc ?? { pages: [] }, null, 2), "utf8");
    return { ok: true, campaign: cid };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});
/** Open the notebook folder in the OS file manager. */
ipcMain.handle("notebook-open", async () => {
  try {
    await mkdir(notesDir(), { recursive: true });
    const err = await shell.openPath(notesDir());
    return { ok: !err, dir: notesDir(), error: err || undefined };
  } catch (e) {
    return { ok: false, dir: notesDir(), error: String(e) };
  }
});

function sessionPayload(currentCampaign: string | null) {
  const all = [...sessionLog.values()];
  return {
    records: all,
    stats: aggregate(all),
    actions: actionLog,
    currentCampaign,
    campaigns: Object.fromEntries(campaignNames),
  };
}

/** Deep sync: scroll the Roll20 chat up to lazy-load the MAX history Roll20 will serve, then scrape. */
ipcMain.handle("session-deep-sync", async () => {
  try {
    await roll20View.webContents.executeJavaScript(
      `(async function(){
        var c = document.querySelector('#textchat .content') || document.querySelector('#textchat');
        if(!c) return;
        var last = -1, stable = 0;
        for (var i=0;i<60;i++){
          var n = document.querySelectorAll('#textchat .content .message').length;
          if (n === last) { stable++; if (stable >= 3) break; }  // 3 stable checks = Roll20 has no more
          else { stable = 0; last = n; }
          c.scrollTop = 0;                 // jump to top to trigger lazy-load of older messages
          await new Promise(function(r){ setTimeout(r, 500); });
        }
        c.scrollTop = c.scrollHeight;      // restore the view to the newest messages
      })()`,
      true,
    );
  } catch {
    /* no game / transient */
  }
  await captureLoop(); // scrape everything that loaded (deduped by id)
  return sessionPayload(await currentCampaignId());
});

ipcMain.handle("copy-text", (_e, text: string) => {
  clipboard.writeText(String(text ?? ""));
  return { ok: true };
});

ipcMain.handle("session-clear", () => {
  sessionLog.clear();
  actionLog.length = 0;
  saveStoreSoon(); // persist the empty store so the clear survives a restart
  return { ok: true };
});

/** Export a printable character-sheet PDF. The renderer sends a display-ready DTO; we render it to a
 *  self-contained HTML page, print it to PDF with a hidden BrowserWindow, and save it via a dialog. */
ipcMain.handle("export-character-pdf", async (_e, dto: import("../src/sheet/sheet-pdf.js").SheetDto) => {
  if (!dto || !dto.name) return { ok: false, error: "No character loaded" };
  const char = String(dto.name).replace(/[^\w]+/g, "_") || "character";
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: "Export character sheet",
    defaultPath: `${char}-sheet.pdf`,
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };

  const tmpHtml = join(app.getPath("temp"), `conduit-sheet-${Date.now()}.html`);
  let printWin: BrowserWindow | null = null;
  try {
    // Embed the creature art as a data URI so the printed page is self-contained (no network at
    // print time). Best-effort: on any failure the sheet simply renders without the image.
    if (dto.image && /^https?:/i.test(dto.image)) {
      try {
        const r = await fetch(dto.image);
        dto.image = r.ok ? `data:${r.headers.get("content-type") || "image/png"};base64,${Buffer.from(await r.arrayBuffer()).toString("base64")}` : "";
      } catch { dto.image = ""; }
    }
    await writeFile(tmpHtml, renderSheetHtml(dto), "utf8");
    printWin = new BrowserWindow({
      show: false,
      // JS is enabled only to run our own inline "scale-to-fit-one-page" script; the page content is
      // our template with every value HTML-escaped, so there's no untrusted script to run.
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true },
    });
    await printWin.loadFile(tmpHtml);
    // A short settle lets fonts/layout finish and the scale-to-fit script run before we snapshot.
    await new Promise((r) => setTimeout(r, 250));
    // Zero PDF margins — the page's own 0.4in body padding provides the margin, and the sheet is
    // scaled to fit inside the resulting content area.
    const pdf = await printWin.webContents.printToPDF({
      pageSize: "Letter",
      printBackground: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    });
    await writeFile(filePath, pdf);
    return { ok: true, path: filePath };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    if (printWin && !printWin.isDestroyed()) printWin.destroy();
    unlink(tmpHtml).catch(() => {});
  }
});

/** Export the session as a file. kind: 'json' (full bundle) | 'csv-log' | 'csv-stats'. */
ipcMain.handle("session-export", async (_e, kind: "json" | "csv-log" | "csv-stats") => {
  const all = [...sessionLog.values()];
  const stats = aggregate(all);
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const char = current?.name ? current.name.replace(/[^\w]+/g, "_") : "session";
  let ext = "json";
  let content = "";
  if (kind === "csv-log") { ext = "csv"; content = recordsToCSV(all); }
  else if (kind === "csv-stats") { ext = "csv"; content = statsToCSV(stats); }
  else { content = JSON.stringify({ exportedAt: new Date().toISOString(), character: current?.name, records: all, stats, actions: actionLog }, null, 2); }

  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: "Export session",
    defaultPath: `${char}-${kind}-${stamp}.${ext}`,
    filters: ext === "csv" ? [{ name: "CSV", extensions: ["csv"] }] : [{ name: "JSON", extensions: ["json"] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  await writeFile(filePath, content, "utf8");
  return { ok: true, path: filePath };
});

/** Process-wide security backstops, applied once at startup and independent of the per-view
 *  hardening in createWindow(). Defense-in-depth: (1) refuse to attach a <webview> anywhere —
 *  nothing in this app uses one, so any attempt is hostile; (2) deny high-risk device/permission
 *  requests that neither the local sheet nor the Roll20 / D&D Beyond panes need. Media,
 *  notifications, clipboard, fullscreen and screen-capture are intentionally left allowed so the
 *  VTT's audio/video and screen-share keep working. */
const DENIED_PERMISSIONS = new Set<string>([
  "geolocation", "hid", "serial", "usb", "midi", "midiSysex", "idle-detection", "bluetooth",
]);
function installGlobalHardening() {
  app.on("web-contents-created", (_e, contents) => {
    contents.on("will-attach-webview", (e) => e.preventDefault());
  });
  const applyPermissions = (s: Electron.Session) => {
    s.setPermissionRequestHandler((_wc, permission, cb) => cb(!DENIED_PERMISSIONS.has(permission)));
    s.setPermissionCheckHandler((_wc, permission) => !DENIED_PERMISSIONS.has(permission));
  };
  applyPermissions(session.defaultSession); // local sheet + splash views
  applyPermissions(session.fromPartition("persist:main")); // Roll20 + D&D Beyond remote panes
}

// ---- Update checker ------------------------------------------------------------------------------
// On launch (packaged builds), ask GitHub for the latest release and, if it's newer than what's
// running, prompt the user to Download / Later / Skip. We don't auto-install (the builds are
// unsigned, and silent replacement would just re-trigger SmartScreen/Gatekeeper) — "Download" opens
// the release page so the user installs deliberately.
const GH_LATEST_RELEASE = "https://api.github.com/repos/dr0v3rr/tabletop-conduit/releases/latest";
/** A short, plain-text excerpt of a release's notes for the update dialog (strips HTML, caps length).
 *  electron-updater may hand us a ReleaseNoteInfo[] ({version, note}) rather than a string. */
function trimReleaseNotes(raw: unknown): string {
  const text = Array.isArray(raw)
    ? raw.map((n: any) => (n && typeof n === "object" ? String(n.note ?? "") : String(n))).join("\n\n")
    : String(raw ?? "");
  const s = text.replace(/<[^>]+>/g, " ").replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").trim();
  if (!s) return "";
  const clipped = s.length > 700 ? s.slice(0, 700).replace(/\s+\S*$/, "") + "…" : s;
  return `\n\n— What's new —\n${clipped}`;
}
async function checkForUpdate(manual = false): Promise<void> {
  try {
    const res = await fetch(GH_LATEST_RELEASE, { headers: { "User-Agent": "Conduit-update-check", Accept: "application/vnd.github+json" } });
    if (!res.ok) { if (manual) dialog.showMessageBox(win, { type: "warning", message: "Couldn't check for updates", detail: `GitHub returned HTTP ${res.status}.` }); return; }
    const rel: any = await res.json();
    const latest = String(rel.tag_name || "").replace(/^v/i, "");
    const current = app.getVersion();
    if (!latest) return;
    if (!isNewer(latest, current)) {
      if (manual) dialog.showMessageBox(win, { type: "info", message: "You're up to date", detail: `Conduit v${current} is the latest release.` });
      return;
    }
    if (!manual && updateSkip === latest) return; // user asked to skip this exact version
    const { response } = await dialog.showMessageBox(win, {
      type: "info",
      title: "Update available",
      message: `Conduit v${latest} is available`,
      detail: `You're running v${current}. Download the new version from GitHub?` + trimReleaseNotes(rel.body),
      buttons: ["Download", "Later", "Skip this version"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) shell.openExternal(String(rel.html_url || "https://github.com/dr0v3rr/tabletop-conduit/releases/latest"));
    else if (response === 2) { updateSkip = latest; saveStoreSoon(); }
  } catch {
    if (manual) dialog.showMessageBox(win, { type: "warning", message: "Couldn't check for updates", detail: "You appear to be offline." });
    /* otherwise silent — offline / rate-limited */
  }
}
// Full in-app update for Windows & Linux (electron-updater): download the new build and relaunch
// into it. macOS is excluded — Squirrel.Mac refuses unsigned updates — and any failure falls back to
// the notifier above (open the release page). Requires the release to carry electron-builder's
// latest*.yml (published from v0.2.11 onward).
let autoUpdateWired = false;
function autoUpdate(manual = false): void {
  // Portable Windows builds (PORTABLE_EXECUTABLE_DIR is set) and macOS can't self-replace/relaunch,
  // so they get the version-check NOTIFIER (prompt → open the release page) instead of electron-updater.
  const isPortable = !!process.env.PORTABLE_EXECUTABLE_DIR;
  if (process.platform === "darwin" || isPortable) { void checkForUpdate(manual); return; }
  autoUpdater.autoDownload = false;
  if (!autoUpdateWired) {
    autoUpdateWired = true;
    autoUpdater.on("update-available", async (info) => {
      if (!manual && updateSkip === info.version) return;
      const { response } = await dialog.showMessageBox(win, {
        type: "info", title: "Update available", message: `Conduit v${info.version} is available`,
        detail: `You're running v${app.getVersion()}. Download it now? Conduit will offer to restart when it's ready.` + trimReleaseNotes((info as any).releaseNotes),
        buttons: ["Download", "Later", "Skip this version"], defaultId: 0, cancelId: 1,
      });
      if (response === 0) autoUpdater.downloadUpdate();
      else if (response === 2) { updateSkip = info.version; saveStoreSoon(); }
    });
    // Surface download progress in the window title (unintrusive; restored when the download finishes).
    autoUpdater.on("download-progress", (p) => { try { win.setTitle(`Conduit — downloading update ${Math.round(p.percent)}%`); } catch { /* title cosmetic */ } });
    autoUpdater.on("update-not-available", () => { if (manual) dialog.showMessageBox(win, { type: "info", message: "You're up to date", detail: `Conduit v${app.getVersion()} is the latest release.` }); });
    autoUpdater.on("update-downloaded", async (info) => {
      try { win.setTitle(`Conduit v${app.getVersion()}`); } catch { /* restore title after progress */ }
      const { response } = await dialog.showMessageBox(win, {
        type: "info", title: "Update ready", message: `Conduit v${info.version} downloaded`,
        detail: "Restart now to finish installing?", buttons: ["Restart now", "Later"], defaultId: 0, cancelId: 1,
      });
      if (response === 0) {
        // quitAndInstall starts the installer straight away, and on Windows it force-closes Conduit about
        // 1.3s later — mid-shutdown, before the cookie / site-storage write had finished, which logged
        // people out of Roll20 on update. Save everything first, then exit without delaying.
        await Promise.race([flushSessionToDisk(), new Promise((r) => setTimeout(r, 3000))]);
        quittingForUpdate = true;
        autoUpdater.quitAndInstall();
      }
    });
    autoUpdater.on("error", () => { try { win.setTitle(`Conduit v${app.getVersion()}`); } catch { /* restore title if a download errored mid-way */ } void checkForUpdate(manual); }); // no feed yet / offline → notifier fallback
  }
  autoUpdater.checkForUpdates().catch(() => checkForUpdate(manual));
}
ipcMain.handle("check-update", () => autoUpdate(true)); // manual "Check for updates" action

// Only ONE Conduit per profile. There's no custom userData, so a second instance shares the same
// cookie/session store — two processes writing it concurrently can stale or clobber the saved Roll20 /
// D&D Beyond / poke5e login (the "launched again and it's logged out" symptom). Without the lock a
// second launch also raced the first and could exit blank. If we don't hold the lock, focus the
// existing window and quit this instance instead of opening a rival one.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    try { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } } catch { /* window not up yet */ }
  });
  app.whenReady().then(async () => {
    installGlobalHardening();
    await loadStore(); // restore accumulated roll history from previous sessions
    await loadArchive(); // index the durable per-campaign roll archive (dedupe future appends)
    createWindow();
    // Non-blocking launch check (packaged builds only — no dev noise), a few seconds after startup.
    // Win/Linux get the full download+relaunch flow; macOS/failures fall back to the open-page notifier.
    if (app.isPackaged) setTimeout(() => autoUpdate(false), 4000);
  });
  app.on("window-all-closed", () => app.quit());
}
