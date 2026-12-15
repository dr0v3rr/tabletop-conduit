// Sheet renderer — thin client over window.api (preload IPC). No engine here.
import { aggregate } from "../src/stats/roll-stats.js"; // pure stats, safe in the renderer bundle
import { CONDITIONS, EXHAUSTION_ID, EXHAUSTION_MAX, exhaustionEffects, exhaustionSpeed } from "../src/engine/conditions.js"; // pure data catalog + exhaustion rules
import { POKE5E_STATUSES, poke5eStatusName } from "../src/poke5e/status.js"; // poke5e's own status list
import { buildSheetDto } from "../src/sheet/sheet-pdf.js"; // printable-sheet DTO builder (pure)
import { expandAttacks } from "../src/compose/index.js"; // fan a FIXED multi-attack move into N cards (pure)
import { expUntilLevelUp, expProgress, formatExp, MAX_LEVEL } from "../src/poke5e/experience.js"; // EXP maths
import { hpGainFromTotal } from "../src/poke5e/level-up.js"; // level-up HP rule
import { scaleDamageDice } from "../src/engine/upcast.js"; // up-cast damage scaling (pure, tested)
import { longRestUsed, hitDieHealFormula } from "../src/engine/hit-dice.js"; // rest rules (pure, tested)
import { matchInline, matchBlock, isHrLine, blockTag } from "../src/notebook/markdown.js"; // notebook md shortcuts (pure, tested)
import { sanitizeNoteHtml } from "../src/notebook/sanitize.js"; // strip unsafe/remote content from note HTML
import { POKE_TYPES, typeMultiplier, effectivenessLabel, typeMatchup } from "../src/poke5e/type-chart.js"; // Pokémon damage types + effectiveness
import { ppItemSpec } from "../src/poke5e/pp-items.js"; // Ether/Elixir/Leppa → the PP picker
import { ballSvg } from "../src/poke5e/ball-art.js"; // per-ball vector art, keyed by the same ids as BALL_DC
type Ability = "STR" | "DEX" | "CON" | "INT" | "WIS" | "CHA";
type AdvMode = "normal" | "advantage" | "disadvantage" | "super-advantage" | "super-disadvantage";
type NotebookPage = { id: string; emoji: string; title: string; html: string; updated: number };
type NotebookDoc = { pages: NotebookPage[]; activeId: string | null };

declare global {
  interface Window {
    api: {
      loadCharacter(id: string): Promise<{ ok: boolean; model?: any; error?: string }>;
      loadPoke5e(input: string): Promise<{ ok: boolean; model?: any; error?: string; [k: string]: any }>;
      listPoke5eTrainers(extraKeys: string[]): Promise<{ ok: boolean; trainers: { readKey: string; name: string; level: number }[]; error?: string }>;
      poke5eGmRoster(extraKeys: string[]): Promise<{ ok: boolean; trainers: { readKey: string; name: string; writable: boolean; team: { id: number; name: string }[] }[]; error?: string }>;
      loadPoke5ePokemon(pokemonId: number): Promise<{ ok: boolean; model?: any; error?: string; [k: string]: any }>;
      poke5eSetHp(curHp: number, maxHp: number): Promise<{ ok: boolean; error?: string }>;
      poke5eSetMoney(money: number): Promise<{ ok: boolean; money?: number; error?: string }>;
      poke5eSetPp(learnedId: number, moveId: string, ppCur: number, ppMax: number, notes?: string): Promise<{ ok: boolean; error?: string }>;
      poke5eKeys(): Promise<{ ok: boolean; name?: string; readKey?: string; writeKey?: string; error?: string }>;
      getConfig(): Promise<{ source: string; vtt: string }>;
      showSplash(): Promise<{ ok: boolean }>;
      searchMonsters(query: string): Promise<{ ok: boolean; results: { slug: string; name: string; cr: string; type: string }[]; error?: string }>;
      loadMonster(slug: string): Promise<{ ok: boolean; model?: any; error?: string; [k: string]: any }>;
      searchDdbMonsters(query: string): Promise<{ ok: boolean; results: { slug: string; name: string; cr: string; type: string }[]; error?: string }>;
      loadDdbMonster(id: string): Promise<{ ok: boolean; model?: any; error?: string; [k: string]: any }>;
      listCharacters(): Promise<{ ok: boolean; characters: { id: number; name: string; level: number; classDescription: string; raceName: string; campaignName: string }[]; error?: string }>;
      listToggles(request: any): Promise<{ id: string; name: string }[]>;
      roll(request: any, enabled: string[]): Promise<{ ok: boolean; command?: string; injected?: any; error?: string }>;
      setRightPane(mode: "roll20" | "ddb"): Promise<{ mode: string }>;
      ddbStatus(): Promise<{ loggedIn: boolean }>;
      ddbAuth(): Promise<{ authed: boolean }>;
      ddbSync(): Promise<{ ok: boolean; slots: { level: number; total: number; used: number }[] }>;
      ddbPeek(): Promise<{ slots: { level: number; total: number; used: number }[] }>;
      ddbSpend(level: number): Promise<{ ok: boolean; slots?: any[]; error?: string }>;
      ddbRestore(level: number): Promise<{ ok: boolean; slots?: any[]; error?: string }>;
      ddbRestoreAll(): Promise<{ ok: boolean; slots?: any[] }>;
      ddbHitDiceRead(): Promise<{ ok: boolean; pools: { cls: string; die: number; total: number; used: number; interactive: boolean }[] }>;
      ddbShortRest(spends: { cls: string; count: number }[]): Promise<{ ok: boolean; pools?: any[]; error?: string; autoHealRestored?: boolean }>;
      ddbLongRest(): Promise<{ ok: boolean; error?: string }>;
      ddbItemSetQty(id: number, quantity: number): Promise<{ ok: boolean; quantity?: number; error?: string; message?: string }>;
      inventoryRefresh(): Promise<{ ok: boolean; items: any[]; error?: string }>;
      ddbOpenInventory(): Promise<{ ok: boolean; error?: string }>;
      ddbSetHp(removed: number, temp: number): Promise<{ ok: boolean; removed?: number; temp?: number; error?: string; message?: string }>;
      ddbSetCondition(id: number, active: boolean, level: number | null): Promise<{ ok: boolean; error?: string }>;
      r20SetTokenHp(name: string, current: number, max: number, temp?: number): Promise<{ ok: boolean; found: number; wrote?: number; bar?: string; linked?: boolean; blocked?: number }>;
      r20SelectedToken(): Promise<{ ok: boolean; id?: string; name?: string; reason?: string }>;
      r20ListTokens(): Promise<{ ok: boolean; tokens: { id: string; name: string; bar1: string; bar1max: string; x: number; y: number }[]; error?: string }>;
      r20SetTokenHpById(id: string, current: number, max: number, temp?: number): Promise<{ ok: boolean; bar?: string; name?: string; reason?: string }>;
      r20FindToken(name: string, max: number): Promise<{ ok: boolean; tokens: { id: string; name: string; bar: string; value: string; max: string; linked: boolean }[] }>;
      r20RenameToken(id: string, name: string): Promise<{ ok: boolean; token?: boolean | string; character?: boolean | string; prevToken?: string; prevChar?: string | null; charBlocked?: boolean; reason?: string; tokenErr?: string; charErr?: string }>;
      ddbReadAc(): Promise<{ ac: number | null }>;
      openRollLogs(): Promise<{ ok: boolean; dir: string; error?: string }>;
      notebookLoad(): Promise<{ ok: boolean; campaign: string; name: string | null; data: { pages?: NotebookPage[]; activeId?: string | null } }>;
      notebookSave(campaign: string, doc: NotebookDoc): Promise<{ ok: boolean; campaign?: string; error?: string }>;
      notebookView(open: boolean): Promise<{ ok: boolean }>;
      captureRoll20(): Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
      notebookOpen(): Promise<{ ok: boolean; dir: string; error?: string }>;
      roll20Scrape(): Promise<any[]>;
      roll20Say(message: string, speakingAs?: string): Promise<Sent>;
      throwBallAnim(ballId: string): Promise<{ ok: boolean }>; // full-window ball-throw animation overlay
      displayInVtt(payload: { name: string; body: string; meta?: string; label?: string; speakingAs?: string }): Promise<Sent & { command?: string }>;
      pokedexLoad(): Promise<{ ok: boolean; species: any[]; collection: Record<string, "seen" | "caught">; error?: string }>;
      pokedexView(open: boolean): Promise<{ ok: boolean }>;
      pokedexMark(id: string, state: "seen" | "caught" | null): Promise<{ ok: boolean }>;
      pokedexCaught(): Promise<{ ok: boolean; species: string[] }>;
      poke5eItemQty(item: unknown, quantity: number): Promise<{ ok: boolean; persisted: boolean; error?: string }>;
      poke5eRestoreItem(item: { itemId?: string | null; customName?: string | null; note?: string | null }): Promise<{ ok: boolean; inventory?: any[]; error?: string }>;
      poke5eItemsCatalog(): Promise<{ ok: boolean; items: { id: string; name: string; type: string }[]; error?: string }>;
      ddbCurrency(op: { set?: Partial<Coins>; add?: Partial<Coins> }): Promise<{ ok: boolean; currencies?: Coins; error?: string }>;
      poke5eAddItems(picks: { itemId: string; quantity: number }[]): Promise<{ ok: boolean; inventory?: any[]; added?: string[]; failed?: string[]; error?: string }>;
      poke5eHeldItems(pokemonId: number): Promise<{ ok: boolean; heldItems?: HeldItem[]; error?: string }>;
      poke5eAddHeldItem(pokemonId: number, itemId: string): Promise<{ ok: boolean; heldItems?: HeldItem[]; error?: string }>;
      poke5eRemoveHeldItem(pokemonId: number, rowId: number): Promise<{ ok: boolean; heldItems?: HeldItem[]; error?: string }>;
      poke5eLongRestTeam(): Promise<{ ok: boolean; rested?: number; failed?: number; error?: string }>;
      poke5ePokecentre(): Promise<{ ok: boolean; rested?: number; failed?: number; edition?: string; error?: string }>;
      poke5eJoy(): Promise<{ ok: boolean; rested?: number; failed?: number; error?: string }>;
      poke5eRestPokemon(kind: "long" | "centre"): Promise<{ ok: boolean; failed?: number; error?: string }>;
      poke5eTrainerRest(): Promise<{ ok: boolean; hitDice?: boolean; resource?: number | null; error?: string }>;
      poke5ePathSpend(n: number): Promise<{ ok: boolean; value?: number; max?: number; name?: string; error?: string }>;
      poke5ePathChoicesSet(choices: any): Promise<{ ok: boolean; error?: string }>;
      poke5eAddTeam(speciesId: string, level: number): Promise<{ ok: boolean; error?: string }>;
      poke5eRemoveTrainer(): Promise<{ ok: boolean; readKey?: string; error?: string }>;
      poke5eRemovePokemon(pokemonId: number): Promise<{ ok: boolean; removed?: boolean; canceled?: boolean; pokemonId?: number; error?: string }>;
      poke5eSetStatus(pokemonId: number, status: string | null): Promise<{ ok: boolean; error?: string }>;
      poke5eSetExp(pokemonId: number, exp: number): Promise<{ ok: boolean; exp?: number; error?: string }>;
      poke5eLevelUpInfo(): Promise<{ ok: boolean; error?: string; kind?: "pokemon" | "trainer"; name?: string; level?: number; die?: number; conMod?: number; featBonus?: number; mod?: number; average?: number; hpMax?: number; notes?: string[] }>;
      poke5eLevelUp(fromLevel: number, gain: number): Promise<{ ok: boolean; error?: string; name?: string; level?: number; hpMax?: number; hpCur?: number; gain?: number; notes?: string[] }>;
      poke5ePpItems(): Promise<{ items: { itemId: string; name: string; quantity: number; restore: number; scope: "one" | "all"; effect: string }[]; writable: boolean }>;
      poke5ePokemonMovesPp(pokemonId: number): Promise<{ moves: { learnedId: number; moveId: string; name: string; ppCur: number; ppMax: number }[] }>;
      poke5eUsePpItem(pokemonId: number, itemId: string, learnedId: number | null): Promise<{ ok: boolean; restored?: { learnedId: number; ppCur: number; ppMax: number }[]; itemName?: string; remaining?: number; error?: string }>;
      poke5eEvolve(pokemonId: number, targetSpeciesId: string, alloc: { abilities: Record<string, number>; hpMax: number; tookFeat: boolean }): Promise<{ ok: boolean; evolved?: boolean; canceled?: boolean; toName?: string; asi?: number; tookFeat?: boolean; error?: string }>;
      poke5eEvoDismiss(pokemonId: number): Promise<{ ok: boolean }>;
      poke5eDeleteTrainer(): Promise<{ ok: boolean; deleted?: boolean; canceled?: boolean; readKey?: string; error?: string }>;
      poke5eReloadPane(): Promise<{ ok: boolean }>;
      poke5eHiddenGet(): Promise<{ ids: string[] }>;
      poke5eHiddenSet(id: string, hidden: boolean): Promise<{ ok: boolean }>;
      roll20SheetStyle(): Promise<{ style: "sheet" | "default" }>;
      r20TurnTop(): Promise<{ id: string; pr: any; count: number } | null>;
      r20TurnAdd(id: string | null, label: string, pr: number): Promise<{ ok: boolean; mode?: string; count?: number; reason?: string }>;
      r20Me(): Promise<{ ok: boolean; name?: string }>;
      notify(title: string, body: string): Promise<{ ok: boolean }>;
      sessionSync(): Promise<{ records: any[]; stats: any; actions: any[]; currentCampaign?: string | null; campaigns?: Record<string, string> }>;
      sessionDeepSync(): Promise<{ records: any[]; stats: any; actions: any[]; currentCampaign?: string | null; campaigns?: Record<string, string> }>;
      sessionClear(): Promise<{ ok: boolean }>;
      sessionExport(kind: "json" | "csv-log" | "csv-stats"): Promise<{ ok: boolean; path?: string; canceled?: boolean }>;
      exportCharacterPdf(dto: unknown): Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
      copyText(text: string): Promise<void>;
      logout(): Promise<{ ok: boolean; error?: string }>;
      checkUpdate(): Promise<void>;
    };
  }
}

const ABILITIES: Ability[] = ["STR", "DEX", "CON", "INT", "WIS", "CHA"];
const DAMAGE_TYPES = ["acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic", "piercing", "poison", "psychic", "radiant", "slashing", "thunder"];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const SKILL_NAMES: Record<string, string> = {
  acrobatics: "Acrobatics", "animal-handling": "Animal Handling", arcana: "Arcana",
  athletics: "Athletics", deception: "Deception", history: "History", insight: "Insight",
  intimidation: "Intimidation", investigation: "Investigation", medicine: "Medicine",
  nature: "Nature", perception: "Perception", performance: "Performance", persuasion: "Persuasion",
  religion: "Religion", "sleight-of-hand": "Sleight of Hand", stealth: "Stealth", survival: "Survival",
};

let model: any = null;
let weapons: any[] = [];
let spellcasting: any = null;
let spellSlots: any[] = [];
let remaining: Record<number, number> = {}; // spell level -> remaining slots
let hitDice: any = null; // { pools: [{die,total,used}], conMod }
let hitRemaining: number[] = []; // per hitDice.pools entry (one per class) -> remaining Hit Point Dice
let hitPending: number[] = []; // per pool -> dice spent (and healed) this short rest, awaiting the DDB commit
let inventory: any[] = []; // rollable + magic items (potions, offensive consumables, magic gear)
let pokeMoney = 0; // poke5e trainer's money (₽); shown/edited in the Inventory section, syncs on change
// A Pokémon's held items (its own per-Pokémon list, distinct from the trainer bag). Empty for trainers.
type HeldItem = { rowId: number; itemId: string | null; name: string; type: string; note: string; standard: boolean };
let heldItems: HeldItem[] = [];
let pokeTeamCount = 0; // # of Pokémon on the loaded trainer — gates the "whole team" long-rest option
// D&D Beyond currency (the five coins), shown/edited in the Inventory section for an owned DDB character.
type Coins = { cp: number; sp: number; ep: number; gp: number; pp: number };
let ddbCoins: Coins = { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };
let hp: { current: number; max: number; temp: number; removed: number } | null = null;
let defenses: { resist: string[]; immune: string[]; vulnerable: string[] } = { resist: [], immune: [], vulnerable: [] };
let concentrating: { name: string } | null = null; // active concentration spell, if any
let deathSaves = { success: 0, fail: 0 }; // tracked while at 0 HP
let acValue: number | null = null; // Armor Class read from the DDB sheet
let activeConditions = new Map<number, number | null>(); // ddb condition id -> level (null unless exhaustion)
let hpUndo: { removed: number; temp: number } | null = null; // last HP state, for Undo
let pickerCharId = ""; // currently selected character in the custom picker
let ddbConnected = false; // when true, `remaining` mirrors the real DDB sheet
let ddbAuthed = false; // signed in to DDB (cobalt-token works) — independent of sheet render
let ddbBusy = false; // a DDB slot mutation (spend/restore/restoreAll) is in flight — serialize
let adv: AdvMode = "normal";
let whisperOn = false; // roll privately to the GM
let adhocMod = 0; // ad-hoc situational modifier on the next d20 roll(s)
let critNext = false; // one-shot: roll the next ATTACK's damage as a crit (doubles the damage dice)
let myR20Player: string | null = null; // our Roll20 display name (null = not yet fetched), to match our own rolls
let lastRollRequest: any = null; // for the Reroll button
let templateStyle: "sheet" | "default" = "default"; // 'sheet' → prettier D&D-5e cards when the game has that sheet
let activeSource: "ddb" | "poke5e" | "monster" = "ddb"; // which character-sheet source the splash selected
// Persisted preference: when a creature has multiple movement modes, show them all in the Speed vital.
let showAllSpeeds = (() => { try { return localStorage.getItem("showAllSpeeds") === "1"; } catch { return false; } })();
// Evolution: eligible targets (with the evolved form's re-stat preview), the current form's stats,
// any pending ASI reminder, and the in-flight evolve-wizard allocation.
type EvoTarget = { id: string; name: string; level: number | null; items: string[]; asi: number; gender: string | null; cond: string; ac: number | null; hitDie: string | null; types: string[] };
let evolveTargets: EvoTarget[] = [];
let evolveFrom: { ac: number | null; hitDie: string | null; hpMax: number | null } | null = null;
let asiPending: { toSpecies: string; asi: number; remaining: number; feat?: boolean } | null = null;
let evoWiz: { targetId: string; deltas: Record<string, number>; hpMax: number; tookFeat: boolean } | null = null;
let evoHpRoll: { text: string; err: boolean } | null = null; // last HP roll/avg outcome, shown in the wizard
let pokeTrainerName = ""; // the owning trainer's name — the roll speaker when no token is bound
let writable = true; // false for public/others' sheets & monsters — edits stay local, no write-back
// GM-mode roster. For DDB it's the campaign party; for poke5e it's either a single trainer's team,
// or (GM view) every remembered trainer grouped — `kind`/`group`/`writable` drive the grouped render.
let roster: { id: string; name: string; avatar?: string; mine?: boolean; kind?: "trainer" | "pokemon"; group?: string; writable?: boolean }[] = [];
let poke5eTrainerKey = ""; // read key of the currently-loaded poke5e trainer (for cross-trainer switches)
let feats: { name: string; description: string }[] = []; // trainer feats / abilities (poke5e etc.)
let charClassLine = ""; // class/level subtitle from the source, used on the printable sheet
let passives: { ability: string; cond: any; effect: string }[] = []; // Pokémon-wide ability passives
let pathInfo: any = null; // the owning trainer's path: resource, actions, choices, healing rules (poke5e)
let storedScores: Record<string, number> | null = null; // a Pokémon's scores as stored on poke5e (before path increases)
let rulesEdition: "2018" | "2024" = "2024"; // poke5e's rules edition for the Pokémon on screen
let pokeMeta: { species: string; types: string[]; nature: string; tera: string; status: string; shiny: boolean; bond: { level: number; cur: number; max: number }; sprite?: string; exp?: number } | null = null;
let activeRef = ""; // ref (DDB character id) of the currently-shown roster member
const enabled = new Set<string>();

const $ = (id: string) => document.getElementById(id)!;
const sectionEl = (name: string) => document.querySelector<HTMLElement>(`[data-section="${name}"]`)!;
const sgn = (n: number) => (n >= 0 ? `+${n}` : `${n}`);

function selectedCharId(): string {
  if (!$("charPicker").hidden && pickerCharId) return pickerCharId;
  return ($("charId") as HTMLInputElement).value;
}

async function load() {
  if (activeSource === "monster") return; // monsters load from the search dropdown, not here
  const id = selectedCharId();
  setStatus("Loading…");
  // The DDB pane is about to navigate to the new character; until refreshDdb() re-confirms the
  // connection, treat DDB as offline so a cast doesn't drive the old/still-loading sheet, and
  // drop any stale in-flight lock from the previous character.
  ddbConnected = false;
  ddbBusy = false;
  const res = activeSource === "poke5e" ? await window.api.loadPoke5e(id) : await window.api.loadCharacter(id);
  applyCharacter(res, id);
}

// Load a monster/NPC chosen from the search dropdown (from D&D Beyond or Open5e).
async function loadMonster(slug: string, name: string, src: "ddb" | "open5e" = "open5e") {
  setStatus(`Loading ${name}…`);
  ddbConnected = false;
  ddbBusy = false;
  const res = src === "ddb" ? await window.api.loadDdbMonster(slug) : await window.api.loadMonster(slug);
  applyCharacter(res, slug);
}

// GM-mode: build the campaign party switcher from a loaded D&D Beyond character's roster.
function buildRosterFrom(res: any, ref: string) {
  activeRef = ref;
  // poke5e (and any source) can ship an explicit roster (Trainer + Pokémon team).
  if (Array.isArray(res.roster) && res.roster.length > 1) {
    roster = res.roster.map((r: any) => ({ id: r.ref, name: r.name, avatar: r.avatar, mine: r.mine }));
    renderRoster();
    // GM view: if the user has more than one trainer remembered, upgrade to the grouped switcher
    // (all trainers + their teams). Fire-and-forget so the single-trainer roster shows instantly.
    if (activeSource === "poke5e") void augmentPoke5eGmRoster();
    return;
  }
  // No roster in this payload: if we're just switching within an existing roster, keep it.
  if (roster.length && roster.some((r) => r.id === ref)) { renderRoster(); return; }
  const camp = res.campaign;
  const myUid = res.userId;
  // GM-mode only: show the party roster when the signed-in user is the campaign's DM.
  const isDM = !!(camp && myUid != null && camp.dmUserId != null && String(camp.dmUserId) === String(myUid));
  if (activeSource === "ddb" && isDM && Array.isArray(camp.characters) && camp.characters.length > 1) {
    roster = camp.characters.map((c: any) => ({
      id: String(c.characterId),
      name: c.characterName || "Character " + c.characterId,
      avatar: c.avatarUrl || undefined,
      mine: myUid != null && String(c.userId) === String(myUid),
    }));
    if (!roster.some((r) => r.id === activeRef)) roster.unshift({ id: activeRef, name: model?.name || "This character", mine: writable });
  } else {
    roster = []; // not the DM, or not a multi-character campaign → no switcher
  }
  renderRoster();
}

// The trainer read key an activeRef belongs to (grouped GM view): a "pmon:<id>@<key>" ref → its
// key; a plain trainer key → itself; otherwise the currently-loaded trainer.
function activeRefTrainerKey(): string {
  const at = activeRef.indexOf("@");
  if (activeRef.startsWith("pmon:") && at >= 0) return activeRef.slice(at + 1);
  if (!activeRef.startsWith("pmon:") && activeRef) return activeRef; // a trainer key
  return poke5eTrainerKey;
}

// GM view for poke5e: replace the single-trainer roster with EVERY remembered trainer, each as a
// header with its team beneath. Only kicks in when >1 trainer is known (else the simple roster
// stays). poke5e has no campaign, so this is the union of trainers the user has loaded/opened.
let augmentSeq = 0;
// Cache the grouped roster keyed by the trainer-key set, so switching between already-known trainers
// doesn't re-fetch every team each time. Cleared by reloadCurrent() / when the key set changes.
let gmRosterCache: { keys: string; grouped: typeof roster } | null = null;
async function augmentPoke5eGmRoster() {
  const keyStr = getPoke5eKeys().slice().sort().join(",");
  let grouped: typeof roster;
  if (gmRosterCache && gmRosterCache.keys === keyStr) {
    grouped = gmRosterCache.grouped; // reuse — the grouped structure (names only) is switch-invariant
  } else {
    const myseq = ++augmentSeq;
    const res = await window.api.poke5eGmRoster(getPoke5eKeys()).catch(() => null);
    if (myseq !== augmentSeq) return; // a newer augment superseded this one (avoid stale roster overwrite)
    if (activeSource !== "poke5e") return; // source may have changed while fetching
    if (!res?.ok || res.trainers.length < 2) return; // single trainer → keep the simple roster
    grouped = [];
    for (const tr of res.trainers) {
      grouped.push({ id: tr.readKey, name: tr.name, kind: "trainer", group: tr.name, writable: tr.writable, mine: tr.writable });
      for (const p of tr.team) grouped.push({ id: `pmon:${p.id}@${tr.readKey}`, name: p.name, kind: "pokemon", group: tr.name, writable: tr.writable });
    }
    gmRosterCache = { keys: keyStr, grouped };
  }
  if (activeSource !== "poke5e") return;
  roster = grouped;
  // Normalise the active ref to the grouped scheme so the current member stays highlighted.
  if (activeRef.startsWith("pmon:") && !activeRef.includes("@") && poke5eTrainerKey) activeRef = `${activeRef}@${poke5eTrainerKey}`;
  else if (!activeRef.startsWith("pmon:") && poke5eTrainerKey && grouped.some((r) => r.id === poke5eTrainerKey)) activeRef = poke5eTrainerKey;
  renderRoster();
}

// Local "working team" filter: poke5e Pokémon the user has hidden from the roster switcher. Keyed
// by pokemon id (stable across the grouped/non-grouped ref schemes). Persisted in the app store.
let pokeHidden = new Set<string>();
const pmonId = (ref: string): string => { const m = /^pmon:([^@]+)/.exec(ref || ""); return m ? m[1] : ""; };
async function loadHidden() {
  const r = await window.api.poke5eHiddenGet().catch(() => null);
  pokeHidden = new Set(r?.ids || []);
}
function toggleHidden(pid: string) {
  if (!pid) return;
  const nowHidden = !pokeHidden.has(pid);
  if (nowHidden) pokeHidden.add(pid); else pokeHidden.delete(pid);
  window.api.poke5eHiddenSet(pid, nowHidden).catch(() => {});
  // Hiding the active Pokémon → fall back to the trainer (or first still-visible entry).
  if (nowHidden && pmonId(activeRef) === pid) {
    const fb = roster.find((r) => !r.id.startsWith("pmon:")) || roster.find((r) => !pokeHidden.has(pmonId(r.id)));
    if (fb) { switchTo(fb.id); return; }
  }
  renderRoster();
}

// The roster switcher is a dropdown anchored under the character/trainer name (scales to a large
// team without a horizontal strip). Hidden entirely for a solo character.
function renderRoster() {
  const toggle = $("rosterToggle") as HTMLButtonElement;
  const menu = $("rosterMenu");
  const wasOpen = !menu.hidden; // preserve open state so an async augment re-render doesn't slam it shut
  if (roster.length < 2) { toggle.hidden = true; menu.innerHTML = ""; closeRosterMenu(); return; }
  toggle.hidden = false;
  const grouped = roster.some((r) => r.kind); // poke5e GM view: trainer headers + team rows
  const isMon = (r: any) => r.id.startsWith("pmon:");
  const isHidden = (r: any) => isMon(r) && pokeHidden.has(pmonId(r.id));
  const activeTrainer = activeRefTrainerKey();

  // A "show in list" checkbox (checked = visible). Toggling it hides/shows without switching character.
  const showChk = (r: any) =>
    `<input type="checkbox" class="rm-chk" data-hide="${esc(pmonId(r.id))}" ${isHidden(r) ? "" : "checked"} title="Show in list" aria-label="Show ${esc(r.name)} in list">`;

  const rowHtml = (r: any): string => {
    if (r.kind === "trainer") {
      const on = activeTrainer === r.id;
      const badge = r.writable ? '<span class="rm-badge rm-own" title="You can edit this trainer">✎</span>' : '<span class="rm-badge" title="Read-only — loaded by read key">read-only</span>';
      return `<button class="rm-row rm-trainer${on ? " active" : ""}" role="option" data-id="${esc(r.id)}"><span class="rc-name">${esc(r.name)}</span>${badge}</button>`;
    }
    const active = r.id === activeRef;
    const av = grouped ? "" : (r.avatar
      ? `<img class="rc-av" src="${esc(r.avatar)}" alt="" />`
      : `<span class="rc-av rc-av-ph" style="background:${badgeColor(r.name)}">${esc((r.name || "?").charAt(0).toUpperCase())}</span>`);
    const star = (!grouped && r.mine) ? '<span class="rc-star" title="Your character">★</span>' : "";
    const check = active ? '<span class="rm-check">✓</span>' : "";
    return `<button class="rm-row${grouped ? " rm-mon" : ""}${active ? " active" : ""}" role="option" aria-selected="${active}" data-id="${esc(r.id)}">${av}<span class="rc-name">${esc(r.name)}</span>${star}${check}${isMon(r) ? showChk(r) : ""}</button>`;
  };

  const visible = roster.filter((r) => !isHidden(r));
  const hidden = roster.filter(isHidden);
  const monTotal = roster.filter(isMon).length;
  const monShown = visible.filter(isMon).length;

  let html = visible.map(rowHtml).join("");
  if (monTotal) html += `<div class="rm-count">${monShown} of ${monTotal} Pokémon shown</div>`;
  if (hidden.length) {
    html += `<button class="rm-hidden-head" id="rmHiddenHead">Hidden (${hidden.length}) ▾</button>` +
      `<div class="rm-hidden" id="rmHiddenList" hidden>${hidden.map(rowHtml).join("")}</div>`;
  }
  menu.innerHTML = html;

  menu.querySelectorAll<HTMLButtonElement>(".rm-row").forEach((b) => {
    b.onclick = () => { closeRosterMenu(); const id = b.dataset.id!; if (id !== activeRef) switchTo(id); };
  });
  menu.querySelectorAll<HTMLInputElement>(".rm-chk").forEach((c) => {
    c.onclick = (ev) => ev.stopPropagation(); // don't switch character when ticking the box
    c.onchange = () => toggleHidden(c.dataset.hide!);
  });
  const hh = document.getElementById("rmHiddenHead");
  if (hh) hh.onclick = (ev) => { ev.stopPropagation(); const l = document.getElementById("rmHiddenList"); if (l) l.hidden = !l.hidden; };

  if (!wasOpen) closeRosterMenu(); // stay closed unless the menu was already open (async re-render)
}

function openRosterMenu() {
  ($("rosterMenu") as HTMLElement).hidden = false;
  const t = $("rosterToggle") as HTMLButtonElement;
  t.setAttribute("aria-expanded", "true"); t.classList.add("on");
  setTimeout(() => document.addEventListener("click", rosterOutside, true), 0);
}
function closeRosterMenu() {
  ($("rosterMenu") as HTMLElement).hidden = true;
  const t = $("rosterToggle") as HTMLButtonElement;
  t.setAttribute("aria-expanded", "false"); t.classList.remove("on");
  document.removeEventListener("click", rosterOutside, true);
}
function rosterOutside(e: MouseEvent) {
  const t = e.target as HTMLElement;
  if (!t.closest("#rosterMenu") && t.id !== "rosterToggle" && t.id !== "charName") closeRosterMenu();
}

// Perform the load for a roster ref WITHOUT touching activeRef/render — the caller decides. Handles
// a trainer key, a same-trainer Pokémon (pmon:<id>), a cross-trainer Pokémon (pmon:<id>@<key>, which
// loads that trainer first), or a DDB character. Updates poke5eTrainerKey for trainer loads so the
// main-process write-back context stays in sync with what's shown.
async function loadRef(ref: string): Promise<any> {
  if (ref.startsWith("pmon:")) {
    const body = ref.slice(5);
    const at = body.indexOf("@");
    if (at >= 0) {
      const id = Number(body.slice(0, at));
      const key = body.slice(at + 1);
      if (key !== poke5eTrainerKey) {
        const tres = await window.api.loadPoke5e(key);
        if (!tres.ok) return tres;
        poke5eTrainerKey = key;
      }
      return await window.api.loadPoke5ePokemon(id);
    }
    return await window.api.loadPoke5ePokemon(Number(body));
  }
  if (activeSource === "poke5e") {
    const r = await window.api.loadPoke5e(ref); // ref is a trainer read key
    if (r.ok) poke5eTrainerKey = ref;
    return r;
  }
  return await window.api.loadCharacter(ref);
}

// Switch the active party member (GM-mode). Serialized via a chain so rapid clicks apply in order
// (last wins) and can't leave the renderer and the main-process write-back context on different
// members — a cross-trainer load mutates shared main state, so ordering matters.
let switchSeq = 0;
let switchChain: Promise<void> = Promise.resolve();
function switchTo(ref: string): Promise<void> {
  const myseq = ++switchSeq;
  const run = () => (myseq === switchSeq ? doSwitch(ref) : Promise.resolve()); // skip superseded clicks
  switchChain = switchChain.then(run, run);
  return switchChain;
}

// Re-read the currently-shown character/Pokémon from its source — picks up changes made elsewhere
// (e.g. HP edited directly on poke5e.app, or a DDB sync). Serialized through the same switch chain.
function reloadCurrent(): Promise<void> {
  if (!activeRef) return Promise.resolve();
  const ref = activeRef;
  const run = async () => {
    setStatus("Reloading…");
    gmRosterCache = null; // a manual reload should re-fetch trainer teams too
    const res = await loadRef(ref);
    if (!res.ok) { setStatus(res.error || "Couldn't reload", true); return; }
    applyCharacter(res, ref);
    setStatus(`Reloaded ${res.model?.name ?? ""}`.trim());
  };
  switchChain = switchChain.then(run, run);
  return switchChain;
}

async function doSwitch(ref: string) {
  const prev = activeRef;
  const prevTrainerKey = poke5eTrainerKey;
  setStatus("Switching…");
  ddbConnected = false;
  ddbBusy = false;
  activeRef = ref;
  renderRoster(); // reflect the selection immediately
  const res = await loadRef(ref);
  if (!res.ok) {
    activeRef = prev;
    // If a cross-trainer load already switched the main context to another trainer, reload the
    // previously-shown member so a later HP edit can't write onto the half-loaded trainer.
    if (poke5eTrainerKey !== prevTrainerKey) await loadRef(prev).catch(() => {});
    renderRoster();
    setStatus((res.error || "Couldn't load that character") + (activeSource === "ddb" ? " (private sheets can't be loaded)" : ""), true);
    return;
  }
  applyCharacter(res, ref);
}

// Apply a loaded character payload (from any source) to the sheet state and render.
function applyCharacter(res: any, ref: string) {
  if (!res.ok) return setStatus(res.error || "Load failed", true);
  model = res.model;
  weapons = res.weapons || [];
  spellcasting = res.spellcasting || null;
  spellSlots = res.spellSlots || [];
  remaining = {};
  for (const s of spellSlots) remaining[s.level] = s.total - s.used;
  hitDice = res.hitDice || null;
  inventory = res.inventory || [];
  pokeMoney = Number((res as any).money) || 0;
  hp = res.hp || null;
  writable = res.writable ?? true;
  defenses = res.defenses || { resist: [], immune: [], vulnerable: [] };
  concentrating = null;
  deathSaves = { success: 0, fail: 0 };
  boundToken = loadBinding(ref); // restore a previously-bound token for this character (if any)
  enabled.clear(); // don't carry a previous character's enabled toggles (Bless, GWM…) onto this one
  lastRollRequest = null; // and don't let Reroll re-fire the previous character's roll
  ($("rerollBtn") as HTMLButtonElement).disabled = true;
  feats = res.feats || [];
  passives = res.passives || [];
  pathInfo = res.path || null;
  storedScores = res.storedScores || null;
  rulesEdition = res.rulesEdition === "2018" ? "2018" : pathInfo?.edition === "2018" ? "2018" : "2024";
  pathPending = null;
  charClassLine = res.className || ""; // subtitle for the printable sheet (DDB sends this)
  pokeMeta = res.poke || null;
  heldItems = Array.isArray(res.heldItems) ? res.heldItems : [];
  pokeTeamCount = Number(res.teamCount) || 0;
  ddbCoins = normalizeCoins(res.currencies);
  evolveTargets = res.evolveTargets || [];
  evolveFrom = res.evolveFrom || null;
  asiPending = res.asiPending || null;
  pokeTrainerName = res.trainerName || "";
  activeConditions = new Map(((res.conditions as any[]) || []).map((c: any) => [c.id, c.level ?? null]));
  acValue = typeof res.ac === "number" ? res.ac : null; // non-DDB sources send AC directly
  hpUndo = null;
  ($("hpUndo") as HTMLButtonElement).disabled = true;
  hitRemaining = (hitDice?.pools ?? []).map((p: any) => p.total - p.used);
  hitPending = hitRemaining.map(() => 0);
  setStatus(`Loaded ${model.name}`);
  rememberLastChar(ref);
  if (res.readKey) { addPoke5eKey(res.readKey); poke5eTrainerKey = res.readKey; } // remember trainer + track the active one
  buildRosterFrom(res, ref);
  ($("sheet") as HTMLElement).hidden = false;
  populateDamageTypes(); // poke5e → 18 Pokémon types; DDB/monster → 5e damage types
  render();
  refreshToggles();
  // VTT-side syncing applies to every source.
  detectAndSyncToken(); // show whether a matching Roll20 token is on the map
  setTimeout(detectAndSyncToken, 3000); // retry once in case the Roll20 game is still loading
  detectTemplateStyle(); // use the prettier D&D-5e roll cards if the game has that sheet
  setTimeout(detectTemplateStyle, 3500);
  refreshSession();
  startTurnPoll(); // alert when it's this character's turn in the tracker
  // DDB-only post-load: auth chip, slot poll, AC scrape off the embedded sheet.
  if (activeSource === "ddb") {
    refreshDdb();
    scheduleDdbRecheck();
    startDdbPoll();
    refreshAc();
  }
}

type DdbState = "checking" | "synced" | "signedin" | "signin";
function setDdbStatus(state: DdbState) {
  const el = $("ddbStatus");
  const text: Record<DdbState, string> = {
    checking: "DDB checking…",
    synced: "DDB synced ✓",
    signedin: "DDB signed in ✓",
    signin: "DDB sign in ↗",
  };
  el.textContent = text[state];
  el.className = "ddb-status " + (state === "synced" || state === "signedin" ? "ok" : state === "signin" ? "off" : "");
}

function applyDdbSlots(slots: any[]) {
  if (!slots || !slots.length) return; // couldn't read slots this time — don't downgrade auth state
  ddbConnected = true;
  for (const s of slots) remaining[s.level] = s.total - s.used;
  setDdbStatus("synced");
  renderSpells();
}

let ddbPoll: ReturnType<typeof setInterval> | null = null;
function startDdbPoll() {
  if (ddbPoll) return;
  ddbPoll = setInterval(async () => {
    if (!model || !writable) return; // read-only: don't let the pane's slots overwrite local tracking
    try {
      // If we're not showing "connected", keep re-checking auth so the chip self-heals
      // (e.g. the user signed in after load, or the first check missed a slow sheet render).
      if (!ddbAuthed) { await refreshDdb(); return; }
      const r = await window.api.ddbPeek();
      if (!r.slots || !r.slots.length) return; // pane not showing spells — leave state as-is
      const changed = r.slots.some((s) => (remaining[s.level] ?? -1) !== s.total - s.used);
      if (changed) applyDdbSlots(r.slots); // reflects slots you spent directly on DDB
    } catch {
      /* ignore transient */
    }
  }, 15000);
}

// Auth is the reliable signal (cobalt token) and resolves as soon as the DDB pane is on a
// dndbeyond origin — it does NOT wait for the character sheet to finish rendering, so a slow
// load can't leave the chip stuck on "sign in". Slot values then sync opportunistically.
async function refreshDdb(): Promise<boolean> {
  setDdbStatus("checking");
  let authed = false;
  try { authed = (await window.api.ddbAuth()).authed; } catch { authed = false; }
  ddbAuthed = authed;
  if (!authed) { ddbConnected = false; setDdbStatus("signin"); return false; }
  // Signed in — reflect that immediately (write-back is available); don't wait on the slower
  // slot sync, which needs the character sheet to finish rendering.
  ddbConnected = true;
  setDdbStatus("signedin");
  try {
    const res = await window.api.ddbSync();
    if (res.ok && res.slots.length) applyDdbSlots(res.slots); // upgrades chip to "synced ✓"
  } catch { /* slots not ready yet — still signed in */ }
  return true;
}

// After a load, the DDB pane may still be navigating/rendering. Re-check a few times so the
// status settles quickly once auth resolves, without waiting for the 15s poll.
let ddbRecheckTimers: ReturnType<typeof setTimeout>[] = [];
function scheduleDdbRecheck() {
  ddbRecheckTimers.forEach(clearTimeout);
  ddbRecheckTimers = [800, 2000, 4000, 8000].map((d) =>
    setTimeout(() => { if (!ddbAuthed) refreshDdb(); }, d),
  );
}

// Status messages show as a toast at the bottom of the sheet and fade on their own (errors linger
// longer). Click to dismiss early. Replaces the old always-visible status row under the loader.
let statusTimer: ReturnType<typeof setTimeout> | null = null;
function setStatus(msg: string, err = false) {
  const s = $("status");
  s.textContent = msg;
  s.className = "status" + (err ? " err" : "") + (msg ? " show" : "");
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = msg ? setTimeout(() => s.classList.remove("show"), err ? 8000 : 4500) : null;
}
$("status").onclick = () => $("status").classList.remove("show");

// A prominent, self-dismissing banner for reminders that shouldn't get lost in the muted status line
// (e.g. the once-per-target STAB note on a multi-attack move). Pass null to clear it.
let stabNoteTimer: ReturnType<typeof setTimeout> | null = null;
function showStabNote(msg: string | null) {
  const el = document.getElementById("stabNote");
  if (!el) return;
  if (stabNoteTimer) { clearTimeout(stabNoteTimer); stabNoteTimer = null; }
  if (!msg) { el.hidden = true; return; }
  const txt = el.querySelector(".sn-txt");
  if (txt) txt.textContent = msg;
  el.hidden = false;
  el.classList.remove("show"); void (el as HTMLElement).offsetWidth; el.classList.add("show"); // restart the entrance
  stabNoteTimer = setTimeout(() => { el.hidden = true; }, 9000);
}

// ---- Session log & statistics -------------------------------------------------
async function refreshSession() {
  try {
    const data = await window.api.sessionSync();
    renderSession(data);
  } catch {
    /* no game / transient */
  }
}

function renderCampaignOptions() {
  const sel = $("logCampaign") as HTMLSelectElement;
  const names: Record<string, string> = sessionData.campaigns || {};
  // every campaign id that appears in the store, plus any named ones
  const ids = new Set<string>(Object.keys(names));
  for (const r of sessionData.records) if (r.campaign) ids.add(r.campaign);
  const label = (id: string) => names[id] || `Campaign ${id}`;
  const opts = [`<option value="__all__">All campaigns</option>`, ...[...ids].map((id) => `<option value="${esc(id)}">${esc(label(id))}</option>`)];
  const want = opts.join("");
  if (sel.innerHTML !== want) sel.innerHTML = want;
  sel.value = logFilter.campaign;
}

let sessionData: { records: any[]; stats: any; currentCampaign?: string | null; campaigns?: Record<string, string> } = { records: [], stats: { players: [] } };
const logFilter = { player: "", d20Only: false, showGM: false, campaign: "__all__" };
let campaignPinned = false; // once we default the campaign filter to the current game, don't override the user
let liveTimer: ReturnType<typeof setInterval> | null = null;

/** Records visible to stats — filtered by selected campaign, and excluding GM rolls by default. */
function statRecords(): any[] {
  return sessionData.records.filter(
    (r) =>
      (logFilter.showGM || !r.isGM) &&
      (logFilter.campaign === "__all__" || (r.campaign ?? null) === logFilter.campaign),
  );
}

function renderSession(data: any) {
  sessionData = data;
  // Default the campaign filter to the game currently open (once), then keep it under user control.
  if (!campaignPinned && data.currentCampaign) { logFilter.campaign = data.currentCampaign; campaignPinned = true; }
  renderCampaignOptions();
  // Keep the player filter dropdown in sync with who has rolled (respecting the GM toggle).
  const sel = $("logPlayer") as HTMLSelectElement;
  const players: string[] = aggregate(statRecords()).players.map((p: any) => p.player);
  const have = [...sel.options].map((o) => o.value).filter(Boolean);
  if (players.length !== have.length || players.some((p) => !have.includes(p))) {
    const cur = sel.value;
    sel.innerHTML = `<option value="">All players</option>` + players.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
    sel.value = players.includes(cur) ? cur : "";
    logFilter.player = sel.value;
  }
  renderStats();
  renderLog();
}

function renderStats() {
  const stats = aggregate(statRecords());
  ($("logMeta") as HTMLElement).textContent = stats.totalRolls ? `${stats.totalRolls} rolls · ${stats.totalNat20}×✦ · ${stats.totalNat1}×✗` : "no rolls yet";
  const st = $("statsTable");
  if (!stats.players.length) { st.innerHTML = `<div class="empty">Open a Roll20 game and roll — this fills from the game chat.</div>`; return; }
  const luckiest = stats.players.reduce((a: any, b: any) => ((b.luck ?? 0) > (a.luck ?? 0) ? b : a), stats.players[0]);
  let h = `<table><thead><tr><th>Player</th><th>Rolls</th><th title="average natural d20 (10.5 is fair)">⌀d20</th><th title="natural 20s">✦</th><th title="natural 1s">✗</th><th title="total damage dealt">Dmg</th></tr></thead><tbody>`;
  for (const p of stats.players) {
    const crown = p === luckiest && (p.luck ?? 0) > 0 ? " 👑" : "";
    h += `<tr><td class="pl">${esc(p.player)}${crown}</td><td>${p.rolls}</td><td>${p.avgD20 ?? "–"}</td><td class="c">${p.nat20 || ""}</td><td class="f">${p.nat1 || ""}</td><td class="dmg-col">${p.damage || ""}</td></tr>`;
  }
  st.innerHTML = h + `</tbody></table>`;
}

function filteredRecords(): any[] {
  return statRecords().filter(
    (r) => (!logFilter.player || r.player === logFilter.player) && (!logFilter.d20Only || r.d20),
  );
}

function renderLog() {
  const log = $("rollLog");
  const recent = filteredRecords().slice(-40).reverse();
  if (!recent.length) {
    log.innerHTML = `<div class="empty">No rolls${logFilter.player || logFilter.d20Only ? " match the filter" : " yet"}.</div>`;
    return;
  }
  log.innerHTML = recent
    .map((r) => {
      const cls = r.crit ? "crit" : r.fumble ? "fumble" : "";
      const badge = r.crit
        ? `<span class="badge nat20">✦20</span>`
        : r.fumble
          ? `<span class="badge nat1">✗1</span>`
          : r.rawD20 != null
            ? `<span class="rawd" title="natural d20">${r.rawD20}</span>`
            : "";
      const who = r.character ? `${esc(r.player)} · ${esc(r.character)}` : esc(r.player);
      const tip = r.breakdown ? ` title="${esc(r.breakdown)}"` : "";
      const dmg = r.damage ? `<span class="lr-dmg" title="damage">${r.damage}⚔</span>` : "";
      return `<div class="logrow ${cls}"${tip}><span class="lr-ts">${esc(r.ts ?? "")}</span><span class="lr-who">${who}</span><span class="lr-name">${esc(r.name)}</span>${badge}${dmg}<span class="lr-tot">${r.total ?? ""}</span></div>`;
    })
    .join("");
}

// Escapes for BOTH text and attribute contexts (quotes included), so a name with a `"` can't
// break out of an attribute value. Single source of truth for HTML escaping in the renderer.
function esc(s: any): string {
  return String(s ?? "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c]!);
}

async function doExport(kind: "json" | "csv-log" | "csv-stats") {
  const res = await window.api.sessionExport(kind);
  if (res.ok) setStatus(`Exported → ${res.path}`);
  else if (!res.canceled) setStatus("Export failed", true);
}

// A Pokémon's header meta line: types / nature / tera / status / bond, plus live chips for any
// HP-/status-gated passive that is currently ON (🛡). Re-run whenever HP or status changes.
function renderPokeChips() {
  if (!pokeMeta) return;
  const bits = [`Level ${model.level}`];
  if (pokeMeta.types.length) bits.push(pokeMeta.types.map(cap).join("/") + (pokeMeta.shiny ? " ✨" : ""));
  if (pokeMeta.nature) bits.push(pokeMeta.nature);
  if (pokeMeta.tera) bits.push("Tera " + cap(pokeMeta.tera));
  // Status is shown (and edited) in the conditions row now — don't duplicate it in the meta line.
  if (pokeMeta.bond.level) bits.push(`Bond ${pokeMeta.bond.level}`);
  for (const p of passives) if (p.cond !== "always" && condActive(p.cond) && !abilityDisabled(p.ability)) bits.push(`🛡 ${p.ability}`);
  const off = loadDisabled();
  for (const n of [...Object.keys(off.moves), ...Object.keys(off.abilities)]) bits.push(`⊘ ${n}`);
  $("meta").textContent = bits.join(" · ");
}

function render() {
  $("charName").textContent = model.name;
  ($("roMode") as HTMLElement).hidden = writable; // badge only when read-only
  const isPoke = activeSource === "poke5e";
  const isPokemon = isPoke && activeRef.startsWith("pmon:"); // a team Pokémon is selected, not the trainer
  ($("keysBtn") as HTMLElement).hidden = !isPoke; // key backup is poke5e-only
  // Remove: for a trainer, forgets it from your list (any trainer). For a Pokémon, permanently
  // removes that Pokémon from the trainer — so only when you own it (write key).
  ($("removeTrainerBtn") as HTMLElement).hidden = !(isPoke && (!isPokemon || writable));
  // Delete (permanent delete_trainer) applies to the TRAINER only — never shown for a Pokémon.
  ($("deleteTrainerBtn") as HTMLElement).hidden = !(isPoke && writable && !isPokemon);
  const rmBtn = $("removeTrainerBtn") as HTMLElement;
  rmBtn.title = isPokemon
    ? "Permanently remove this Pokémon from the trainer on poke5e"
    : "Remove this trainer from your list (stays in poke5e; re-add with its read key)";
  renderEvoBar(isPokemon && writable);
  renderExpBar(isPokemon);
  ($("levelUpBtn") as HTMLElement).hidden = !(isPoke && writable && (model?.level || 1) < MAX_LEVEL);
  renderLevelTodo();
  // Restore-PP (Ether/Elixir): poke5e only, needs a write key. Shown on a Pokémon (restores its own
  // moves) and on the trainer (pick a team Pokémon). If the bag has no PP items, the click says so.
  ($("restorePpBtn") as HTMLElement).hidden = !(activeSource === "poke5e" && writable);
  ($("reloadChar") as HTMLElement).hidden = activeSource === "monster"; // monsters reload via search, not here
  if (!writable) ($("ddbStatus") as HTMLElement).hidden = true; // no source sync to show
  if (pokeMeta) renderPokeChips();
  else $("meta").textContent = `Level ${model.level} · Proficiency ${sgn(model.profBonus)}`;
  ($("initMod") as HTMLElement).textContent = sgn(model.initiative);

  const ab = $("abilities");
  ab.innerHTML = "";
  for (const a of ABILITIES) {
    const { score, mod } = model.abilities[a];
    const el = document.createElement("div");
    el.className = "abil";
    el.innerHTML = `<div class="name">${a}</div><div class="mod">${sgn(mod)}</div><div class="score">${score}</div>`;
    el.onclick = () => doRoll({ kind: "check", key: a });
    ab.appendChild(el);
  }

  const sv = $("saves");
  sv.innerHTML = "";
  for (const a of ABILITIES) {
    const s = model.saves[a];
    sv.appendChild(rollLine(`${a} Save`, s.mod, s.proficient ? "prof" : "", () => doRoll({ kind: "save", key: a }), "", advBadge(s)));
  }

  const sk = $("skills");
  sk.innerHTML = "";
  const specTip = model.specBonus ? `Includes +${model.specBonus} from the trainer's specialisation` : "";
  for (const key of Object.keys(SKILL_NAMES)) {
    const s = model.skills[key];
    if (!s) continue;
    const cls = s.expertise ? "exp" : s.proficient ? "prof" : "";
    sk.appendChild(rollLine(SKILL_NAMES[key]!, s.mod, cls, () => doRoll({ kind: "skill", key }), specTip, advBadge(s)));
  }

  renderVitals();
  renderConditions();
  renderHp();
  renderAttacks();
  renderSpells();
  renderInventory();
  renderHitDice();
  renderRestControl();
  renderFeats();
  renderPath();
  applyFilter();
}

// Compact type labels for the multi-speed chip: walking is bare, others abbreviate.
const SPEED_ABBR: Record<string, string> = { walking: "", swimming: "swim", climbing: "climb", flying: "fly", burrowing: "burrow", hover: "hover" };
function speedModesShort(modes: { type: string; value: number }[]): string {
  return modes.map((m) => { const a = SPEED_ABBR[m.type] ?? m.type; return a ? `${a} ${m.value}` : `${m.value}`; }).join(" · ");
}

function renderVitals() {
  if (!model) return;
  const exh = exhaustionLevel();
  const modes: { type: string; value: number }[] = (model.speeds || []).map((m: { type: string; value: number }) => ({ ...m, value: exhaustionSpeed(m.value, exh, characterRules()) }));
  const multiSpeed = modes.length > 1;
  const speed = exhaustionSpeed(model.speed, exh, characterRules());
  const speedVal = multiSpeed && showAllSpeeds ? speedModesShort(modes) : `${speed} ft${exh ? " ⚠" : ""}`;
  const items: { label: string; value: string | number; key?: string }[] = [
    { label: "AC", value: acValue ?? "—" },
    { label: "Speed", value: speedVal, key: "speed" },
    { label: "Init", value: sgn(model.initiative) },
    { label: "Pass Per", value: model.passives.perception },
    { label: "Pass Inv", value: model.passives.investigation },
    { label: "Pass Ins", value: model.passives.insight },
  ];
  $("vitals").innerHTML = items
    .map((i) => {
      if (i.key === "speed" && multiSpeed) {
        const title = modes.map((m) => `${cap(m.type)} ${m.value} ft`).join(" · ") + ` — click to ${showAllSpeeds ? "collapse" : "show all speeds"}`;
        return `<span class="vital vital-btn" id="speedVital" title="${esc(title)}"><span class="v-label">Speed</span><span class="v-val">${esc(String(i.value))} <span class="v-caret">${showAllSpeeds ? "▴" : "▾"}</span></span></span>`;
      }
      return `<span class="vital"><span class="v-label">${i.label}</span><span class="v-val">${i.value}</span></span>`;
    })
    .join("");
  if (multiSpeed) {
    const el = document.getElementById("speedVital");
    if (el) el.onclick = () => { showAllSpeeds = !showAllSpeeds; try { localStorage.setItem("showAllSpeeds", showAllSpeeds ? "1" : "0"); } catch { /* ignore */ } renderVitals(); };
  }
}

// Conditions: chips you tap to toggle. The list shown depends on the sheet's source — a poke5e
// Pokémon gets poke5e's own status conditions (see renderPoke5eStatus); everything else gets the
// D&D 5e conditions below, which auto-apply their roll effects (Poisoned → disadvantage, etc.) via
// the `condition-<slug>` rules on every roll. D&D Beyond characters also sync to the DDB backend;
// trainers & monsters keep the D&D conditions locally (no backend field to write to).
function renderConditions() {
  if (isPoke5ePokemon()) return renderPoke5eStatus();
  const active = $("condActive");
  const list = $("condList");
  const addBtn = $("condAddBtn") as HTMLButtonElement;
  if (!model) { active.innerHTML = ""; addBtn.hidden = true; return; }
  addBtn.hidden = false;

  // Inline: only the ACTIVE conditions (click the ✕ to clear). Usually empty → near-zero space.
  const on = CONDITIONS.filter((c) => activeConditions.has(c.id));
  const exh = exhaustionLevel();
  active.innerHTML = on
    .map((c) => c.id === EXHAUSTION_ID
      ? `<span class="cond-chip on affects exh-chip" title="${esc(exhaustionTip(exh))}">` +
        `<button class="exh-step" data-step="-1" title="Lower Exhaustion">−</button>Exhaustion ${exh}` +
        `<button class="exh-step" data-step="1" title="Raise Exhaustion"${exh >= EXHAUSTION_MAX ? " disabled" : ""}>+</button>` +
        `<button class="cx" data-id="${c.id}" title="Clear Exhaustion">✕</button></span>`
      : `<button class="cond-chip on${c.effects.length ? " affects" : ""}" data-id="${c.id}" title="Clear ${esc(c.name)}">${esc(c.name)} <span class="cx">✕</span></button>`)
    .join("");
  active.querySelectorAll<HTMLElement>("button.cond-chip, .exh-chip .cx").forEach((chip) => {
    chip.onclick = () => toggleCondition(Number(chip.dataset.id));
  });
  active.querySelectorAll<HTMLElement>(".exh-step").forEach((b) => {
    b.onclick = () => setExhaustion(exh + Number(b.dataset.step));
  });
  addBtn.textContent = on.length ? "＋" : "＋ Condition";

  // The picker popover: the full list, active ones checked. Toggling keeps it open for multi-select.
  list.innerHTML = CONDITIONS
    .map((c) => {
      const isOn = activeConditions.has(c.id);
      const affects = c.effects.length || c.id === EXHAUSTION_ID;
      return `<button class="cond-opt${isOn ? " on" : ""}" data-id="${c.id}"><span class="cond-tick">${isOn ? "✓" : ""}</span>${esc(c.name)}${affects ? '<span class="cond-dot" title="affects your rolls">●</span>' : ""}</button>`;
    })
    .join("");
  list.querySelectorAll<HTMLElement>(".cond-opt").forEach((opt) => {
    opt.onclick = (e) => { e.stopPropagation(); toggleCondition(Number(opt.dataset.id)); };
  });
  renderVitals(); // speed follows the Exhaustion level
}

// Exhaustion has levels (1-6). D&D Beyond reports the level on the condition; a level-less entry
// counts as 1.
function exhaustionLevel(): number {
  if (!activeConditions.has(EXHAUSTION_ID)) return 0;
  const lvl = Math.floor(Number(activeConditions.get(EXHAUSTION_ID))); // from D&D Beyond — keep it a number
  return lvl >= 1 ? Math.min(EXHAUSTION_MAX, lvl) : 1;
}
/** Which edition's character-wide rules apply (Exhaustion, the concentration DC cap). Feats and features
 *  follow their own source book instead; for these D&D Beyond has no edition flag, so take the sheet's
 *  long-rest setting — "recover half Hit Dice" is the 2014 rule — as the character's edition. */
function characterRules(): "2024" | "2014" {
  return hitDice?.longRest === "half" ? "2014" : "2024";
}
function exhaustionTip(level: number): string {
  if (characterRules() === "2024") return `Exhaustion ${level}: −${2 * level} to every d20 Test, −${5 * level} ft speed${level >= EXHAUSTION_MAX ? " — death" : ""}`;
  const bits = ["disadvantage on ability checks"];
  if (level >= 2) bits.push(level >= 5 ? "speed 0" : "speed halved");
  if (level >= 3) bits.push("disadvantage on attacks and saves");
  if (level >= 4) bits.push("HP maximum halved");
  if (level >= 6) bits.push("death");
  return `Exhaustion ${level}: ${bits.join(", ")}`;
}

/** Set the Exhaustion level (0 clears it), syncing to D&D Beyond when connected. */
async function setExhaustion(next: number) {
  const level = Math.max(0, Math.min(EXHAUSTION_MAX, next));
  const prev = exhaustionLevel();
  if (level === prev) return;
  const restore = () => { if (prev) activeConditions.set(EXHAUSTION_ID, prev); else activeConditions.delete(EXHAUSTION_ID); renderConditions(); };
  if (level) activeConditions.set(EXHAUSTION_ID, level); else activeConditions.delete(EXHAUSTION_ID);
  renderConditions();
  ($("condList") as HTMLElement).hidden = true;
  const syncToDdb = activeSource === "ddb" && writable;
  if (syncToDdb) {
    const res = await window.api.ddbSetCondition(EXHAUSTION_ID, level > 0, level || null).catch(() => ({ ok: false, error: "failed" } as any));
    if (!res.ok) { restore(); setStatus(res.error || "Couldn't update Exhaustion on D&D Beyond", true); return; }
  }
  const what = level ? `Exhaustion ${level}` : "Exhaustion cleared";
  setStatus(`${what}${syncToDdb ? " on D&D Beyond ✓" : ""}`);
  if (model?.name) {
    const label = level > prev ? "Condition Gained" : "Condition Cleared";
    const value = level ? `Exhaustion ${level}${level >= EXHAUSTION_MAX ? " (death)" : ""}` : "Exhaustion";
    say(`&{template:default} {{${label}=${value}}}`, model.name);
  }
}

async function toggleCondition(id: number) {
  if (id === EXHAUSTION_ID) return setExhaustion(exhaustionLevel() ? 0 : 1);
  const wasActive = activeConditions.has(id);
  // Optimistic
  if (wasActive) activeConditions.delete(id);
  else activeConditions.set(id, null);
  renderConditions();
  ($("condList") as HTMLElement).hidden = true; // close the picker on select (same as the poke5e list)
  // Only D&D Beyond characters sync conditions to a backend. Trainers & monsters keep them locally —
  // the roll effects still apply and it's still announced to Roll20, but nothing is written back.
  // (poke5e Pokémon use their own status list and never reach here — see setPoke5eStatus.)
  const syncToDdb = activeSource === "ddb" && writable;
  if (syncToDdb) {
    const res = await window.api.ddbSetCondition(id, !wasActive, null).catch(() => ({ ok: false, error: "failed" } as any));
    if (!res.ok) {
      // revert
      if (wasActive) activeConditions.set(id, null); else activeConditions.delete(id);
      renderConditions();
      setStatus(res.error || "Couldn't update condition on D&D Beyond", true);
      return;
    }
  }
  const def = CONDITIONS.find((c) => c.id === id);
  const name = def?.name ?? "condition";
  setStatus(`${name} ${wasActive ? "cleared" : "applied"}${syncToDdb ? " on D&D Beyond ✓" : ""}`);
  // Announce to the Roll20 table. Sent AS the character (speaking-as), so Roll20 prefixes the
  // sender's name itself. A clean, symmetric one-line template — no dice, no repeated name.
  if (model?.name) {
    const label = wasActive ? "Condition Cleared" : "Condition Gained";
    say(`&{template:default} {{${label}=${name}}}`, model.name);
  }
}

// ── poke5e Pokémon status (its own condition list) ─────────────────────────────────────────────
// A poke5e Pokémon has ONE status (its `_status` column), not the D&D 5e condition set. Its sheet
// shows poke5e's status list instead; picking one sets pokeMeta.status (which the roll engine reads
// live) and — with a write key — persists it to poke5e, else it's kept locally.
const isPoke5ePokemon = () => activeSource === "poke5e" && activeRef.startsWith("pmon:");

function renderPoke5eStatus() {
  const active = $("condActive");
  const list = $("condList");
  const addBtn = $("condAddBtn") as HTMLButtonElement;
  if (!model) { active.innerHTML = ""; addBtn.hidden = true; return; }
  addBtn.hidden = false;
  const cur = pokeMeta?.status || "";

  // Inline: the single active status (click ✕ to clear).
  active.innerHTML = cur
    ? `<button class="cond-chip on affects" data-status="${esc(cur)}" title="Clear ${esc(poke5eStatusName(cur))}">${esc(poke5eStatusName(cur))} <span class="cx">✕</span></button>`
    : "";
  active.querySelectorAll<HTMLElement>(".cond-chip").forEach((chip) => { chip.onclick = () => setPoke5eStatus(null); });
  addBtn.textContent = cur ? "＋" : "＋ Condition";

  // Popover: poke5e's statuses, single-select (poke5e holds one). Picking one closes the popover.
  list.innerHTML = POKE5E_STATUSES
    .map((s) => `<button class="cond-opt${s.id === cur ? " on" : ""}" data-status="${esc(s.id)}"><span class="cond-tick">${s.id === cur ? "✓" : ""}</span>${esc(s.name)}</button>`)
    .join("");
  list.querySelectorAll<HTMLElement>(".cond-opt").forEach((opt) => {
    opt.onclick = (e) => { e.stopPropagation(); const sid = opt.dataset.status!; setPoke5eStatus(sid === cur ? null : sid); };
  });
}

async function setPoke5eStatus(statusId: string | null) {
  const prev = pokeMeta?.status || "";
  const next = statusId || "";
  ($("condList") as HTMLElement).hidden = true; // single-select: pick and close
  if (prev === next || !pokeMeta) return;
  // Optimistic: update the live status the roll engine + header read, and re-render what depends on it.
  pokeMeta.status = next;
  renderConditions();
  renderPokeChips();
  renderSpells(); // move badges / status roll-mods re-evaluate against the new status
  if (writable) {
    const pid = pmonId(activeRef);
    const res = pid
      ? await window.api.poke5eSetStatus(Number(pid), statusId).catch(() => ({ ok: false, error: "failed" } as any))
      : { ok: false, error: "No Pokémon loaded" };
    if (!res.ok) {
      pokeMeta.status = prev; // revert
      renderConditions(); renderPokeChips(); renderSpells();
      setStatus(res.error || "Couldn't update status on poke5e", true);
      return;
    }
  }
  const changed = next ? `${poke5eStatusName(next)} applied` : `${poke5eStatusName(prev)} cleared`;
  setStatus(`${changed}${writable ? " on poke5e ✓" : ""}`);
  if (model?.name) {
    const label = next ? "Condition Gained" : "Condition Cleared";
    say(`&{template:default} {{${label}=${next ? poke5eStatusName(next) : poke5eStatusName(prev)}}}`, model.name);
  }
}

/** The `condition-<slug>` rule ids for currently-active conditions — merged into every roll's
 *  enabled toggles so their effects (dis/advantage) apply automatically. */
function activeConditionRuleIds(): string[] {
  const ids: string[] = [];
  for (const c of CONDITIONS) if (activeConditions.has(c.id) && c.effects.length) ids.push(`condition-${c.slug}`);
  return ids;
}

// AC comes from the DDB sheet DOM (always correct there); the pane may still be rendering, so retry.
async function refreshAc(tries = 6) {
  const res = await window.api.ddbReadAc().catch(() => ({ ac: null }));
  if (res.ac != null) { acValue = res.ac; renderVitals(); return; }
  if (tries > 0) setTimeout(() => refreshAc(tries - 1), 1500);
}

function renderHp() {
  const sec = sectionEl("hp");
  if (!hp) { sec.hidden = true; return; }
  sec.hidden = false;
  const pct = hp.max > 0 ? Math.max(0, Math.min(100, (hp.current / hp.max) * 100)) : 0;
  const fill = $("hpFill");
  fill.style.width = pct + "%";
  fill.className = "hp-fill" + (hp.current <= 0 ? " dead" : hp.current <= hp.max * 0.25 ? " low" : "");
  $("hpText").textContent = `${hp.current} / ${hp.max}` + (hp.temp > 0 ? `  +${hp.temp} temp` : "");
  const tempEl = $("hpTemp") as HTMLInputElement;
  if (document.activeElement !== tempEl) tempEl.value = hp.temp ? String(hp.temp) : "";
  renderDefenses();
  renderConcentration();
  renderDeathSaves();
  renderBindToken();
  updateHpMeta();
}

// Defenses block. A poke5e Pokémon shows its TYPE MATCHUP (weak/resist/immune derived from its own
// type(s) via the type chart); a D&D Beyond / monster sheet shows its damage resistances / immunities
// / vulnerabilities. Both use the same chip language so the two systems read consistently.
function renderDefenses() {
  const el = $("defenses");
  const monTypes = (pokeMeta?.types ?? []).filter(Boolean);
  if (isPoke5ePokemon() && monTypes.length) {
    el.innerHTML = typeMatchupHtml(monTypes);
    el.hidden = !el.innerHTML;
    return;
  }
  const parts: string[] = [];
  if (defenses.immune.length) parts.push(`<span class="def immune" title="No damage">Immune: ${defenses.immune.map(cap).join(", ")}</span>`);
  if (defenses.resist.length) parts.push(`<span class="def resist" title="Half damage">Resist: ${defenses.resist.map(cap).join(", ")}</span>`);
  if (defenses.vulnerable.length) parts.push(`<span class="def vuln" title="Double damage">Vulnerable: ${defenses.vulnerable.map(cap).join(", ")}</span>`);
  el.innerHTML = parts.join("");
  el.hidden = !parts.length;
}

// Build the poke5e type-matchup chips (Weak ×4/×2 · Resist ×½/×¼ · Immune ×0) with type-colour dots.
// The types come from the fixed 18-type set (typeMatchup only emits POKE_TYPES), so the `var(--t-…)`
// dot and chip text are never attacker-controlled.
function typeMatchupHtml(types: string[]): string {
  const m = typeMatchup(types);
  const chip = (t: string, mult: string, cls: string) =>
    `<span class="def ${cls}"><span class="tdot" style="background:var(--t-${t})"></span>${cap(t)} <span class="mx">${mult}</span></span>`;
  const grp = (label: string, title: string, list: string[], mult: string, cls: string) =>
    list.length ? `<span class="def-grp" title="${title}"><span class="def-lab">${label}</span>${list.map((t) => chip(t, mult, cls)).join("")}</span>` : "";
  // poke5e caps effectiveness — Vulnerable ×2 · Resist ×½ · Immune ×0 (no ×4/×¼).
  return [
    grp("Vulnerable", "Takes double damage (×2)", m.vulnerable, "×2", "weak"),
    grp("Resist", "Takes half damage (×½)", m.resist, "×½", "resist"),
    grp("Immune", "Takes no damage (×0)", m.immune, "×0", "immune"),
  ].filter(Boolean).join("");
}

// Concentration chip — set when you cast a concentration spell; click to drop.
function renderConcentration() {
  const el = $("concentration");
  if (!concentrating) { el.hidden = true; el.innerHTML = ""; return; }
  el.hidden = false;
  el.innerHTML = `<span class="conc-dot" title="Concentration">C</span> Concentrating: <b>${esc(concentrating.name)}</b> <button id="concEnd" class="mini-btn" title="Drop concentration">drop</button>`;
  ($("concEnd") as HTMLButtonElement).onclick = () => { concentrating = null; renderConcentration(); setStatus("Concentration dropped"); };
}

// Death saves — appear at 0 HP. Pips are click-to-set; the Roll button posts a d20 to Roll20.
function renderDeathSaves() {
  const el = $("deathSaves");
  if (!hp || hp.current > 0) { el.hidden = true; el.innerHTML = ""; if (deathSaves.success || deathSaves.fail) deathSaves = { success: 0, fail: 0 }; return; }
  el.hidden = false;
  const pips = (n: number, cls: string) => Array.from({ length: 3 }, (_, i) => `<span class="ds-pip ${cls} ${i < n ? "on" : ""}" data-kind="${cls}" data-i="${i}"></span>`).join("");
  const state = deathSaves.fail >= 3 ? `<b class="ds-dead">DEAD</b>` : deathSaves.success >= 3 ? `<b class="ds-stable">STABLE</b>` : "";
  el.innerHTML =
    `<span class="ds-label">Death Saves</span>` +
    `<span class="ds-group" title="Successes">${pips(deathSaves.success, "succ")}</span>` +
    `<span class="ds-group" title="Failures">${pips(deathSaves.fail, "fail")}</span>` +
    `<button id="dsRoll" class="mini-btn" title="Roll a death saving throw into Roll20">Roll d20</button> ${state}`;
  el.querySelectorAll<HTMLElement>(".ds-pip").forEach((p) => {
    p.onclick = () => {
      const i = Number(p.dataset.i), kind = p.dataset.kind as "succ" | "fail";
      const cur = kind === "succ" ? deathSaves.success : deathSaves.fail;
      const next = cur === i + 1 ? i : i + 1; // click the last-filled pip to unset it
      if (kind === "succ") deathSaves.success = next; else deathSaves.fail = next;
      renderDeathSaves();
    };
  });
  ($("dsRoll") as HTMLButtonElement).onclick = rollDeathSave;
}

// Post a plain d20 death save to Roll20 (players mark the result on the pips themselves).
async function rollDeathSave() {
  await detectTemplateStyle(); // the Roll20 pane may be on another game since the character loaded
  const msg = templateStyle === "sheet"
    ? `&{template:simple} {{rname=Death Saving Throw}} {{mod=+0}} {{r1=[[1d20]]}}`
    : `&{template:default} {{name=Death Saving Throw}} {{Roll=[[1d20]]}}`;
  say(msg, model?.name);
  setStatus("Death save rolled — mark success (≥10) or failure (<10); nat 20 = regain 1 HP");
}

// Bind HP tracking to one specific Roll20 token (disambiguates identical NPCs). Roll20's Jumpgate
// engine hides the on-map selection, so we present a picker of the map's tokens to choose from.
async function toggleBindToken() {
  if (boundToken) { boundToken = null; saveBinding(); renderBindToken(); setStatus("Token unbound — HP tracks locally"); return; }
  const res = await window.api.r20ListTokens().catch(() => ({ ok: false, tokens: [] as any[] }));
  if (!res.ok || !res.tokens.length) { setStatus("No tokens found — open your Roll20 game map first", true); return; }
  showBindPicker(res.tokens);
}

function showBindPicker(tokens: { id: string; name: string; charName?: string | null; bar1: string; bar1max: string; x: number; y: number }[]) {
  let el = document.getElementById("bindPicker");
  if (!el) { el = document.createElement("div"); el.id = "bindPicker"; el.className = "bind-picker"; el.hidden = true; document.body.appendChild(el); }
  const myName = (model?.name || "").toLowerCase();
  const sorted = [...tokens].sort(
    (a, b) => (b.name.toLowerCase() === myName ? 1 : 0) - (a.name.toLowerCase() === myName ? 1 : 0) || a.name.localeCompare(b.name),
  );
  el.innerHTML = sorted
    .map((tk) => {
      const hpStr = tk.bar1 != null && tk.bar1 !== "" ? `${esc(tk.bar1)}${tk.bar1max ? "/" + esc(tk.bar1max) : ""}` : "—";
      return `<div class="bp-row" data-id="${esc(tk.id)}" data-name="${esc(tk.name)}" data-charname="${esc(tk.charName || "")}"><span class="bp-name">${esc(tk.name)}</span><span class="bp-meta">HP ${hpStr} · @${tk.x},${tk.y}</span></div>`;
    })
    .join("");
  const menu = el;
  // The picker is position:fixed (so the HP card's overflow:hidden can't clip it), which means it
  // must be re-pinned to the button whenever the sheet scrolls or the window resizes — otherwise it
  // stays put in the viewport while the button scrolls away.
  const reposition = () => {
    const rr = ($("moreBtn") as HTMLElement).getBoundingClientRect();
    menu.style.left = Math.min(rr.left, window.innerWidth - 260) + "px";
    menu.style.top = rr.bottom + 4 + "px";
  };
  const onOutside = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest("#bindPicker") && !(e.target as HTMLElement).closest("#bindToken, #moreBtn")) cleanup();
  };
  const cleanup = () => {
    menu.hidden = true;
    document.removeEventListener("click", onOutside, true);
    window.removeEventListener("scroll", reposition, true);
    window.removeEventListener("resize", reposition);
  };
  reposition();
  menu.hidden = false;
  menu.querySelectorAll<HTMLElement>(".bp-row").forEach((row) => {
    row.onclick = async () => {
      boundToken = { id: row.dataset.id!, name: row.dataset.name!, charName: row.dataset.charname || null };
      saveBinding(); // remember this binding for the character (survives restart / rename / map change)
      cleanup();
      renderBindToken();
      setStatus(`HP bound to “${boundToken.name}” — damage/heal now drives just that token`);
      if (hp) window.api.r20SetTokenHpById(boundToken.id, hp.current, hp.max, hp.temp > 0 ? hp.temp : undefined).catch(() => {}); // push current HP (+temp only if present)
      await maybeSyncNameToRoll20(); // poke5e is the source of truth → offer to push its name into Roll20
    };
  });
  setTimeout(() => {
    document.addEventListener("click", onOutside, true);
    // capture=true so scroll on an inner scroll container is caught (scroll events don't bubble).
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
  }, 0);
}

function renderBindToken() {
  const b = $("bindToken") as HTMLButtonElement;
  if (boundToken) { b.textContent = `⚔ Unbind “${boundToken.name}”`; b.classList.add("on"); b.title = "Stop driving this token's HP"; }
  else { b.textContent = "⚔ Bind HP to a token…"; b.classList.remove("on"); b.title = "Bind HP to a specific Roll20 token — so multiple same-named NPCs track separately"; }
  // A poke5e Pokémon with no token bound pulses (here and on the ⋯ button that hides this item) until one is.
  const needs = activeSource === "poke5e" && activeRef.startsWith("pmon:") && !boundToken;
  b.classList.toggle("needs-bind", needs);
  if (needs) b.textContent = "⚔ Bind a Roll20 token to this Pokémon…";
  const more = $("moreBtn") as HTMLElement;
  more.classList.toggle("needs-bind", needs);
  more.title = needs ? "No Roll20 token is bound to this Pokémon — open this menu to bind one" : "Character actions";
}

// poke5e is the source of truth for character names. When a poke5e Pokémon is bound to a Roll20
// token whose name differs, offer to push the poke5e name into Roll20 — renaming BOTH the token
// (so HP-by-name matching stays aligned) and the character it represents (so the chat speaker shows
// the poke5e name). Confirm each time, since it mutates the Roll20 game.
async function maybeSyncNameToRoll20() {
  if (activeSource !== "poke5e" || !boundToken || !model?.name) return;
  const pokeName = String(model.name).trim();
  // Sync if EITHER the token OR its represented character (the chat speaker, e.g. "002 - Ivysaur")
  // differs from the poke5e name — not just the token, or a mismatched character never gets fixed.
  const charName = boundToken.charName ? String(boundToken.charName).trim() : "";
  if (!pokeName || (pokeName === boundToken.name && (!charName || pokeName === charName))) return;
  const fromLabel = charName && charName !== boundToken.name ? `“${boundToken.name}” (character “${charName}”)` : `“${boundToken.name}”`;
  const ok = window.confirm(
    `poke5e is the source of truth for names.\n\nRename this Roll20 token and its character from ${fromLabel} to “${pokeName}”?`,
  );
  if (!ok) return;
  const res = await window.api.r20RenameToken(boundToken.id, pokeName).catch(() => null);
  if (res?.ok) {
    boundToken.name = pokeName; // keep the binding + HP-by-name matching aligned to the new name
    boundToken.charName = pokeName;
    saveBinding();
    renderBindToken();
    const changed = [res.token === true ? "token" : "", res.character === true ? "character" : ""].filter(Boolean);
    setStatus(changed.length ? `Renamed Roll20 ${changed.join(" & ")} to “${pokeName}” (from poke5e)` : `Roll20 already named “${pokeName}”`);
  } else {
    const why = res?.charBlocked ? "you don't control that character" : res?.reason || res?.charErr || res?.tokenErr || "rename failed";
    setStatus(`Couldn't sync name to Roll20: ${why}`, true);
  }
}

// Write HP back to D&D Beyond (damage taken + temp), optimistic with revert on failure.
// Serializes the async DDB writes so rapid Damage/Heal/Undo clicks apply in order (no lost
// update, no out-of-order confirm clobbering a newer value). The optimistic UI update stays
// immediate; only the network write + reconcile is queued.
let hpChain: Promise<void> = Promise.resolve();

function commitHp(removed: number, temp: number, recordUndo = true) {
  if (!hp) return;
  const prevR = hp.removed, prevT = hp.temp;
  if (recordUndo && (prevR !== removed || prevT !== temp)) {
    hpUndo = { removed: prevR, temp: prevT };
    ($("hpUndo") as HTMLButtonElement).disabled = false;
  }
  hp.removed = removed; hp.temp = temp; hp.current = hp.max - removed;
  renderHp();
  // A Pokémon's HP-gated ability badges (⚡ Blaze at ≤25%) and passive chips (🛡 Multiscale at full)
  // depend on live HP%, so re-render them when HP changes — otherwise they'd only update on reload.
  if (pokeMeta) { renderSpells(); renderPokeChips(); }
  const run = () => hpWrite(removed, temp, prevR, prevT);
  hpChain = hpChain.then(run, run); // keep the chain alive even if a prior write threw
}

async function hpWrite(removed: number, temp: number, prevR: number, prevT: number) {
  // Read-only sheets (public characters, monsters): HP is already applied locally by commitHp —
  // skip the source write-back entirely, but still sync the Roll20 token (a VTT action).
  if (writable && activeSource === "poke5e") {
    // poke5e write-back: HP is already applied locally; save it to poke5e (trainer or Pokémon).
    if (!hp) return;
    const res = await window.api.poke5eSetHp(hp.current, hp.max).catch(() => ({ ok: false } as any));
    // Revert local HP on failure (unless a newer click superseded us), so the sheet never shows a
    // value poke5e didn't store — matching the DDB path below.
    if (!res.ok) {
      const stillLatest = hp.removed === removed && hp.temp === temp;
      if (stillLatest) {
        hp.removed = prevR; hp.temp = prevT; hp.current = hp.max - prevR;
        renderHp();
      }
      setStatus(res.error || "Couldn't save HP to poke5e", true);
      return;
    }
  } else if (writable) {
    const res = await window.api.ddbSetHp(removed, temp).catch(() => ({ ok: false } as any));
    if (!hp) return;
    // Only reconcile/revert if this is still the latest intended state — a newer click may have
    // superseded us while the request was in flight; don't clobber it.
    const stillLatest = hp.removed === removed && hp.temp === temp;
    if (!res.ok) {
      if (stillLatest) {
        hp.removed = prevR; hp.temp = prevT; hp.current = hp.max - prevR;
        renderHp();
        setStatus(res.error || res.message || "Couldn't update HP — sign in to the D&D Beyond pane", true);
      }
      return;
    }
    if (!stillLatest) return;
    if (typeof res.removed === "number") { hp.removed = res.removed; hp.current = hp.max - res.removed; }
    if (typeof res.temp === "number") hp.temp = res.temp;
    renderHp();
  } else if (!hp) {
    return;
  }
  // Push HP to a Roll20 token bar. If the GM has BOUND a specific token, drive exactly that one
  // (so multiple identically-named NPCs don't all get clobbered). Otherwise, a writable PC (unique
  // name) syncs by name; a read-only monster with no bound token stays local-only.
  // Only drive the token's blue (temp) bar when the character actually HAS temp HP (fill), or just
  // SPENT it (prevT > 0 → clear). If temp is and was 0, pass undefined so we never blank a bar the
  // token uses for something else (AC/speed) on a character that never uses temp HP.
  const tempArg = hp.temp > 0 ? hp.temp : prevT > 0 ? 0 : undefined;
  let tokenNote = "";
  if (boundToken) {
    let tk = await window.api.r20SetTokenHpById(boundToken.id, hp.current, hp.max, tempArg).catch(() => null);
    // Auto-rebind: if the bound token's id is gone (map change / deleted+recreated), re-resolve by
    // its name among the tokens you control on the current page. Exactly one match → rebind + retry.
    if (tk?.reason === "token-gone" && boundToken) {
      const list = await window.api.r20ListTokens().catch(() => ({ ok: false, tokens: [] as any[] }));
      const matches = (list.tokens || []).filter((t) => t.name === boundToken!.name);
      if (matches.length === 1) {
        boundToken = { id: matches[0].id, name: matches[0].name };
        saveBinding();
        tk = await window.api.r20SetTokenHpById(boundToken.id, hp.current, hp.max, tempArg).catch(() => null);
        if (tk?.ok) tk = { ...tk, rebound: true } as any;
      }
    }
    const reason = tk?.reason === "not-controlled" ? "you don't control this token" : tk?.reason === "token-gone" ? "token not on this map — re-bind it" : tk?.reason || "not updated";
    tokenNote = tk?.ok ? ` · ⚔ ${boundToken.name} ✓${(tk as any).rebound ? " (re-bound)" : ""}` : ` · ⚔ ${boundToken.name}: ${reason}`;
  } else if (writable && model?.name) {
    const tk = await window.api.r20SetTokenHp(model.name, hp.current, hp.max, tempArg).catch(() => null);
    tokenSync = tk;
    if (tk?.ok) tokenNote = " · Roll20 token ✓";
    else if (tk && tk.found > 0 && tk.linked) tokenNote = " · token bar is linked (edit on the sheet)";
    // Tokens matched by name but every one was skipped because you don't control them.
    else if (tk && tk.found > 0 && (tk.blocked ?? 0) > 0 && (tk.wrote ?? 0) === 0) tokenNote = " · Roll20 token: you don't control it";
    updateHpMeta();
  }
  const where = !writable ? "(local)" : activeSource === "poke5e" ? "on poke5e ✓" : "on D&D Beyond ✓";
  setStatus(`HP ${hp.current}/${hp.max}${hp.temp ? ` (+${hp.temp} temp)` : ""} ${where}${tokenNote}`);
}

// Show whether a matching Roll20 token is being kept in sync, next to the HP heading.
let tokenSync: { ok?: boolean; found: number; bar?: string; linked?: boolean } | null = null;
let boundToken: { id: string; name: string; charName?: string | null } | null = null; // a specific Roll20 token HP is bound to
function updateHpMeta() {
  const el = $("hpMeta") as HTMLElement;
  const bits: string[] = [];
  if (hp && hp.current <= 0) bits.push("unconscious");
  else if (hp && hp.current <= hp.max * 0.25) bits.push("bloodied");
  if (tokenSync?.found) bits.push(tokenSync.linked ? "⚔ token (linked)" : tokenMismatch ? `⚔ token ${tokenMismatch} ≠ sheet` : "⚔ token synced");
  el.textContent = bits.join(" · ");
}

// On load / entering a game, detect the matching token so the HP card shows its sync state.
// We DON'T overwrite the token here (you may have changed it in Roll20) — the app pushes to the
// token only when you actively change HP via the Damage/Heal controls. We just flag a mismatch.
let tokenMismatch: string | null = null;
let myTokenIds: string[] = []; // the character's Roll20 token ids, for "your turn" matching
async function detectAndSyncToken() {
  if (!model?.name || !hp) { tokenSync = null; myTokenIds = []; return; }
  const res = await window.api.r20FindToken(model.name, hp.max).catch(() => null);
  if (!res?.ok || !res.tokens.length) { tokenSync = { found: 0 }; tokenMismatch = null; myTokenIds = []; updateHpMeta(); return; }
  myTokenIds = res.tokens.map((t) => t.id).filter(Boolean);
  tokenSync = { found: res.tokens.length, linked: res.tokens.every((t) => t.linked) };
  const tok = res.tokens[0];
  tokenMismatch = !tok.linked && String(tok.value) !== String(hp.current) ? `${tok.value}/${tok.max}` : null;
  updateHpMeta();
}

// Pick the roll-card style based on the open Roll20 game — the D&D 5e sheet's templates render as
// clean cards; without it we fall back to the universal (plainer) default template.
async function detectTemplateStyle() {
  // poke5e is a non-D&D-5e context. A Pokémon Roll20 campaign has NONE of the D&D 5e rolltemplates
  // (atkdmg / simple / spell) — verified live — so any card we emit with them renders as an EMPTY
  // chat message (rolls included, not just announcements). Force Roll20's built-in `default`
  // template, which renders in any campaign. (Detection can wrongly report "sheet" if the campaign's
  // Pokémon sheet happens to define some unrelated sheet-rolltemplate-* class.)
  if (activeSource === "poke5e") { templateStyle = "default"; return; }
  const res = await window.api.roll20SheetStyle().catch(() => ({ style: "default" as const }));
  templateStyle = res.style;
}

// The rolltemplate to use for a no-dice ANNOUNCEMENT (item use, utility move). poke5e campaigns
// frequently have the D&D `atkdmg` template (so dice rolls render) but NOT `simple` — which made
// text-only announcements render as an empty card. Use the universal `default` template for poke5e
// announcements so they always show; D&D 5e keeps its nicer `simple` card.
function announceTemplate(line: string, ...rows: [string, string][]): string {
  if (activeSource !== "poke5e" && templateStyle === "sheet") return `&{template:simple} {{rname=${line}}}`;
  // A title-only `default` card can render empty, so give it a row when there's something to say.
  return `&{template:default} {{name=${line}}}` + rows.map(([k, v]) => ` {{${k}=${v}}}`).join("");
}

// Watch the Roll20 turn order and alert when it becomes this character's turn.
let turnPoll: ReturnType<typeof setInterval> | null = null;
let lastTurnTop: string | null = null;
function startTurnPoll() {
  if (turnPoll) return;
  turnPoll = setInterval(async () => {
    if (!model || !myTokenIds.length) return;
    const top = await window.api.r20TurnTop().catch(() => null);
    if (!top || !top.id) return;
    if (top.id === lastTurnTop) return; // only fire on a change of whose turn it is
    lastTurnTop = top.id;
    if (myTokenIds.includes(top.id)) {
      window.api.notify("⚔ Your turn!", `${model.name}, you're up in initiative.`).catch(() => {});
      setStatus(`⚔ It's your turn! (${model.name})`);
    }
  }, 4000);
}

async function applyHp(kind: "damage" | "heal") {
  if (!hp) return;
  const amtEl = $("hpAmount") as HTMLInputElement;
  const raw = Math.max(0, Math.floor(Number(amtEl.value) || 0));
  if (!raw) return;
  let removed = hp.removed, temp = hp.temp;
  if (kind === "heal") {
    removed = Math.max(0, removed - raw); // healing can't exceed max
    amtEl.value = "";
    await commitHp(removed, temp);
    return;
  }
  // Damage: apply resistance/immunity/vulnerability for the chosen type, then temp HP soak.
  const type = ($("hpDamageType") as HTMLSelectElement).value; // "" = untyped
  let d = raw;
  let effect = "";
  if (type) {
    if (activeSource === "poke5e") {
      // Pokémon type effectiveness (standard chart) vs the defender's type(s). A Pokémon has types
      // (super-effective ×2/×4, resisted ×½/×¼, immune ×0); a trainer is typeless → ×1 (no change).
      let mult = typeMultiplier(type, pokeMeta?.types ?? []);
      // Type Master's Storing Power: one step more resistant to the chosen type (×2 → ×1, ×1 → ×½).
      if (mult > 0 && passives.some((p) => p.ability === "Storing Power" && p.effect === `resistance to ${type}`)) mult /= 2;
      d = Math.floor(d * mult);
      const lbl = effectivenessLabel(mult);
      if (lbl) effect = ` — ${cap(type)}: ${lbl}`;
    } else {
      if (defenses.immune.includes(type)) { d = 0; effect = ` — immune to ${cap(type)}`; }
      else if (defenses.resist.includes(type)) { d = Math.floor(d / 2); effect = ` — ${cap(type)} resisted (halved)`; }
      else if (defenses.vulnerable.includes(type)) { d = d * 2; effect = ` — vulnerable to ${cap(type)} (doubled)`; }
    }
  }
  const dmgTaken = d; // post-defense damage actually taken — drives the concentration DC
  if (temp > 0) { const absorbed = Math.min(temp, d); temp -= absorbed; d -= absorbed; } // temp HP soaks first
  removed = Math.min(hp.max, removed + d);
  amtEl.value = "";
  await commitHp(removed, temp);
  if (dmgTaken > 0) setStatus(`Took ${dmgTaken} damage${effect}`);
  // Concentration: taking damage forces a CON save (DC 10 or half the damage, whichever higher; max 30 in 2024).
  if (concentrating && hp.current > 0 && dmgTaken > 0) promptConcentration(dmgTaken);
  if (hp.current <= 0 && concentrating) { concentrating = null; renderConcentration(); } // 0 HP drops concentration
}

// On taking damage while concentrating, auto-roll the CON save into Roll20 and show the DC.
function promptConcentration(dmgTaken: number) {
  if (!concentrating) return;
  let dc = Math.max(10, Math.floor(dmgTaken / 2));
  if (characterRules() === "2024") dc = Math.min(30, dc); // 2024 caps it at DC 30
  setStatus(`Concentration! CON save DC ${dc} to keep ${concentrating.name}`, true);
  doRoll({ kind: "save", key: "CON" }); // one-click: post the CON save
}

// One Rest menu for every source. poke5e has its own rest rules (HP/PP/status); D&D Beyond and
// monsters spend Hit Dice and restore slots. Hidden when there's nothing a rest would change.
function renderRestControl() {
  const isPoke = activeSource === "poke5e";
  const pools = hitDice?.pools ?? [];
  ($("shortRestBtn") as HTMLElement).hidden = !isPoke;
  ($("longRestBtn") as HTMLElement).hidden = !isPoke;
  ($("pokecentreBtn") as HTMLElement).hidden = !isPoke || !(pokeTeamCount > 0 || isPoke5ePokemon());
  ($("shortRest") as HTMLElement).hidden = isPoke || !pools.length;
  ($("longRest") as HTMLElement).hidden = isPoke;
  const lrNote = $("longRest").querySelector("small");
  if (lrNote) lrNote.textContent = `HP, slots, ${hitDice?.longRest === "half" ? "half" : "all"} Hit Dice`;
  ($("restWrap") as HTMLElement).hidden = !(isPoke || pools.length || spellSlots.length);
}

function renderHitDice() {
  const sec = sectionEl("rests");
  const box = $("hitDice");
  const pools: any[] = hitDice?.pools ?? [];
  if (!pools.length) { sec.hidden = true; return; }
  sec.hidden = false;
  const pendingTotal = hitPending.reduce((a, b) => a + b, 0);
  const metaBits = [`${sgn(hitDice.conMod)} CON each${hitDice.healMultiplier > 1 ? " · ×2 Periapt" : ""}`];
  if (pendingTotal) metaBits.push(`${pendingTotal} spent — take the short rest to finish`);
  ($("restMeta") as HTMLElement).textContent = metaBits.join(" · ");
  box.innerHTML = pools
    .map((p, idx) => {
      const rem = hitRemaining[idx] ?? 0;
      const pend = hitPending[idx] ?? 0;
      let pips = "";
      for (let i = 0; i < p.total; i++) {
        // full = still available; spent (empty) this rest gets a distinct "staged" look until committed.
        const staged = i >= rem && i < rem + pend;
        pips += `<span class="pip hd ${i < rem ? "full" : staged ? "staged" : ""}" data-pool="${idx}" data-i="${i}"></span>`;
      }
      return `<div class="hd-row"><span class="hd-label">${esc(p.cls)} d${p.die} <span class="hd-left">${rem}/${p.total}</span></span><span class="pips">${pips}</span><span class="hd-heal">${esc(hitDieHealFormula(p.die, hitDice.conMod, hitDice.healMultiplier))}</span></div>`;
    })
    .join("");
  box.querySelectorAll<HTMLElement>(".pip.hd").forEach((pip) => {
    pip.title = pip.classList.contains("full") ? "Spend this Hit Point Die — rolls the healing in Roll20 and applies it" : pip.classList.contains("staged") ? "Spent this rest — click to un-spend (its healing stays; use ↶ on HP to undo it)" : "Spent";
    pip.onclick = () => {
      const idx = Number(pip.dataset.pool);
      if (pip.classList.contains("full")) spendHitDie(idx);
      else if (pip.classList.contains("staged")) {
        // Correct a mis-click before committing. The die was already rolled and healed, so its HP stays;
        // the HP ↶ Undo reverts the heal if wanted.
        hitRemaining[idx] = (hitRemaining[idx] ?? 0) + 1;
        hitPending[idx] = Math.max(0, (hitPending[idx] ?? 0) - 1);
        renderHitDice();
        setStatus("Hit Point Die un-spent — its healing is still applied (↶ on HP undoes it)");
      }
    };
  });
}

// Spend one Hit Point Die (2024 Short Rest): roll it in Roll20, read the result back and heal by exactly
// that much — the same number the table sees. The die stays staged until "Short rest" commits the spent
// dice to D&D Beyond (with DDB's own auto-healing off, so it isn't rolled and healed twice).
function spendHitDie(idx: number) {
  const pool = hitDice?.pools?.[idx];
  if (!pool) return;
  const rem = hitRemaining[idx] ?? 0;
  if (rem <= 0) { setStatus(`No ${pool.cls} Hit Point Dice left`, true); return; }
  hitRemaining[idx] = rem - 1;
  hitPending[idx] = (hitPending[idx] ?? 0) + 1;
  renderHitDice();
  const formula = hitDieHealFormula(pool.die, hitDice.conMod, hitDice.healMultiplier);
  sendRoll({ kind: "damage", key: `Hit Point Die (${pool.cls} d${pool.die})`, baseDamage: formula, hitDie: true }, (total) => {
    if (typeof total !== "number" || !hp) {
      setStatus("Couldn't read the Hit Point Die result from Roll20 — add it with + Heal", true);
      return;
    }
    commitHp(Math.max(0, hp.removed - total), hp.temp);
    setStatus(`Hit Point Die: +${total} HP (${pool.cls} d${pool.die})`);
  });
}

// "Display in VTT" — post a thing's wording to the Roll20 table as an info card (formatting +
// sanitization happen in main via the pure displayCard). Attributed to the active character.
function doDisplay(name: string, body: string, meta?: string, label?: string) {
  window.api.displayInVtt({ name, body, meta, label, speakingAs: model?.name })
    .catch((e) => ({ ok: false, error: String(e) }))
    .then((r) => showSent(`📖 ${name}`, r));
}

// --- Send feedback ---------------------------------------------------------------------------------
// Every message Conduit posts to Roll20 reports back here, so nothing fails silently: a small pill says
// whether it arrived as sent, was re-sent plainer (the game showed the card blank), wasn't seen in chat,
// or never went out (no game open).
type Sent = { ok: boolean; error?: string; delivery?: "card" | "default" | "plain" | "unconfirmed"; fellBack?: boolean };
let sentTimer: ReturnType<typeof setTimeout> | null = null;
function showSent(what: string, r: Sent | null | undefined) {
  const el = $("sendPill");
  const d = r?.ok ? r.delivery ?? "card" : "failed";
  const text = {
    card: `✓ Sent to Roll20 · ${what}`,
    default: `✓ Sent to Roll20 · ${what} — as a plain card (this game can't show D&D cards)`,
    plain: `✓ Sent to Roll20 · ${what} — as text (the card showed blank)`,
    unconfirmed: `? ${what} was sent but hasn't appeared in chat — check Roll20`,
    failed: `✕ Not sent · ${what} — ${r?.error || "open a Roll20 game first"}`,
  }[d];
  el.textContent = text;
  el.className = `send-pill show ${d}`;
  if (sentTimer) clearTimeout(sentTimer);
  sentTimer = setTimeout(() => el.classList.remove("show"), d === "card" ? 2500 : 7000);
}
/** What a chat message is about, for the pill: its card title, else its first field or text. */
function sentLabel(message: string): string {
  const m = /\{\{(?:r?name)=([^}]*)\}\}/.exec(message) ?? /\{\{([^=}]+)=/.exec(message);
  const label = (m?.[1] ?? message.replace(/^\/w\s+gm\s+/, "")).trim();
  return label.length > 48 ? label.slice(0, 47) + "…" : label || "message";
}
/** Post a message to the Roll20 chat and report how it went. Never throws. */
async function say(message: string, speakingAs?: string): Promise<Sent> {
  const r = await window.api.roll20Say(message, speakingAs).catch((e) => ({ ok: false, error: String(e) }));
  showSent(sentLabel(message), r);
  return r;
}

// --- Hover detail tooltip -------------------------------------------------------------------------
// Shows a move/ability/weapon's full wording on hover, so it can be read in the app WITHOUT pushing it
// to Roll20. One shared floating card, re-pointed at whatever row is hovered and flipped above/below
// to stay on-screen. pointer-events:none keeps it from stealing the hover (mouseleave of the row hides
// it); it also hides on scroll so it never floats detached from its row.
let tipEl: HTMLDivElement | null = null;
function tipNode(): HTMLDivElement {
  if (!tipEl) {
    tipEl = document.createElement("div");
    tipEl.className = "hovertip";
    tipEl.hidden = true;
    document.body.appendChild(tipEl);
    window.addEventListener("scroll", hideTip, true);
    // Any click means the user is acting (e.g. casting, which rebuilds the row under a stationary
    // cursor) — drop the hover card so it can't linger with stale content.
    document.addEventListener("click", hideTip, true);
  }
  return tipEl;
}
function hideTip() { if (tipEl) tipEl.hidden = true; }
function showTipFor(anchor: HTMLElement, html: string) {
  const t = tipNode();
  t.innerHTML = html;
  t.hidden = false;
  const pad = 8;
  const r = anchor.getBoundingClientRect();
  const tw = t.offsetWidth, th = t.offsetHeight;
  const left = Math.min(Math.max(pad, r.left), Math.max(pad, window.innerWidth - tw - pad));
  let top = r.bottom + 6; // below the row by default…
  if (top + th + pad > window.innerHeight && r.top - th - 6 > pad) top = r.top - th - 6; // …flip above if tight
  t.style.left = `${Math.round(left)}px`;
  t.style.top = `${Math.round(top)}px`;
}
/** Attach a rich hover tooltip (HTML) to an element. No-op when there's nothing to show. */
function attachTip(el: HTMLElement, html: string) {
  if (!html) return;
  el.addEventListener("mouseenter", () => showTipFor(el, html));
  el.addEventListener("mouseleave", hideTip);
}
/** D&D Beyond wording arrives as HTML (<p>, <strong>, entities…). Flatten it to plain text with
 *  paragraph breaks for the tooltip (which escapes and renders pre-wrap). DOMParser builds an inert
 *  document — nothing in it loads or runs. Plain text passes through unchanged. */
function htmlToTipText(raw: string): string {
  if (!/[<&]/.test(raw)) return raw;
  const doc = new DOMParser().parseFromString(raw, "text/html");
  doc.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
  doc.querySelectorAll("p, div, li, tr, h1, h2, h3, h4, h5, h6").forEach((el) => {
    if (el.tagName === "LI") el.prepend("• ");
    el.append("\n");
  });
  return (doc.body.textContent || "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Build tooltip HTML for a move/spell/ability: bold name, a muted meta line, the full wording, and
 *  (optionally) how it scales at higher levels. Returns "" when there's no wording/meta to show. */
function detailTipHtml(d: { name: string; meta?: string; description?: string; higher?: string }): string {
  const body = htmlToTipText((d.description || "").trim());
  const meta = (d.meta || "").trim();
  const higher = htmlToTipText((d.higher || "").trim());
  if (!body && !meta && !higher) return "";
  let h = `<div class="ht-name">${esc(d.name)}</div>`;
  if (meta) h += `<div class="ht-meta">${esc(meta)}</div>`;
  if (body) h += `<div class="ht-body">${esc(body)}</div>`;
  if (higher) h += `<div class="ht-higher"><span>Higher levels:</span> ${esc(higher)}</div>`;
  return h;
}

/** A compact 📖 button that displays a thing's wording — or null when there's no wording to show. */
function makeDisplayBtn(thing: { name: string; description?: string; meta?: string; label?: string }): HTMLButtonElement | null {
  const body = (thing.description || "").trim();
  if (!body) return null;
  const btn = document.createElement("button");
  btn.className = "mini-btn display-btn";
  btn.textContent = "📖";
  btn.title = `Display “${thing.name}” wording in Roll20`;
  btn.onclick = (e) => { e.stopPropagation(); doDisplay(thing.name, body, thing.meta, thing.label); };
  return btn;
}

/** Wrap a primary roll-line with 0+ trailing mini buttons (2H, 📖 Display …). Returns the primary
 *  element unchanged when there are no extras, so rows without wording keep their simple layout. */
function rowWithActions(primary: HTMLElement, extras: (HTMLButtonElement | null)[]): HTMLElement {
  const btns = extras.filter(Boolean) as HTMLButtonElement[];
  if (!btns.length) return primary;
  const wrap = document.createElement("div");
  wrap.className = "line-actions";
  primary.classList.add("grow");
  wrap.appendChild(primary);
  for (const b of btns) wrap.appendChild(b);
  return wrap;
}

function renderAttacks() {
  hideTip(); // rebuilding rows drops their mouseleave handlers; dismiss any leftover tooltip
  const sec = sectionEl("attacks");
  const box = $("attacks");
  box.innerHTML = "";
  if (!weapons.length) { sec.hidden = true; return; }
  sec.hidden = false;
  for (const w of weapons) {
    const dmg = w.damageMod ? `${w.damageDice}${w.damageMod >= 0 ? "+" : ""}${w.damageMod}` : w.damageDice;
    const b = document.createElement("button");
    b.className = "roll-line atk";
    // Save-based action (breath weapon, …) shows its DC instead of a to-hit; otherwise the attack bonus.
    const left = w.save ? `<span class="dmg">${esc(w.save.ability)} DC ${esc(w.save.dc)}</span>` : `<span class="mod">${sgn(w.attackMod)}</span>`;
    const twoHint = w.versatileDamage ? ` <span class="two-hint">(2H ${esc(w.versatileDamage)})</span>` : "";
    b.innerHTML = `<span class="label"><span class="dot ${w.proficient ? "prof" : ""}"></span>${esc(w.name)}</span>` +
      `<span class="atk-nums">${left}<span class="dmg">${esc(dmg)} ${esc(w.damageType || "")}${twoHint}</span></span>`;
    b.onclick = () => sendRoll(weaponReq(w));
    // Versatile weapon → a "2H" button that rolls the two-handed die (same to-hit / mod).
    let two: HTMLButtonElement | null = null;
    if (w.versatileDamage) {
      two = document.createElement("button");
      two.className = "mini-btn two-hand";
      two.textContent = "2H";
      two.title = `Roll two-handed (${w.versatileDamage})`;
      two.onclick = () => sendRoll(weaponReq({ ...w, name: `${w.name} (2H)`, damageDice: w.versatileDamage }, true));
    }
    const meta = [w.damageType, w.range].filter(Boolean).join(" · ");
    const display = makeDisplayBtn({ name: w.name, description: w.description, meta, label: "Weapon" });
    attachTip(b, detailTipHtml({ name: w.name, meta, description: w.description }));
    box.appendChild(rowWithActions(b, [two, display]));
  }
}

// Build a roll request for a rollable item (heal potion / offensive consumable). Utility → null.
function itemReq(it: any): any | null {
  if (it.kind === "heal" && it.dice) return { kind: "damage", key: `${it.name} (heal)`, baseDamage: it.dice };
  if (it.kind === "damage" && it.dice) return { kind: "damage", key: it.name, baseDamage: it.dice, damageType: it.damageType };
  return null;
}

function renderFeats() {
  const sec = sectionEl("features");
  const box = $("features");
  if (!feats.length) { sec.hidden = true; box.innerHTML = ""; return; }
  sec.hidden = false;
  box.innerHTML = "";
  for (const f of feats) {
    const el = document.createElement("div");
    const off = abilityDisabled(f.name);
    el.className = "feat" + (off ? " feat-off" : "");
    const head = document.createElement("div");
    head.className = "feat-head";
    const nm = document.createElement("div");
    nm.className = "feat-name";
    nm.textContent = f.name;
    if (off) { const t = document.createElement("span"); t.className = "stag off"; t.textContent = "DISABLED"; t.title = off; nm.append(" ", t); }
    head.appendChild(nm);
    const tog = disableToggle("abilities", f.name);
    if (tog) head.appendChild(tog);
    const disp = makeDisplayBtn({ name: f.name, description: f.description, label: "Ability" });
    if (disp) head.appendChild(disp);
    el.appendChild(head);
    if (f.description) {
      const d = document.createElement("div");
      d.className = "feat-desc";
      d.textContent = f.description;
      el.appendChild(d);
    }
    box.appendChild(el);
  }
}

// The trainer's money (₽) control for the Inventory section. Editable when we hold the write key;
// commits on change to poke5e via update_trainer (optimistic, reverts on failure). Trainer-level only.
function moneyControl(): HTMLElement {
  const row = document.createElement("div");
  row.className = "money-row";
  row.innerHTML =
    `<span class="money-label">Money</span>` +
    `<span class="money-amt"><span class="cur">₽</span><input id="moneyInput" class="money-input" type="number" min="0" step="1" aria-label="Trainer money"${writable ? "" : " disabled"} /></span>` +
    (writable
      ? `<span class="money-adjust"><input id="moneyAmt" class="money-amt-in" type="number" min="1" step="1" placeholder="Amount" aria-label="Amount to add or subtract"><button id="moneyAdd" class="mini-btn money-btn">＋ Add</button><button id="moneySub" class="mini-btn money-btn">− Subtract</button></span>`
      : "");
  const input = row.querySelector("#moneyInput") as HTMLInputElement;
  input.value = String(pokeMoney);
  // Write a new absolute total to poke5e (optimistic; reverts + reports on failure).
  const save = async (next: number, label: string) => {
    const val = Math.max(0, Math.round(next));
    if (val === pokeMoney) { input.value = String(pokeMoney); return; }
    const prev = pokeMoney;
    pokeMoney = val; input.value = String(val); // optimistic
    const r = await window.api.poke5eSetMoney(val).catch(() => ({ ok: false } as any));
    if (r?.ok) setStatus(`${label} — ₽${val.toLocaleString()} ✓`);
    else { pokeMoney = prev; input.value = String(prev); setStatus(r?.error || "Couldn't save money to poke5e", true); }
  };
  if (writable) {
    input.addEventListener("change", () => save(Number(input.value) || 0, "Money set"));
    const amtEl = row.querySelector("#moneyAmt") as HTMLInputElement;
    // ＋ Add / − Subtract a specified amount, so you don't have to hand-calculate the new total.
    const adjust = (sign: 1 | -1) => {
      const amt = Math.max(0, Math.round(Number(amtEl.value) || 0));
      if (!amt) { setStatus("Enter an amount to add or subtract", true); return; }
      save(pokeMoney + sign * amt, sign > 0 ? `Added ₽${amt.toLocaleString()}` : `Subtracted ₽${amt.toLocaleString()}`);
      amtEl.value = "";
    };
    (row.querySelector("#moneyAdd") as HTMLElement).onclick = () => adjust(1);
    (row.querySelector("#moneySub") as HTMLElement).onclick = () => adjust(-1);
  }
  return row;
}

// ---- D&D Beyond currency bar (the five coins) ----
const COIN_ORDER: (keyof Coins)[] = ["pp", "gp", "ep", "sp", "cp"];
const COIN_LABEL: Record<keyof Coins, string> = { pp: "PP", gp: "GP", ep: "EP", sp: "SP", cp: "CP" };
function normalizeCoins(c: any): Coins {
  const n = (x: any) => Math.max(0, Math.floor(Number(x) || 0));
  return { cp: n(c?.cp), sp: n(c?.sp), ep: n(c?.ep), gp: n(c?.gp), pp: n(c?.pp) };
}
/** Apply a currency change to D&D Beyond (coin-transaction endpoint): `add` for the ± adjuster (deltas),
 *  `set` for the direct-edit fields (absolute). Optimistic; reverts + reports on failure. */
async function applyCurrency(op: { set?: Partial<Coins>; add?: Partial<Coins> }, optimistic: Coins, label: string) {
  const prev = ddbCoins;
  ddbCoins = normalizeCoins(optimistic); // optimistic
  renderInventory();
  const r = await window.api.ddbCurrency(op).catch(() => ({ ok: false } as any));
  if (r?.ok && r.currencies) { ddbCoins = normalizeCoins(r.currencies); renderInventory(); setStatus(`${label} ✓ (saved to D&D Beyond)`); }
  else { ddbCoins = prev; renderInventory(); setStatus(r?.error || "Couldn't save currency to D&D Beyond", true); }
}
/** The DDB currency control: per-coin direct-set inputs plus an "add/remove N of a coin" adjuster. */
function currencyControl(): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "cur-bar";
  const canWrite = activeSource === "ddb" && writable;
  const coinInputs = COIN_ORDER
    .map((k) => `<label class="cur-coin"><span class="cur-k">${COIN_LABEL[k]}</span><input class="cur-in" data-coin="${k}" type="number" min="0" step="1" value="${ddbCoins[k]}"${canWrite ? "" : " disabled"} aria-label="${COIN_LABEL[k]}"></label>`)
    .join("");
  let html = `<div class="cur-head"><span>Currency</span></div><div class="cur-coins">${coinInputs}</div>`;
  if (canWrite) {
    const opts = COIN_ORDER.map((k) => `<option value="${k}"${k === "gp" ? " selected" : ""}>${COIN_LABEL[k]}</option>`).join("");
    html += `<div class="cur-adjust"><input id="curAmt" class="cur-amt" type="number" min="1" step="1" placeholder="Amount" aria-label="Amount to add or remove"><select id="curCoin" class="cur-sel" aria-label="Coin">${opts}</select><button id="curAdd" class="mini-btn cur-btn">＋ Add</button><button id="curRem" class="mini-btn cur-btn">− Remove</button></div>`;
  }
  wrap.innerHTML = html;
  if (canWrite) {
    wrap.querySelectorAll<HTMLInputElement>(".cur-in").forEach((inp) => {
      inp.addEventListener("change", () => {
        const k = inp.dataset.coin as keyof Coins;
        const v = Math.max(0, Math.floor(Number(inp.value) || 0));
        if (v === ddbCoins[k]) { inp.value = String(ddbCoins[k]); return; }
        applyCurrency({ set: { [k]: v } }, { ...ddbCoins, [k]: v }, `${COIN_LABEL[k]} set to ${v}`);
      });
    });
    const amtEl = wrap.querySelector("#curAmt") as HTMLInputElement;
    const coinEl = wrap.querySelector("#curCoin") as HTMLSelectElement;
    const adjust = (sign: 1 | -1) => {
      const k = (coinEl.value || "gp") as keyof Coins;
      const amt = Math.max(0, Math.floor(Number(amtEl.value) || 0));
      if (!amt) { setStatus("Enter an amount to add or remove", true); return; }
      applyCurrency({ add: { [k]: sign * amt } }, { ...ddbCoins, [k]: Math.max(0, ddbCoins[k] + sign * amt) }, `${sign > 0 ? "Added" : "Removed"} ${amt} ${COIN_LABEL[k]}`);
      amtEl.value = "";
    };
    (wrap.querySelector("#curAdd") as HTMLElement).onclick = () => adjust(1);
    (wrap.querySelector("#curRem") as HTMLElement).onclick = () => adjust(-1);
  }
  return wrap;
}

function renderInventory() {
  const sec = sectionEl("items");
  const box = $("items");
  box.innerHTML = "";
  // Viewing a Pokémon → the "Items" section shows that Pokémon's HELD ITEMS (its own list), not the
  // trainer bag. (The trainer bag shows here when the trainer is selected.)
  if (activeSource === "poke5e" && activeRef.startsWith("pmon:")) { renderHeldItems(sec, box); return; }
  // The DDB inventory manager is DDB-only; the poke5e "Add item" picker shows for owned trainers.
  const canAddPoke = activeSource === "poke5e" && writable;
  // Money is a TRAINER-level field (not per-Pokémon), shown/edited here to mirror poke5e's Inventory tab.
  const isTrainer = activeSource === "poke5e" && !activeRef.startsWith("pmon:");
  const isDdbChar = activeSource === "ddb" && !!model; // a loaded DDB character → show the currency bar
  ($("manageItems") as HTMLElement).hidden = activeSource !== "ddb";
  ($("addPokeItem") as HTMLElement).hidden = !canAddPoke;
  // Keep the section visible for a poke5e trainer even with an empty bag — for the money control and
  // (when owned) the Add button; otherwise there's no way to re-add a fully-removed item. Same for a
  // DDB character, so the currency bar always shows.
  if (!inventory.length && !canAddPoke && !isTrainer && !isDdbChar) { sec.hidden = true; return; }
  sec.hidden = false;
  if (isDdbChar) box.appendChild(currencyControl()); // coins at the top of the DDB inventory
  if (isTrainer) box.appendChild(moneyControl()); // ₽ at the top of the bag
  if (!inventory.length) {
    ($("itemMeta") as HTMLElement).textContent = "";
    box.insertAdjacentHTML("beforeend", `<div class="empty-note">No items in the bag yet${canAddPoke ? " — use ＋ Add item." : "."}</div>`);
    return;
  }
  const rollableCount = inventory.filter((it) => (it.kind === "heal" || it.kind === "damage") && it.quantity > 0).length;
  ($("itemMeta") as HTMLElement).textContent = rollableCount ? `${rollableCount} rollable` : "";
  // A–Z, so a long bag is scannable. Rows at ×0 don't sit among the stock: a poke5e item is deleted
  // from the bag at 0 (a brief "used up · Undo" row stands in for it); elsewhere (D&D Beyond keeps
  // the row) they collect in a collapsed "Used up" group at the bottom, where + restocks them.
  const sorted = [...inventory].sort(byName);
  const usedUp: any[] = [];
  for (const it of sorted) {
    if (it.consumable && it.quantity <= 0) {
      if (activeSource === "poke5e") { const g = usedUpGhost(it); if (g) box.appendChild(g); }
      else usedUp.push(it);
      continue;
    }
    box.appendChild(itemRow(it));
  }
  if (!box.querySelector(".item-row") && !usedUp.length) // every bag row was at ×0
    box.insertAdjacentHTML("beforeend", `<div class="empty-note">The bag is empty${canAddPoke ? " — use ＋ Add item." : "."}</div>`);
  if (usedUp.length) {
    const grp = document.createElement("details");
    grp.className = "used-up";
    grp.open = usedUpOpen;
    grp.ontoggle = () => { if (!($("search") as HTMLInputElement).value.trim()) usedUpOpen = grp.open; }; // a search opening it isn't the user's choice
    grp.innerHTML = `<summary>Used up (${usedUp.length})</summary>`;
    for (const it of usedUp) grp.appendChild(itemRow(it));
    box.appendChild(grp);
  }
}

const byName = (a: { name?: string }, b: { name?: string }) =>
  String(a.name || "").localeCompare(String(b.name || ""), undefined, { sensitivity: "base", numeric: true });

let usedUpOpen = false;
// poke5e bag rows that just hit ×0 (and were deleted on poke5e), keyed by row id → when the Undo lapses.
const emptiedRows = new Map<number, number>();
const UNDO_MS = 8000;

// A poke5e bag row was just taken to ×0 here (Use, −, Throw, a PP item): offer Undo for a few seconds.
function noteEmptied(it: any) {
  if (activeSource !== "poke5e" || it?.rowId == null || it.quantity > 0) return;
  const key = Number(it.rowId), until = Date.now() + UNDO_MS;
  emptiedRows.set(key, until);
  setTimeout(() => {
    if (emptiedRows.get(key) !== until) return;
    emptiedRows.delete(key);
    inventory = inventory.filter((x: any) => x !== it);
    renderInventory(); applyFilter();
  }, UNDO_MS + 50);
}

// The stand-in for a poke5e item that was just used up: "Potion — used up · Undo" for a few seconds,
// then nothing (the row is gone from poke5e). Undo puts one back.
function usedUpGhost(it: any): HTMLElement | null {
  const until = emptiedRows.get(Number(it.rowId));
  if (until == null || until < Date.now()) return null; // an old ×0 row from poke5e: just hide it
  const row = document.createElement("div");
  row.className = "item-row used-up-ghost";
  row.innerHTML = `<div class="roll-line item noroll reference"><span class="label">${esc(it.name)}</span><span class="atk-nums"><span class="item-note">used up${writable ? " · removed from bag" : ""}</span></span></div>`;
  const undo = mkMini("Undo", () => undoUsedUp(it, undo as HTMLButtonElement), `Put one ${it.name} back in the bag`);
  undo.classList.add("use-btn");
  row.appendChild(undo);
  return row;
}

async function undoUsedUp(it: any, btn: HTMLButtonElement) {
  btn.disabled = true;
  emptiedRows.delete(Number(it.rowId));
  if (!writable) { // read-only trainer: counts are local-only anyway
    it.quantity = 1; if (it.entries?.[0]) it.entries[0].quantity = 1;
    renderInventory(); applyFilter(); return;
  }
  setStatus(`Putting ${it.name} back…`);
  const r = await window.api.poke5eRestoreItem({ itemId: it.itemId, customName: it.customName, note: it.note }).catch(() => null);
  if (!r?.ok) { setStatus(r?.error || `Couldn't put ${it.name} back`, true); btn.disabled = false; return; }
  if (Array.isArray(r.inventory)) inventory = r.inventory;
  else { it.quantity = 1; if (it.entries?.[0]) it.entries[0].quantity = 1; }
  renderInventory(); applyFilter();
  setStatus(`${it.name} ×1 back in the bag ✓`);
}

// Where a quantity change is saved, for the item buttons' tooltips (" on D&D Beyond", " from your poke5e bag" …).
function qtyWhere(prep = "in"): string {
  if (!writable) return " (this sheet only — not saved)";
  if (activeSource === "ddb") return " on D&D Beyond";
  if (activeSource === "poke5e") return ` ${prep} your poke5e bag`;
  return "";
}

// One bag/inventory row: label (rolls if rollable), quantity stepper + Use/Throw, Display in VTT.
function itemRow(it: any): HTMLElement {
  const rollable = it.kind === "heal" || it.kind === "damage";
  // Consumables (and any stackable) get quantity controls + a Use action; equipment is reference.
  const managed = it.consumable || it.quantity > 1;
  const row = document.createElement("div");
  row.className = "item-row";

  // Main label / roll target. Rollable items roll on click (no consume — preview/reroll).
  const label = document.createElement(rollable ? "button" : "div");
  // Usable consumables read as active (white); only pure reference gear is dimmed.
  const isReference = !rollable && !it.consumable;
  label.className = "roll-line item" + (rollable ? "" : " noroll") + (isReference ? " reference" : "");
  let nums = "";
  if (it.kind === "heal") nums = `<span class="dmg heal">${esc(it.dice)}</span>`;
  else if (it.kind === "damage") nums = `<span class="dmg">${esc(it.dice)}${it.damageType ? " " + esc(it.damageType) : ""}</span>`;
  else {
    const note = it.attuned ? "attuned" : it.magic ? "magic" : "";
    nums = `<span class="item-note">${esc(it.typeName)}${note ? " · " + note : ""}</span>`;
  }
  // Poké Balls get their own art inline, so the bag shows which ball each row is at a glance.
  const isBall = String(it.itemType || "").toLowerCase() === "pokeball";
  const ballIcon = isBall ? `<span class="ball-icon" aria-hidden="true">${ballSvg(it.itemId, { title: it.name })}</span>` : "";
  const recent = it.itemId ? recentAdds.get(String(it.itemId)) : undefined;
  const badge = recent && recent.until > Date.now() ? `<span class="new-badge">${recent.isNew ? "new" : `+${recent.add}`}</span>` : "";
  label.innerHTML = `<span class="label">${ballIcon}${esc(it.name)}${badge}</span><span class="atk-nums">${nums}</span>`;
  if (rollable) (label as HTMLButtonElement).onclick = () => sendRoll(itemReq(it));
  row.appendChild(label);

  // Quantity stepper + Use, for consumables / stackables.
  if (managed) {
    const ctl = document.createElement("div");
    ctl.className = "item-ctl";
    const where = qtyWhere();
    const minus = mkMini("−", () => adjustItemQty(it, -1), `Decrease quantity${where}`);
    const count = document.createElement("span");
    count.className = "item-qty";
    count.textContent = `×${it.quantity}`;
    const plus = mkMini("+", () => adjustItemQty(it, +1), `Increase quantity${where}`);
    ctl.append(minus, count, plus);
    if (String(it.itemType || "").toLowerCase() === "pokeball") {
      // A Poké Ball → throw it directly: roll the Animal Handling catch check to Roll20 and
      // decrement THIS ball. (The Pokédex "Catch…" flow still uses the full card to record a species.)
      const th = mkMini("Throw", () => throwBallFromBag(it), "Throw this ball — rolls Animal Handling to Roll20 and uses one");
      th.classList.add("use-btn");
      if (it.quantity <= 0) (th as HTMLButtonElement).disabled = true;
      ctl.appendChild(th);
    } else if (it.consumable && it.usable !== false) {
      const pp = isPpItem(it) ? ppItemSpec(it.itemId) : null;
      const shows = activeSource === "poke5e" ? `${it.healFlat ? ` (heals ${it.healFlat} HP)` : ""} with its effect` : "";
      const tip = pp
        ? `Use — restores ${pp.restore} PP to ${pp.scope === "all" ? "all moves of a Pokémon you choose" : "one move (choose the Pokémon and move)"}; takes one from the bag once used`
        : `Use one — ${rollable ? `rolls ${it.dice} to Roll20` : `announces it${shows} in Roll20`} and takes one${qtyWhere("from")}`;
      const use = mkMini("Use", () => useItem(it), tip);
      use.classList.add("use-btn");
      if (it.quantity <= 0) (use as HTMLButtonElement).disabled = true;
      ctl.appendChild(use);
    }
    if (it.quantity <= 0) (minus as HTMLButtonElement).disabled = true;
    row.appendChild(ctl);
  }

  // 📖 Display in VTT — pushes the item's wording to the table (items carry their note/description).
  const disp = makeDisplayBtn({ name: it.name, description: it.note || it.description || it.snippet, meta: it.typeName, label: "Item" });
  if (disp) { disp.classList.add("item-mini"); row.appendChild(disp); }

  return row;
}

// Held items for the active Pokémon (its own per-Pokémon list). Shown in the "Items" section when a
// Pokémon is selected; owned trainers get ＋ Add / ✕ remove, read-only viewers just see the list.
function renderHeldItems(sec: HTMLElement, box: HTMLElement) {
  const canWrite = activeSource === "poke5e" && writable;
  ($("manageItems") as HTMLElement).hidden = true;   // DDB-only control
  ($("addPokeItem") as HTMLElement).hidden = true;    // held items use their own inline Add button
  if (!heldItems.length && !canWrite) { sec.hidden = true; return; } // read-only + nothing held → hide
  sec.hidden = false;
  ($("itemMeta") as HTMLElement).textContent = heldItems.length ? `${heldItems.length} held` : "";
  if (!heldItems.length) {
    box.insertAdjacentHTML("beforeend", `<div class="empty-note">No held items${canWrite ? " — use ＋ Add held item." : "."}</div>`);
  }
  for (const h of [...heldItems].sort(byName)) {
    const row = document.createElement("div");
    row.className = "item-row";
    const label = document.createElement("div");
    label.className = "roll-line item noroll";
    label.innerHTML = `<span class="label">${esc(h.name)}</span><span class="atk-nums"><span class="item-note">${esc(cap(h.type))}</span></span>`;
    row.appendChild(label);
    if (canWrite) {
      const rm = mkMini("✕", () => removeHeldItemUi(h), `Remove ${h.name}`);
      rm.classList.add("use-btn");
      row.appendChild(rm);
    }
    const disp = makeDisplayBtn({ name: h.name, description: h.note, meta: cap(h.type), label: "Held item" });
    if (disp) { disp.classList.add("item-mini"); row.appendChild(disp); }
    attachTip(row, detailTipHtml({ name: h.name, meta: cap(h.type), description: h.note })); // hover for wording
    box.appendChild(row);
  }
  if (canWrite) {
    const add = document.createElement("button");
    add.className = "mini-btn add-held";
    add.textContent = "＋ Add held item";
    add.onclick = () => openItemPicker("held");
    box.appendChild(add);
  }
}

async function removeHeldItemUi(h: HeldItem) {
  const pid = pmonId(activeRef); if (!pid) return;
  setStatus(`Removing ${h.name}…`);
  const r = await window.api.poke5eRemoveHeldItem(Number(pid), h.rowId).catch(() => null);
  if (!r?.ok) { setStatus(r?.error || "Couldn't remove held item", true); return; }
  heldItems = Array.isArray(r.heldItems) ? r.heldItems : heldItems.filter((x) => x.rowId !== h.rowId);
  renderInventory();
  setStatus(`Removed ${h.name} ✓`);
}

async function addHeldItemUi(it: { id: string; name: string }) {
  if (itemPickerBusy) return;
  const pid = pmonId(activeRef);
  if (!pid) { setStatus("Select a Pokémon first", true); return; }
  itemPickerBusy = true;
  setStatus(`Giving ${it.name}…`);
  const r = await window.api.poke5eAddHeldItem(Number(pid), it.id).catch(() => null);
  itemPickerBusy = false;
  if (!r?.ok) { setStatus(r?.error || "Couldn't add held item", true); return; }
  heldItems = Array.isArray(r.heldItems) ? r.heldItems : heldItems;
  renderInventory();
  setStatus(`${it.name} is now held ✓ (saved to poke5e)`);
  closeItemPicker();
}

function mkMini(text: string, onclick: () => void, title = ""): HTMLButtonElement {
  const b = document.createElement("button");
  b.className = "mini-btn item-mini";
  b.textContent = text;
  if (title) b.title = title;
  b.onclick = (e) => { e.stopPropagation(); onclick(); };
  return b;
}

// Use one consumable. Optimistic + responsive: roll/announce immediately and decrement on
// D&D Beyond in the background (adjustItemQty updates the local count instantly and reverts if
// the write fails). We trust the local quantity rather than round-tripping DDB first — the Use
// button is already disabled at 0, and this keeps clicks snappy.
// An Ether / Elixir / Leppa Berry in a poke5e bag — its Use restores PP through the PP picker.
const isPpItem = (it: any) => activeSource === "poke5e" && !!ppItemSpec(it.itemId);

async function useItem(it: any) {
  if (it.quantity <= 0) return;
  if (isPpItem(it)) { await openRestorePp(it.itemId); return; } // the picker spends the item once a move is chosen
  // Poké Mentor: a TM can be used twice before it breaks — the first use keeps it (marked as used once).
  const tmKey = activeSource === "poke5e" && pathInfo?.tmTwice && /^tm$/i.test(String(it.itemType || "")) && it.rowId != null ? `tmUsed:${pathInfo.trainerKey}:${it.rowId}` : "";
  let tmFirst = false;
  if (tmKey) { try { tmFirst = !localStorage.getItem(tmKey); if (tmFirst) localStorage.setItem(tmKey, "1"); else localStorage.removeItem(tmKey); } catch { /* fall back to breaking it */ } }
  const req = itemReq(it);
  // Nurse: an item that heals a Pokémon adds the trainer's WIS (2024), or rolls twice, keep the higher (2018).
  const healing = activeSource === "poke5e" && it.kind === "heal" && req ? pathInfo?.healing : null;
  if (req && healing?.itemBonus) { req.baseDamage = `${req.baseDamage} + ${healing.itemBonus.value}`; req.key = `${req.key} +${healing.itemBonus.value} ${healing.itemBonus.label}`; }
  if (req) sendRoll(req); // Potion of Healing rolls 2d4+2 …
  else announceUse(it); // … utility consumables (Fire Resistance etc.) announce the use instead
  if (req && healing?.rollTwice) sendRoll({ ...req, key: `${req.key} — ${healing.rollTwice}: second roll, keep the higher` });
  if (tmFirst) { setStatus(`Used ${it.name} — Poké Mentor: it lasts one more use`); return; }
  const ok = await adjustItemQty(it, -1, /*silent*/ true);
  if (ok) setStatus(it.quantity > 0
    ? `Used ${it.name}${req ? " (rolled)" : ""} — ${it.quantity} left`
    : `Used your last ${it.name}${req ? " (rolled)" : ""}${activeSource === "poke5e" ? " — removed from the bag" : ""}`);
}

// Announce a no-dice consumable (Potion of Fire Resistance, etc.) on the table so a "Use" is
// visible in Roll20 even when there's nothing to roll. Respects the detected sheet style.
async function announceUse(it: any) {
  const name = it.name || "item";
  // Capture items read as a throw; everything else is "Uses". Match on the poke5e item TYPE
  // (e.g. "pokeball") only — not the display name, which would misfire on "Snowball"/"Eyeball".
  const line = /ball/i.test(String(it.itemType || "")) ? `Threw a ${name}` : `Uses ${name}`;
  const left = Math.max(0, (Number(it.quantity) || 1) - 1); // read now — the caller drops the count while we wait below
  await detectTemplateStyle();
  // A poke5e item has no dice to show its mechanics, so the card carries them: a fixed heal (Sitrus
  // Berry 30 HP, Max Potion 70 HP) and the item's own wording (cures, X Attack's +2, reactions …).
  const rows: [string, string][] = [];
  if (activeSource === "poke5e") {
    // Max Potion / Full Restore heal "10 minutes after consumption" — say so, it's not instant.
    const delay = /(\d+)\s*minutes? after/i.exec(String(it.note || ""));
    if (it.healFlat) rows.push(["Heals", `${it.healFlat} HP${delay ? ` (after ${delay[1]} minutes)` : ""}`]);
    const effect = cardText(it.note);
    if (effect) rows.push(["Effect", effect]);
  }
  rows.push(["Remaining", String(left)]);
  say(announceTemplate(tclean(line), ...rows), model?.name);
}

// Item wording made safe for a Roll20 card row: one line, no {{ }} / [[ ]], cut at a sentence near 400 chars.
function cardText(text: any, max = 400): string {
  let t = String(text ?? "").replace(/<[^>]*>/g, " ").replace(/[{}\[\]]/g, "").replace(/\s+/g, " ").trim();
  if (t.length > max) { const cut = t.lastIndexOf(". ", max); t = cut > 80 ? t.slice(0, cut + 1) : t.slice(0, max).trimEnd() + "…"; }
  return t;
}

// Adjust an item's quantity by ±1, writing back to D&D Beyond. Targets the right underlying row:
// for −, the first row with qty>0; for +, the first row. Returns whether the write succeeded.
async function adjustItemQty(it: any, delta: number, silent = false): Promise<boolean> {
  const entries: { id: number; quantity: number }[] = it.entries ?? [];
  if (delta < 0 && it.quantity <= 0) return false;
  const target = delta < 0 ? entries.find((e) => e.quantity > 0) : entries[0];
  // Non-DDB sources don't use the DDB ddbItemSetQty endpoint (it would NaN the id and snap back).
  // poke5e persists via its own update_inventory_item when we hold the write key; monsters and
  // read-only sheets stay local-only.
  if (!writable || activeSource !== "ddb") {
    if (target) target.quantity = Math.max(0, target.quantity + delta);
    it.quantity = entries.length ? entries.reduce((a, e) => a + e.quantity, 0) : Math.max(0, it.quantity + delta);
    noteEmptied(it);
    renderInventory();
    if (activeSource === "poke5e" && writable && it.rowId != null) {
      const r = await window.api
        .poke5eItemQty({ rowId: it.rowId, itemId: it.itemId, name: it.name, customName: it.customName, note: it.note }, it.quantity)
        .catch(() => ({ ok: false, persisted: false }));
      if (!r.ok && !silent) setStatus((r as any).error || "Couldn't save quantity to poke5e", true);
    }
    return true;
  }
  if (!target) {
    // No DDB row id (shouldn't happen) — adjust locally only.
    it.quantity = Math.max(0, it.quantity + delta);
    renderInventory();
    return false;
  }
  const newQ = Math.max(0, target.quantity + delta);
  // Optimistic local update.
  target.quantity = newQ;
  it.quantity = entries.reduce((a, e) => a + e.quantity, 0);
  renderInventory();

  // Always attempt the write — inventory auth is its own cobalt token, independent of whether
  // the spell-slot managers are rendered (so this works for non-casters too). Revert on failure.
  const res = await window.api.ddbItemSetQty(target.id, newQ);
  if (!res.ok) {
    if ((res as any).stale) {
      // The row id no longer exists on DDB (inventory changed underneath us) — reconcile fully.
      setStatus("Inventory out of sync — pulling latest from D&D Beyond…", true);
      await syncInventory();
      return false;
    }
    // Revert the optimistic change.
    target.quantity -= delta;
    it.quantity = entries.reduce((a, e) => a + e.quantity, 0);
    renderInventory();
    setStatus(res.error || res.message || "Couldn't update quantity — sign in to the D&D Beyond pane", true);
    return false;
  }
  // Trust the server-confirmed quantity (self-heals if the optimistic value was off).
  if (typeof res.quantity === "number") target.quantity = res.quantity;
  it.quantity = entries.reduce((a, e) => a + e.quantity, 0);
  renderInventory();
  if (!silent) setStatus(`${it.name} → ×${it.quantity} on D&D Beyond ✓`);
  return true;
}

function slotPips(level: number): string {
  const slot = spellSlots.find((s) => s.level === level);
  if (!slot) return "";
  const rem = remaining[level] ?? 0;
  let html = `<span class="pips" data-level="${level}">`;
  for (let i = 0; i < slot.total; i++) html += `<span class="pip ${i < rem ? "full" : ""}" data-level="${level}" data-i="${i}"></span>`;
  html += `</span>`;
  return html;
}

// ---- Disabled moves & abilities (poke5e Pokémon) ----
// A failed save can stop a Pokémon using one of its moves for a while (Disable, Torment, Imprison,
// Throat Chop, Cursed Body), and some effects suppress an ability (Gravity → Levitate). poke5e has
// nowhere to store that, so it's kept on this computer per Pokémon until it's re-enabled or the
// Pokémon takes a long rest. A disabled move can't be rolled; a disabled ability stops modifying rolls.
type DisabledState = { moves: Record<string, string>; abilities: Record<string, string> };
const MOVE_DISABLE_REASONS = [
  { name: "Disable", until: "while the user holds concentration" },
  { name: "Torment", until: "on its next turn" },
  { name: "Cursed Body", until: "on its next turn" },
  { name: "Throat Chop", until: "for 1d4 turns (sound-based moves)" },
  { name: "Imprison", until: "for the duration (moves the user also knows)" },
  { name: "Other", until: "until re-enabled" },
];
const ABILITY_DISABLE_REASONS = [
  { name: "Gravity", until: "while in the area (Levitate)" },
  { name: "Suppressed", until: "until re-enabled" },
];
const disabledKey = (): string => (isPoke5ePokemon() ? `disabled:pmon:${pmonId(activeRef)}` : "");
function loadDisabled(): DisabledState {
  const k = disabledKey();
  const empty: DisabledState = { moves: {}, abilities: {} };
  if (!k) return empty;
  try { const v = JSON.parse(localStorage.getItem(k) || "null"); return v && typeof v === "object" ? { moves: v.moves || {}, abilities: v.abilities || {} } : empty; } catch { return empty; }
}
function saveDisabled(d: DisabledState) {
  const k = disabledKey();
  if (!k) return;
  try {
    if (!Object.keys(d.moves).length && !Object.keys(d.abilities).length) localStorage.removeItem(k);
    else localStorage.setItem(k, JSON.stringify(d));
  } catch { /* storage unavailable — the mark just won't survive a reload */ }
}
const moveDisabled = (name: string): string | null => (isPoke5ePokemon() ? loadDisabled().moves[name] ?? null : null);
// Abilities match loosely (case/punctuation), since an ability's effects name it in Conduit's spelling
// ("Dragon's Maw") and the abilities list in poke5e's (which may use a curly apostrophe).
const normAbility = (n: string) => String(n || "").toLowerCase().replace(/[^a-z0-9]/g, "");
function abilityDisabled(name: string): string | null {
  if (!isPoke5ePokemon()) return null;
  const want = normAbility(name);
  const hit = Object.entries(loadDisabled().abilities).find(([k]) => normAbility(k) === want);
  return hit ? hit[1] : null;
}

/** Mark (reason) or clear (null) a move or ability as disabled, announce it on Roll20, and redraw. */
function setDisabled(kind: "moves" | "abilities", name: string, reason: string | null) {
  const d = loadDisabled();
  if (reason) d[kind][name] = reason; else delete d[kind][name];
  saveDisabled(d);
  const who = tclean(model?.name || "Pokémon");
  const what = kind === "moves" ? "move" : "ability";
  say(reason
    ? `&{template:default} {{name=${who}: ${tclean(name)} disabled}} {{${what === "move" ? "Can't use it" : "No effect"}=${tclean(reason)}}}`
    : `&{template:default} {{name=${who}: ${tclean(name)} usable again}}`, model?.name);
  setStatus(reason ? `${name} disabled — ${reason}` : `${name} re-enabled`);
  renderSpells(); renderFeats(); renderPokeChips();
}

/** Clear every disabled move and ability on the Pokémon on screen (a long rest ends them all). */
function clearDisabled() {
  if (!isPoke5ePokemon()) return;
  saveDisabled({ moves: {}, abilities: {} });
  renderSpells(); renderFeats(); renderPokeChips();
}

/** The ⊘ toggle on a move or ability: re-enables a disabled one, else offers the reasons to pick from. */
function disableToggle(kind: "moves" | "abilities", name: string): HTMLButtonElement | null {
  if (!isPoke5ePokemon()) return null;
  const off = kind === "moves" ? moveDisabled(name) : abilityDisabled(name);
  const btn = document.createElement("button");
  btn.className = "mini-btn disable-btn" + (off ? " on" : "");
  btn.textContent = off ? "↺" : "⊘";
  btn.title = off ? `Re-enable ${name}` : `Mark ${name} as disabled (e.g. it failed the save against Disable)`;
  btn.onclick = (e) => {
    e.stopPropagation();
    if (off) { setDisabled(kind, name, null); return; }
    const reasons = kind === "moves" ? MOVE_DISABLE_REASONS : ABILITY_DISABLE_REASONS;
    openPickMenu(btn, reasons.map((r) => ({ label: `⊘ ${r.name} — ${r.until}`, run: () => setDisabled(kind, name, r.name === "Other" || r.name === "Suppressed" ? `Disabled ${r.until}` : `${r.name}, ${r.until}`) })));
  };
  return btn;
}

/** A small anchored menu of options (shares the Long Rest menu's look and dismissal). */
function openPickMenu(anchor: HTMLElement, opts: { label: string; run: () => void }[]) {
  closeLongRestMenu();
  const menu = document.createElement("div");
  menu.className = "rest-menu";
  longRestMenuEl = menu;
  for (const o of opts) {
    const b = document.createElement("button");
    b.className = "rest-opt";
    b.textContent = o.label;
    b.onclick = () => { closeLongRestMenu(); o.run(); };
    menu.appendChild(b);
  }
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.round(Math.max(8, Math.min(r.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8)))}px`;
  menu.style.top = `${Math.round(r.bottom + 4)}px`;
  const onDoc = (ev: Event) => { if (!menu.contains(ev.target as Node)) closeLongRestMenu(); };
  const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") closeLongRestMenu(); };
  setTimeout(() => { document.addEventListener("mousedown", onDoc); window.addEventListener("scroll", closeLongRestMenu, true); document.addEventListener("keydown", onKey); }, 0);
  longRestMenuCleanup = () => { document.removeEventListener("mousedown", onDoc); window.removeEventListener("scroll", closeLongRestMenu, true); document.removeEventListener("keydown", onKey); };
}

// ---- Trainer path (poke5e) ----
// The Path panel: the path's resource (written back to poke5e), its actions (dice, heals, spends) and the
// choices poke5e doesn't store. Short-lived boosts it switches on (Cheerleader, Spirit, Professor …) are
// kept per trainer on this computer and fold into the trainer's Pokémon's move rolls until ended.
type PathBoost = { id: string; label: string; attack?: number; damage?: number; ac?: number; advantage?: boolean; doubleDice?: boolean; rollDamageTwice?: boolean; once?: boolean; onlyPokemonId?: number };
let pathPending: { id: string } | null = null; // an action waiting for "how many" (Sabotage, Pure Heart …)
const boostKey = () => (pathInfo?.trainerKey ? `pathBoosts:${pathInfo.trainerKey}` : "");
function loadBoosts(): PathBoost[] {
  const k = boostKey();
  if (!k) return [];
  try { const v = JSON.parse(localStorage.getItem(k) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}
function saveBoosts(b: PathBoost[]) {
  const k = boostKey();
  if (!k) return;
  try { if (b.length) localStorage.setItem(k, JSON.stringify(b)); else localStorage.removeItem(k); } catch { /* the boost just won't survive a reload */ }
}
/** The boosts that apply to the Pokémon on screen. */
function activeBoosts(): PathBoost[] {
  if (!isPoke5ePokemon()) return [];
  const pid = Number(pmonId(activeRef));
  return loadBoosts().filter((b) => b.onlyPokemonId == null || Number(b.onlyPokemonId) === pid);
}
/** The boosts as move modifiers (same shape as an ability's), so they apply and show like one. */
function boostMods(): any[] {
  return activeBoosts().filter((b) => b.attack || b.damage || b.advantage).map((b) => ({ ability: b.label, cond: "always", attackAdd: b.attack || 0, damageAdd: b.damage || 0, attackAdvantage: !!b.advantage }));
}
function endBoost(id: string, quiet = false) {
  saveBoosts(loadBoosts().filter((b) => b.id !== id));
  if (!quiet) setStatus("Path boost ended");
  renderPath(); renderSpells();
}

/** Roll a formula on Roll20 as a card and read its total back (null if it can't be read). */
async function rollFormulaOnVtt(formula: string, title: string, rowLabel: string, extraRows = "", speaker = pokeRollSpeaker()): Promise<number | null> {
  const before = new Set((await window.api.roll20Scrape().catch(() => [])).map((r: any) => r.id));
  const inj = await say(`&{template:default} {{name=${tclean(title)}}} {{${tclean(rowLabel)}=[[${formula}]]}}${extraRows}`, speaker || undefined);
  if (!inj?.ok) return null;
  const sp = speaker.toLowerCase();
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const recs = await window.api.roll20Scrape().catch(() => []);
    const fresh = recs.filter((r: any) => !before.has(r.id) && r.total != null && !Number.isNaN(Number(r.total)));
    if (!fresh.length) continue;
    const mine = fresh.filter((r: any) => { const c = String(r.character || "").trim().toLowerCase(); return !!sp && (c === sp || c.includes(sp) || sp.includes(c)); });
    const pick = (mine.length ? mine : fresh)[(mine.length ? mine : fresh).length - 1];
    const t = Number(pick.total);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/** Heal the Pokémon on screen by `n` (capped at its max), writing back and syncing its token. */
async function healOnScreen(n: number) {
  if (!hp || n <= 0) return;
  commitHp(Math.max(0, hp.removed - n), hp.temp);
  await hpChain; // let the write land before anything else rewrites the row
}

const pathCard = (title: string, rows: [string, string][]) =>
  `&{template:default} {{name=${tclean(title)}}}` + rows.map(([k, v]) => ` {{${tclean(k)}=${tclean(v)}}}`).join("");
const sgnN = (n: number) => (n >= 0 ? ` + ${n}` : ` - ${Math.abs(n)}`);

async function runPathAction(id: string, n = 0) {
  const a = (pathInfo?.actions || []).find((x: any) => x.id === id);
  if (!a) return;
  const res = pathInfo.resource;
  const cost = a.cost === "n" ? n : Number(a.cost) || 0;
  if (a.needsPokemon && !isPoke5ePokemon()) { setStatus(`${a.label.replace(/^\S+\s/, "")}: open the Pokémon it's for`, true); return; }
  if (cost > 0) {
    if (!pathInfo.writable) { setStatus("This trainer is read-only — can't spend its path resource", true); return; }
    if (!res || res.current < cost) { setStatus(`Not enough ${res?.name || "uses"} — ${res?.current ?? 0} left`, true); return; }
    const r = await window.api.poke5ePathSpend(cost).catch(() => ({ ok: false } as any));
    if (!r?.ok) { setStatus(r?.error || "Couldn't spend it on poke5e", true); return; }
    res.current = r.value;
  }
  pathPending = null;
  const who = pathInfo.trainerName;
  const spent = cost > 0 && res ? ` (${cost} ${res.name}, ${res.current} left)` : "";
  const t = `${pathInfo.name}: ${a.label.replace(/^\S+\s/, "").replace(/…$/, "")}`;
  const ts = pathInfo.trainerSkills || {};
  switch (id) {
    case "battle-die": case "skill-die":
      say(`&{template:default} {{name=${tclean(t)}}} {{Roll=[[1d${a.die}]]}} {{Use=${tclean(a.title)}}}`, who); break;
    case "understanding":
      say(pathCard(t, [["Bonus", `+${a.value} to that skill check`]]), who); break;
    case "treat": {
      const bonus = pathInfo.healing?.itemBonus?.value || 0; // Nurse 2024: +WIS on heals from an ability
      const total = await rollFormulaOnVtt(`${a.dice}${bonus ? sgnN(bonus) : ""}`, `${t} — ${model?.name || "Pokémon"}`, "Heals", "", who);
      if (total != null) { await healOnScreen(total); setStatus(`Pokéchef treat — ${model?.name} heals ${total}${spent}`); }
      else setStatus(`Pokéchef treat rolled — heal ${model?.name} by the total with the HP controls${spent}`, true);
      break;
    }
    case "pure-heart":
      await healOnScreen(cost);
      say(pathCard(t, [[model?.name || "Pokémon", `heals ${cost} HP`], ["Pool left", String(res?.current ?? 0)]]), who);
      setStatus(`Pure Heart — ${model?.name} heals ${cost}${spent}`); break;
    case "joy": {
      setStatus("Joy — healing the team…");
      const r = await window.api.poke5eJoy().catch(() => ({ ok: false } as any));
      if (!r?.ok) { setStatus(r?.error || "Couldn't heal the team", true); return; }
      say(pathCard(t, [[who, `Up to six Pokémon fully healed and cured of status`]]), who);
      await reloadCurrent(); break;
    }
    case "analyst": {
      const dc = pathInfo.edition === "2018" ? "DC 12" : "vs the target's Deception";
      say(`&{template:default} {{name=${tclean(t)}}} {{Investigation=[[1d20${sgnN(ts.investigation || 0)}]]}} {{Against=${dc}}}`, who); break;
    }
    case "collector-adv":
      say(`&{template:default} {{name=${tclean(t)}}} {{Animal Handling=[[2d20kh1${sgnN(ts["animal-handling"] || 0)}]]}} {{Advantage=yes}}`, who); break;
    case "field-medic": {
      const total = await rollFormulaOnVtt(`1d20${sgnN(ts.medicine || 0)}`, `${t} — ${model?.name || "Pokémon"}`, "Medicine", " {{DC=12}}", who);
      if (total == null) { setStatus("Field Medic rolled — on 12 or more, clear the status by hand", true); break; }
      if (total >= 12 && pokeMeta?.status) { await setPoke5eStatus(null); setStatus(`Field Medic ${total} — ${model?.name}'s status cured`); }
      else setStatus(total >= 12 ? `Field Medic ${total} — nothing to cure` : `Field Medic ${total} — failed (needs 12)`, total < 12);
      break;
    }
    case "tactician-heal":
      say(`&{template:default} {{name=${tclean(t)}}} {{Extra healing=[[${cost}d4]]}}`, who); break;
    case "dark-advantage":
      say(pathCard(t, [["Effect", "Advantage on this skill check, attack roll or saving throw"]]), who);
      setAdvMode("advantage");
      setStatus(`Dark Advantage${spent} — Roll mode set to Advantage; switch it back after the roll`);
      renderPath(); return;
    default:
      if (a.boost) break; // boosts are switched on below
      say(pathCard(t, [["Effect", a.title], ...(a.cost === "n" ? [["Spent", String(cost)] as [string, string]] : [])]), who);
  }
  if (a.boost) {
    const b: PathBoost = { ...a.boost };
    const pick = (pathPickChoice || "") as "attack" | "damage" | "ac" | "";
    if (a.boost.choose) {
      for (const k of ["attack", "damage", "ac"] as const) if (k !== pick) delete (b as any)[k];
      b.label = `${a.boost.label} +${(b as any)[pick]} ${pick === "ac" ? "AC" : pick}`;
    }
    saveBoosts([...loadBoosts().filter((x) => x.id !== b.id), b]);
    say(pathCard(t, [["Effect", b.label], ...(b.once ? [["Applies to", "the next damaging move"] as [string, string]] : [])]), who);
  }
  pathPickChoice = null;
  // The heals and checks above report their own result; everything else just confirms what was spent.
  if (!["treat", "pure-heart", "joy", "field-medic"].includes(id)) setStatus(`${t}${spent || " — sent to Roll20"}`);
  renderPath(); renderSpells();
}
let pathPickChoice: string | null = null;

function renderPath() {
  const sec = sectionEl("path");
  const box = $("pathBox");
  if (!pathInfo || activeSource !== "poke5e") { sec.hidden = true; box.innerHTML = ""; return; }
  sec.hidden = false;
  const res = pathInfo.resource;
  $("pathRes").textContent = `${pathInfo.name}${res ? ` · ${res.name} ${res.current}/${res.max}` : ""}`;
  box.innerHTML = "";
  // Active boosts, each with an ✕ to end it (they last "until your next turn" — Conduit doesn't track turns).
  const boosts = loadBoosts();
  if (boosts.length) {
    const row = document.createElement("div");
    row.className = "path-boosts";
    for (const b of boosts) {
      const chip = document.createElement("span");
      chip.className = "path-boost";
      chip.textContent = `⚡ ${b.label}${b.once ? " (next move)" : ""}`;
      const x = document.createElement("button");
      x.className = "path-x"; x.textContent = "✕"; x.title = "End it";
      x.onclick = () => endBoost(b.id);
      chip.appendChild(x);
      row.appendChild(chip);
    }
    box.appendChild(row);
  }
  const acts = document.createElement("div");
  acts.className = "path-acts";
  for (const a of pathInfo.actions || []) {
    const btn = document.createElement("button");
    btn.className = "mini-btn path-act";
    btn.textContent = a.label;
    btn.title = a.title + (a.cost === "n" ? ` Spends ${res?.name || "points"}.` : a.cost ? ` Spends ${a.cost} ${res?.name || ""}.` : "");
    const short = typeof a.cost === "number" && a.cost > 0 && (!res || res.current < a.cost);
    if (short || (a.cost !== 0 && !pathInfo.writable) || (a.cost === "n" && (!res || res.current <= 0))) btn.disabled = true;
    btn.onclick = () => {
      if (a.cost === "n") { pathPending = pathPending?.id === a.id ? null : { id: a.id }; renderPath(); return; }
      if (a.boost?.choose) {
        openPickMenu(btn, a.boost.choose.map((k: string) => ({ label: `+${a.boost[k]} to ${k === "ac" ? "AC" : k === "attack" ? "attack rolls" : "damage"}`, run: () => { pathPickChoice = k; runPathAction(a.id); } })));
        return;
      }
      runPathAction(a.id);
    };
    acts.appendChild(btn);
  }
  box.appendChild(acts);
  if (pathPending) {
    const a = (pathInfo.actions || []).find((x: any) => x.id === pathPending!.id);
    const max = Math.min(res?.current ?? 0, a?.maxN ?? Infinity);
    const row = document.createElement("div");
    row.className = "path-n";
    row.innerHTML = `<span>${esc(a?.label.replace(/…$/, "") || "")}: spend</span><input id="pathN" type="number" min="1" max="${max}" value="1"><span>of ${max}</span><button class="mini-btn" id="pathNGo">Spend</button>`;
    box.appendChild(row);
    ($("pathNGo") as HTMLElement).onclick = () => {
      const v = Math.floor(Number(($("pathN") as HTMLInputElement).value) || 0);
      if (v < 1 || v > max) { setStatus(`Spend 1–${max}`, true); return; }
      runPathAction(pathPending!.id, v);
    };
  }
  // Choices poke5e doesn't store — set on the trainer's own sheet.
  if (!isPoke5ePokemon() && (pathInfo.choiceFields || []).length) {
    const form = document.createElement("div");
    form.className = "path-choices";
    for (const f of pathInfo.choiceFields) {
      const lab = document.createElement("label");
      lab.className = "path-choice";
      lab.innerHTML = `<span>${esc(f.label)}</span>`;
      const cur = pathInfo.choices?.[f.key];
      let input: HTMLInputElement | HTMLSelectElement;
      if (!f.options.length) {
        input = document.createElement("input");
        input.placeholder = "feat name";
        input.value = cur ?? "";
      } else {
        input = document.createElement("select");
        const blank = f.key === "statsOnPoke5e" ? [] : [`<option value="">— choose —</option>`];
        input.innerHTML = [...blank, ...f.options.map((o: any) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`)].join("");
        input.value = f.key === "statsOnPoke5e" ? (cur ? "1" : "") : cur != null ? String(cur) : "";
      }
      input.onchange = async () => {
        const next = { ...(pathInfo.choices || {}), [f.key]: input.value };
        const r = await window.api.poke5ePathChoicesSet(next).catch(() => ({ ok: false } as any));
        if (!r?.ok) { setStatus(r?.error || "Couldn't save the choice", true); return; }
        setStatus(`${f.label} saved — applies to the trainer and every Pokémon`);
        await reloadCurrent();
      };
      lab.appendChild(input);
      form.appendChild(lab);
    }
    box.appendChild(form);
  }
}

function spellTags(sp: any): string {
  let t = "";
  if (sp.fromItem) t += `<span class="stag item" title="Cast from an item — uses its charges, not your spell slots">ITEM</span>`;
  else if (sp.noSlot) t += `<span class="stag item" title="Free casting (e.g. once per Long Rest from a feat) — doesn't use a spell slot">FREE</span>`;
  if (sp.concentration) t += `<span class="stag conc" title="Concentration">C</span>`;
  if (sp.ritual) t += `<span class="stag rit" title="Ritual">R</span>`;
  if (sp.castingTime === "bonus") t += `<span class="stag ba" title="Bonus action — costs your bonus action this turn">BA</span>`;
  else if (sp.castingTime === "reaction") t += `<span class="stag ct" title="Reaction">RXN</span>`;
  if (sp.moveHint) t += `<span class="stag ct" title="${esc(sp.moveHint)}">⏳</span>`; // charge / recharge
  if (sp.attacks > 1) t += `<span class="stag ct" title="Makes ${sp.attacks} separate attacks — rolls ${sp.attacks} cards">×${sp.attacks}</span>`;
  return t;
}

function spellRow(sp: any): HTMLElement {
  const b = document.createElement("button");
  const lvl = sp.isCantrip ? 0 : sp.level;
  // A leveled spell whose slot pool for its level is empty can't be cast — mark it so the UI
  // reads as unavailable (castSpell also hard-blocks the cast).
  const usesSlot = lvl > 0 && !sp.noSlot && spellSlots.some((s) => s.level === lvl);
  const outOfPp = !!(sp.pp && sp.pp.max > 0 && sp.pp.current <= 0);
  const off = moveDisabled(sp.name);
  const depleted = (usesSlot && (remaining[lvl] ?? 0) <= 0) || outOfPp || !!off;
  b.className = "roll-line spell " + sp.casting + (depleted ? " depleted" : "") + (off ? " move-off" : "");
  if (depleted) b.title = off ? `Disabled — ${off}` : outOfPp ? "No PP left" : `No level ${lvl} spell slots left`;
  let right = "";
  const sd = spellDamage(sp); // full damage incl. any secondary component
  // Reflect the chosen up-cast level in the shown damage (Fireball at a 9th slot reads "14d6").
  const extraLevels = castLevelFor(sp) - (sp.isCantrip ? 0 : sp.level);
  const upDice = extraLevels > 0 && sp.higherLevelDice ? scaleDamageDice(sd.dice || "", sp.higherLevelDice, extraLevels) : (sd.dice || "");
  // Hover tooltips break a bonus down into where it comes from (prof / ability / STAB / flat).
  const tip = (t?: string) => (t ? ` title="${esc(t)}"` : "");
  // A 19-20 move says so on its to-hit tooltip; a poke5e-customized move lists what was changed.
  const atkTip = [sp.attackTip, sp.critRange ? `crits on ${sp.critRange}–20` : "", sp.selfAdvantage ? `rolled with ${sp.selfAdvantage}` : ""].filter(Boolean).join(" · ");
  if (sp.casting === "attack") right = `<span class="mod"${tip(atkTip)}>${sgn(sp.attackBonus)}</span><span class="dmg"${tip(sp.damageTip)}>${esc(upDice)} ${esc(sd.type || "")}</span>`;
  else if (sp.casting === "save") right = `<span class="dmg"${tip([sp.saveTip, sp.damageTip, sp.rollLabel].filter(Boolean).join(" · "))}>${esc(sp.saveAbility || "")} DC ${esc(sp.saveDc)} · ${esc(upDice || (sp.rollDie ? `roll ${sp.rollDie}` : "—"))}</span>`;
  else if (sp.healDice) right = `<span class="dmg heal"${tip(sp.damageTip)}>heal ${esc(sp.healDice)}</span>`;
  else if (sp.reductionDice) right = `<span class="dmg"${tip(sp.damageTip)}>reduce ${esc(sp.reductionDice)}</span>`; // Harden: damage reduction
  else if (sp.autoHit && sp.damageDice) right = `<span class="dmg"${tip(sp.damageTip)}>${esc(upDice || sp.damageDice)} ${esc(sp.damageType || "")}</span>`; // guaranteed-hit damage
  else if (sp.rollDie) right = `<span class="dmg"${tip(sp.rollLabel)}>roll ${esc(sp.rollDie)}</span>`; // OHKO / prose die / a move's own die
  else right = `<span class="dmg util">cast</span>`;
  const pp = sp.pp && sp.pp.max > 0 ? `<span class="pp">${sp.pp.current}/${sp.pp.max} PP</span>` : "";
  const offTag = off ? `<span class="stag off" title="${esc(off)}">DISABLED</span>` : "";
  b.innerHTML = `<span class="label"><span class="nm">${esc(sp.name)}</span><span class="stags">${offTag}${spellTags(sp)}${abilityBadge(sp)}</span></span><span class="atk-nums">${right}${pp}</span>`;
  if (sp.customized?.length && !depleted) b.title = `Customized in poke5e: ${sp.customized.join(", ")}`;
  b.onclick = () => castSpell(sp);
  const shown = [sp.type || sp.school, sp.casting, sp.range].filter(Boolean).join(" · ");
  const meta = [shown, sp.pp && sp.pp.max ? `${sp.pp.current}/${sp.pp.max} PP` : null].filter(Boolean).join(" · ");
  // The table card leaves PP out: a GM showing an enemy's move mustn't reveal how many uses it has left.
  const display = makeDisplayBtn({ name: sp.name, description: sp.description, meta: shown, label: pokeMeta ? "Move" : "Spell" });
  // Hover the row to read the full wording in-app (no need to push it to Roll20 to see it).
  attachTip(b, detailTipHtml({ name: sp.name, meta, description: sp.description }));
  return rowWithActions(b, [upcastControl(sp) as any, disableToggle("moves", sp.name), display]);
}

// --- Up-casting: cast a spell using a higher-level slot for scaled damage ---
const upcastSel: Record<string, number> = {}; // spell key -> chosen slot level (only when > base)
function spellKey(sp: any): string { return `${sp.name}|${sp.level}`; }
const ORD = ["", "1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th"];
function ordLvl(n: number): string { return ORD[n] ?? `${n}th`; }

/** Distinct slot levels (any track) at or above `base`, ascending — the levels a base-`base` spell
 *  can be cast in (its own level, or higher via up-casting). */
function slotLevelsFrom(base: number, max = 9): number[] {
  return [...new Set(spellSlots.map((s) => s.level as number))].filter((L) => L >= base && L <= max).sort((a, b) => a - b);
}

/** The slot level a spell will be cast at: the chosen up-cast level, else the spell's own level. */
function castLevelFor(sp: any): number {
  if (sp.isCantrip) return 0;
  if (sp.noSlot) return sp.level; // a free / item cast is at the spell's own level
  const base = sp.level as number;
  const sel = upcastSel[spellKey(sp)];
  if (sel) return sel > base ? sel : base;
  // Pact Magic slots are all one level, and a Warlock spell cast with one is cast at that level
  // (Antagonize from a 5th-level Pact slot deals 6d4, not 4d4). Only when Pact slots are all there is:
  // a multiclass caster with ordinary slots too picks the slot with the up-cast picker (as on DDB).
  if (sp.className === "Warlock" && spellSlots.every((s: any) => s.pact)) {
    const pact = spellSlots.find((s: any) => s.pact && s.level >= base);
    if (pact) return pact.level;
  }
  return base;
}

/** Slot pips for a specific slot entry (so overlapping tracks — e.g. a Vancian L2 and a Pact L2 —
 *  each render their own total). Clicks still spend by level via wirePips. */
function slotPipsFor(slot: any): string {
  const rem = remaining[slot.level] ?? 0;
  let html = `<span class="pips" data-level="${slot.level}">`;
  for (let i = 0; i < slot.total; i++) html += `<span class="pip ${i < rem ? "full" : ""}" data-level="${slot.level}" data-i="${i}"></span>`;
  html += `</span>`;
  return html;
}

/** An up-cast selector for a leveled damage spell — offers every slot level from the spell's own
 *  level up to the highest slot the character has, previewing the scaled damage. Null when the
 *  spell doesn't scale on a damage die, or there's no higher slot to choose. */
function upcastControl(sp: any): HTMLElement | null {
  if (sp.isCantrip || sp.noSlot || !sp.higherLevelDice) return null;
  const base = sp.level as number;
  const levels = slotLevelsFrom(base, sp.maxCastLevel ?? 9);
  if (levels.length <= 1) return null; // only the base slot exists — nothing to up-cast into
  const sel = document.createElement("select");
  sel.className = "upcast";
  sel.title = "Cast using a higher-level slot (up-cast)";
  const chosen = castLevelFor(sp);
  const primary = spellDamage(sp).dice || "";
  for (const L of levels) {
    const opt = document.createElement("option");
    opt.value = String(L);
    opt.textContent = L === base ? `${ordLvl(L)} (base)` : `${ordLvl(L)} · ${scaleDamageDice(primary, sp.higherLevelDice, L - base)}`;
    if ((remaining[L] ?? 0) <= 0) opt.disabled = true;
    if (L === chosen) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.onclick = (e) => e.stopPropagation();
  sel.onchange = (e) => { e.stopPropagation(); upcastSel[spellKey(sp)] = Number(sel.value); renderSpells(); };
  return sel;
}

/** The persistent slot bar: the full slot ladder (every level + pact) in its own always-visible
 *  card above the Spells section, so slots stay on screen even when Spells is collapsed. Separate
 *  from the per-group pips inside the spell list, which remain for per-level context. */
function renderSlotBar() {
  const sec = sectionEl("slots");
  const bar = $("slotBar");
  if (pokeMeta || !spellSlots.length) { sec.hidden = true; bar.innerHTML = ""; return; }
  sec.hidden = false;
  bar.innerHTML = [...spellSlots]
    .sort((a, b) => (a.pact ? 1 : 0) - (b.pact ? 1 : 0) || a.level - b.level)
    .map((s) => `<span class="slot-cell${s.pact ? " pact" : ""}"><span class="slot-lbl">${s.pact ? "Pact " : ""}L${s.level}</span>${slotPipsFor(s)}</span>`)
    .join("");
  wirePips();
}

function renderSpells() {
  hideTip(); // rebuilding rows drops their mouseleave handlers; dismiss any tooltip left over a cast row
  renderSlotBar(); // keep the persistent slot bar in sync on every (re)render / slot change
  const sec = sectionEl("spells");
  const box = $("spells");
  box.innerHTML = "";
  const info = spellcasting;
  const title = sec.querySelector<HTMLElement>(".section-title");
  if (title) title.textContent = pokeMeta ? "Moves" : "Spells"; // Pokémon use "Moves"
  if (!info || !info.spells?.length) { sec.hidden = true; return; }
  sec.hidden = false;
  const c = info.classes?.[0];
  ($("spellMeta") as HTMLElement).textContent = c ? `atk ${sgn(c.attackBonus)} · DC ${c.saveDc}` : "";

  const order = ["attack", "save", "utility"];
  const byLevel = new Map<number, any[]>();
  for (const sp of info.spells) {
    const lvl = sp.isCantrip ? 0 : sp.level;
    if (!byLevel.has(lvl)) byLevel.set(lvl, []);
    byLevel.get(lvl)!.push(sp);
  }
  const levels = [...byLevel.keys()].sort((a, b) => a - b);
  for (const lvl of levels) {
    const group = document.createElement("div");
    group.className = "spell-group";
    const head = document.createElement("div");
    head.className = "spell-group-head";
    const label = lvl === 0 ? "Cantrips" : `Level ${lvl}`;
    const sub = lvl === 0 ? `<span class="atwill">at-will</span>` : slotPips(lvl);
    head.innerHTML = `<span class="grp-name">${label}</span>${sub}`;
    group.appendChild(head);
    const spells = byLevel.get(lvl)!.sort((a, b) => order.indexOf(a.casting) - order.indexOf(b.casting) || a.name.localeCompare(b.name));
    for (const sp of spells) group.appendChild(spellRow(sp));
    box.appendChild(group);
  }
  wirePips();
  applyFilter();
}

function applyFilter() {
  const q = ($("search") as HTMLInputElement).value.trim().toLowerCase();
  const rows = document.querySelectorAll<HTMLElement>("#skills .roll-line, #attacks .roll-line, #spells .roll-line");
  rows.forEach((el) => {
    const name = (el.querySelector(".label")?.textContent || el.textContent || "").toLowerCase();
    el.style.display = !q || name.includes(q) ? "" : "none";
  });
  // Items wrap the label + quantity controls in an .item-row — hide the whole row.
  document.querySelectorAll<HTMLElement>("#items .item-row").forEach((el) => {
    const name = (el.querySelector(".label")?.textContent || "").toLowerCase();
    el.style.display = !q || name.includes(q) ? "" : "none";
  });
  // The "Used up" group opens to show a match inside it, and hides when a search matches nothing there.
  document.querySelectorAll<HTMLDetailsElement>("#items details.used-up").forEach((g) => {
    const any = [...g.querySelectorAll<HTMLElement>(".item-row")].some((r) => r.style.display !== "none");
    g.style.display = !q || any ? "" : "none";
    g.open = q ? any : usedUpOpen;
  });
  document.querySelectorAll<HTMLElement>("#spells .spell-group").forEach((g) => {
    const any = [...g.querySelectorAll<HTMLElement>(".roll-line")].some((r) => r.style.display !== "none");
    g.style.display = any ? "" : "none";
  });
  if (q) ["skills", "attacks", "spells", "items"].forEach((s) => sectionEl(s).classList.remove("collapsed"));
}

function wirePips() {
  document.querySelectorAll<HTMLElement>("#slotBar .pip, #spells .pip").forEach((pip) => {
    pip.onclick = async (e) => {
      e.stopPropagation();
      const lvl = Number(pip.dataset.level);
      const full = pip.classList.contains("full");
      if (ddbConnected && writable) {
        // (writable-gated: never drive a read-only teammate's live DDB sheet from a slot pip)
        // drive the real DDB sheet (writes back to D&D Beyond), serialized against other clicks
        await withDdbLock(async () => {
          const res = full ? await window.api.ddbSpend(lvl) : await window.api.ddbRestore(lvl);
          if (res.slots) applyDdbSlots(res.slots);
          else if (res.error) setStatus(res.error, true);
        });
      } else {
        const i = Number(pip.dataset.i);
        remaining[lvl] = full ? i : i + 1;
        renderSpells();
      }
    };
  });
}

// Serialize every DDB slot mutation: while a spend/restore/restoreAll is pending, ignore
// further slot mutations so concurrent cast/pip clicks can't race two writes to nondeterministic
// counts. Read-only paths (refreshDdb/poll) are unaffected.
async function withDdbLock(fn: () => Promise<void>): Promise<void> {
  if (ddbBusy) return; // a slot mutation is already in flight — drop this click
  ddbBusy = true;
  try { await fn(); }
  finally { ddbBusy = false; }
}

// Local (offline) slot decrement fallback when DDB isn't connected.
// Returns true if a slot was actually spent, false if none were left.
function localSpend(lvl: number): boolean {
  const rem = remaining[lvl] ?? 0;
  if (rem <= 0) { setStatus(`No level ${lvl} slots left`, true); return false; }
  remaining[lvl] = rem - 1;
  renderSpells();
  return true;
}

// Spend one level-`lvl` slot, preferring the real DDB sheet but recovering honestly if the
// write fails (e.g. a mid-session DDB logout leaves ddbConnected stuck true).
// Returns true only if a slot was genuinely spent (so the caller can gate the cast on it).
async function spendSlot(lvl: number): Promise<boolean> {
  if (!writable) return localSpend(lvl); // read-only sheet: track slots locally, don't write back
  // If we think we're offline, try once to (re)connect — handles signing into DDB after the
  // character was loaded, so a cast still writes back to the real sheet.
  if (!ddbConnected) await refreshDdb();
  if (!ddbConnected) return localSpend(lvl);

  let res = await window.api.ddbSpend(lvl);
  if (!res.ok) {
    // The write failed — maybe we logged out mid-session. Re-check the connection honestly
    // (refreshDdb sets ddbConnected via ensureSlots + read), then retry if we reconnected.
    await refreshDdb();
    if (ddbConnected) res = await window.api.ddbSpend(lvl);
  }
  if (res.ok && res.slots) { applyDdbSlots(res.slots); return true; }
  if (!ddbConnected) return localSpend(lvl); // still offline → local fallback
  setStatus(res.error || `No level ${lvl} slots left`, true); // connected but genuinely no slot
  return false;
}

// Evaluate a move's Pokémon-ability modifiers against the current live state (HP % + status) and
// bake the active numeric ones (extra STAB damage, to-hit, save DC) into an effective move; return
// any advantage + reminder notes. Non-poke5e sources have no abilityMods, so this is a no-op.
function condActive(cond: any): boolean {
  const hpPct = hp && hp.max ? (hp.current / hp.max) * 100 : 100;
  const status = (pokeMeta?.status || "").toLowerCase();
  if (cond === "always") return true;
  if (cond?.hpFull) return hpPct >= 100;
  if (cond?.hpPctMax != null) return hpPct <= cond.hpPctMax; // "N% or less"
  if (cond?.hpPctBelow != null) return hpPct < cond.hpPctBelow; // prose "below N%"
  // Status matches by stem (case-insensitive substring) so "burn" catches "burned"/"burning".
  if (cond?.status) return cond.status === "any" ? !!status : status.includes(String(cond.status).toLowerCase());
  return false;
}
function abilityModActive(m: any): boolean {
  return !abilityDisabled(m.ability) && condActive(m.cond);
}

// A ⚡ badge on moves an ability affects; lit when its condition currently holds.
function abilityBadge(sp: any): string {
  const mods: any[] = [...(sp.abilityMods || []), ...boostMods()];
  if (!mods.length) return "";
  const anyActive = mods.some(abilityModActive);
  const title = mods
    .map((m) => {
      const eff = m.note ? `: ${m.note}` : m.damageAdd ? ` +${m.damageAdd} dmg` : m.attackAdd ? ` +${m.attackAdd} to hit` : m.saveDcAdd ? ` +${m.saveDcAdd} DC` : m.attackAdvantage ? " advantage" : "";
      const when = m.cond === "always" ? "" : m.cond?.hpPctMax != null ? ` (when HP ≤ ${m.cond.hpPctMax}%)` : m.cond?.status ? ` (while ${m.cond.status === "any" ? "afflicted" : m.cond.status})` : "";
      return `${m.ability}${eff}${when}`;
    })
    .join("; ");
  return `<span class="ability-badge${anyActive ? " on" : ""}" title="${esc(title)}">⚡</span>`;
}

function applyAbilityMods(sp: any): { eff: any; advantage: AdvMode | null; notes: string[] } {
  const mods: any[] = [...(sp.abilityMods || []), ...boostMods()]; // + the trainer path's live boosts
  if (!mods.length) return { eff: sp, advantage: null, notes: [] };
  const active = mods.filter(abilityModActive);
  if (!active.length) return { eff: sp, advantage: null, notes: [] };
  const eff = { ...sp };
  let adv = false;
  let dis = false;
  const notes: string[] = [];
  for (const m of active) {
    // Only add flat damage to a move that already has a damage roll — never fabricate damage on a
    // utility/status move (Flare Boost, Competitive, Steelworker all say "damage rolls"). A per-hit
    // bonus applies to EVERY hit, so patch the STAB-stripped repeat-damage too (else the 2nd+ cards of
    // a single-target multi-attack would lose it along with STAB).
    if (m.damageAdd && eff.damageDice) {
      eff.damageDice = `${eff.damageDice} + ${m.damageAdd}`;
      if (eff.damageDiceNoStab) eff.damageDiceNoStab = `${eff.damageDiceNoStab} + ${m.damageAdd}`;
    }
    if (m.attackAdd && eff.attackBonus != null) eff.attackBonus = eff.attackBonus + m.attackAdd;
    if (m.saveDcAdd && eff.saveDc != null) eff.saveDc = eff.saveDc + m.saveDcAdd;
    if (m.attackAdvantage) adv = true;
    if (m.attackDisadvantage) dis = true;
    notes.push(m.note ? `${m.ability}: ${m.note}` : `${m.ability} active`);
  }
  // Advantage and disadvantage from different abilities cancel to a straight roll.
  const advantage: AdvMode | null = adv && dis ? null : adv ? "advantage" : dis ? "disadvantage" : null;
  return { eff, advantage, notes };
}

async function castSpell(sp: any) {
  const base = sp.isCantrip ? 0 : sp.level;
  const lvl = castLevelFor(sp); // the slot level actually consumed (base, or higher when up-cast)
  // A feat's free casting or an item's charges don't touch your spell slots.
  const usesSlot = lvl > 0 && !sp.noSlot && spellSlots.some((s) => s.level === lvl);
  // Instant, local-only guard (no network): don't cast when you can already see there are no
  // slots left. Beyond that we trust the local count and stay responsive.
  if (usesSlot && (remaining[lvl] ?? 0) <= 0) { setStatus(`No level ${lvl} spell slots left`, true); return; }
  // poke5e move PP: block at 0, otherwise consume one and save it back (with the write key).
  const tracksPp = sp.pp && sp.pp.max > 0 && sp.moveId;
  if (tracksPp && sp.pp.current <= 0) { setStatus(`${sp.name}: no PP left`, true); return; }
  const off = moveDisabled(sp.name);
  if (off) { setStatus(`${sp.name} is disabled (${off}) — re-enable it with ↺ to use it`, true); return; }
  // Apply any Pokémon-ability modifiers whose condition (HP% / status) currently holds.
  const { eff, advantage, notes } = applyAbilityMods(sp);
  // Up-cast: cast in a slot above the spell's own level → add the per-level increment to the damage
  // and label the card with the slot used. Clone first (applyAbilityMods may return `sp` itself) so
  // the sheet's own spell object is never mutated.
  let cast = eff;
  if (lvl > base && sp.higherLevelDice) {
    const extra = lvl - base;
    cast = { ...eff };
    if (cast.damageDice) cast.damageDice = scaleDamageDice(cast.damageDice, sp.higherLevelDice, extra);
    if (Array.isArray(cast.damages) && cast.damages[0]?.dice) {
      cast.damages = cast.damages.map((d: any, i: number) => (i === 0 ? { ...d, dice: scaleDamageDice(d.dice, sp.higherLevelDice, extra) } : d));
    }
    cast.name = `${sp.name} (${ordLvl(lvl)})`;
  }
  // Trainer-path one-shot boosts, spent on the next damaging move: Show Me What You've Got doubles its
  // damage dice; Directed Strike rolls its damage a second time (keep the higher).
  const onceBoosts = cast.damageDice ? activeBoosts().filter((b) => b.once) : [];
  if (onceBoosts.some((b) => b.doubleDice)) {
    const dbl = (f: string) => f.replace(/(\d*)d(\d+)/g, (_m, n, d) => `${2 * (Number(n) || 1)}d${d}`);
    cast = { ...cast, damageDice: dbl(cast.damageDice), ...(cast.damageDiceNoStab ? { damageDiceNoStab: dbl(cast.damageDiceNoStab) } : {}) };
    if (Array.isArray(cast.damages)) cast.damages = cast.damages.map((d: any) => (d?.dice ? { ...d, dice: dbl(d.dice) } : d));
  }
  const req = spellReq(cast);
  if (req && req.kind === "attack") req.advantage = combineAdvantage(adv, [advantage, sp.selfAdvantage]);
  // A no-dice poke5e move announcement uses the universal template (the D&D `simple` card is often
  // absent in a Pokémon Roll20 game, which would render the announcement as an empty card).
  if (req && req.kind === "cast" && activeSource === "poke5e") req.templateStyle = "default";
  // FIXED multi-attack moves (Bubble = 3) fan into N separate attack cards; single-hit moves stay one.
  // PP is still spent once (below). Advantage/templateStyle set above are copied into every card.
  if (req) fireRoll(req); // roll immediately — responsive
  if (req && onceBoosts.some((b) => b.rollDamageTwice)) fireRoll({ kind: "damage", key: `${cast.name} — Directed Strike: second damage roll, keep the higher`, baseDamage: cast.damageDice, damageType: cast.damageType });
  // Nurse 2018 (Healing Spirit): a healing move used by the trainer's Pokémon rolls twice, keep the higher.
  if (req && cast.healDice && pathInfo?.healing?.rollTwice) fireRoll({ kind: "damage", key: `${cast.name} (heal) — Healing Spirit: second roll, keep the higher`, baseDamage: cast.healDice });
  if (onceBoosts.length) { const used = new Set(onceBoosts.map((b) => b.id)); saveBoosts(loadBoosts().filter((b) => !used.has(b.id))); renderPath(); }
  const allNotes = [...notes, ...(sp.moveHint ? [sp.moveHint] : [])]; // ability notes + charge/recharge reminder
  // Multi-attack reminders as a PROMINENT banner (not buried in the muted status line). Multi-TARGET
  // moves always remind you can spread the hits across separate targets (true even off-type); STAB
  // detail is appended when on-type. Single-target moves only need the "STAB once" note (on-type).
  // Rolling anything else clears any stale banner.
  let stabNoteMsg: string | null = null;
  if (sp.attacks > 1 && sp.casting === "attack") {
    if (sp.multiTarget) {
      // STAB is only auto-applied to the 1st hit; the player adds it per ADDITIONAL target they hit.
      stabNoteMsg = `${sp.name}: ${sp.attacks} separate attacks — you can split them across different targets`
        + (sp.stab > 0 ? `. STAB +${sp.stab} is on the 1st hit only — add +${sp.stab} to the first hit on each other target you strike` : ``)
        + `.`;
    } else if (sp.stab > 0) {
      stabNoteMsg = `${sp.name}: STAB +${sp.stab} counts once — it's on the first hit only; hits 2–${sp.attacks} don't include it.`;
    }
  }
  // A move-mechanics rule note (mechanics the engine can't auto-apply) shares the prominent banner with
  // the STAB reminder. Prefix the move name if the note doesn't already lead with it.
  const mech = sp.mechanicNote ? (String(sp.mechanicNote).startsWith(sp.name) ? sp.mechanicNote : `${sp.name}: ${sp.mechanicNote}`) : null;
  const noteParts = [mech, stabNoteMsg].filter(Boolean) as string[];
  showStabNote(noteParts.length ? noteParts.join("  ·  ") : null);
  // Negative Bond → obedience check when issuing a command (poke5e /rules/bonds). Under the 2018 rules
  // it's Loyalty: Indifferent fails the move on a d20 of 10 or lower, Disloyal (the trainer rolls) on 15.
  const bond = pokeMeta?.bond?.level ?? 0;
  if (rulesEdition === "2018") {
    if (bond <= -3) allNotes.push("⚠ Disloyal: the trainer rolls a d20 — on 15 or lower the move fails");
    else if (bond <= -2) allNotes.push("⚠ Indifferent: roll a d20 — on 10 or lower the move fails");
  } else if (bond <= -3) allNotes.push("⚠ Bond −3: roll a d20 — on ≤10 the Pokémon disobeys this command");
  else if (bond <= -2) allNotes.push("⚠ Bond −2: roll a d20 — on ≤10 it hesitates (this move at disadvantage)");
  if (allNotes.length) setStatus("⚡ " + allNotes.join(" · "));
  if (usesSlot) withDdbLock(() => spendSlot(lvl)); // spend the slot in the background (reconciles with DDB)
  if (tracksPp) {
    sp.pp.current -= 1;
    renderSpells();
    // Preserve the move's notes on the write, and restore the PP on failure so local ≠ backend
    // doesn't silently persist until reload.
    if (writable) {
      window.api.poke5eSetPp(sp.learnedId, sp.moveId, sp.pp.current, sp.pp.max, sp.moveNotes)
        .then((res: any) => {
          if (!res?.ok) { sp.pp.current = Math.min(sp.pp.max, sp.pp.current + 1); renderSpells(); setStatus(`${sp.name}: PP not saved to poke5e`, true); }
        })
        .catch(() => { sp.pp.current = Math.min(sp.pp.max, sp.pp.current + 1); renderSpells(); setStatus(`${sp.name}: PP not saved to poke5e`, true); });
    }
  }
  // Concentration spell → track it (replacing any prior concentration).
  if (sp.concentration) { concentrating = { name: sp.name }; renderConcentration(); setStatus(`Concentrating on ${sp.name}`); }
}

function weaponReq(w: any, twoHands = false) {
  const dmg = w.damageMod ? `${w.damageDice} ${w.damageMod >= 0 ? "+" : "-"} ${Math.abs(w.damageMod)}` : w.damageDice;
  // Save-based action → a damage roll labelled with the DC (targets roll the save); no to-hit.
  if (w.save) return { kind: "damage", key: `${w.name} (DC ${w.save.dc} ${w.save.ability})`, baseDamage: dmg, damageType: w.damageType };
  // What the weapon is, for rules that only touch some weapons (Great Weapon Fighting, Rage).
  const props: string[] = (w.properties ?? []).map((p: string) => p.toLowerCase());
  const melee = !props.includes("ammunition") && !props.includes("range");
  const weapon = { ability: w.attackAbility, melee, twoHanded: twoHands || props.includes("two-handed") };
  return { kind: "attack", key: w.name, baseAttackMod: w.attackMod, baseDamage: dmg, damageType: w.damageType, advantage: adv, weapon };
}

// A spell's FULL damage — combines every component (e.g. Ice Knife's piercing + cold), so the
// secondary component actually rolls instead of being dropped. Falls back to the primary dice.
function spellDamage(sp: any): { dice: string; type?: string } {
  const comps = Array.isArray(sp.damages) ? sp.damages.filter((d: any) => d && d.dice) : [];
  if (comps.length > 1) {
    return {
      dice: comps.map((d: any) => d.dice).join(" + "),
      type: [...new Set(comps.map((d: any) => d.type).filter(Boolean))].join(" + ") || sp.damageType,
    };
  }
  return { dice: sp.damageDice ?? "", type: sp.damageType };
}

function spellReq(sp: any): any | null {
  // poke5e Pokémon moves are "used", not "cast" — only affects the no-dice announcement verb.
  const verb = activeSource === "poke5e" ? "Uses" : undefined;
  const d = spellDamage(sp);
  // A move's other dice (a status d6, the d20 for a later Protect, Hidden Power's type) ride on the
  // card as their own lines — only the universal default card shows extra lines, so use it.
  const extra = sp.extraRolls?.length ? { extraRolls: sp.extraRolls, templateStyle: "default" } : {};
  // STAB is once per target, first instance. Auto-apply it only to the first hit (always correct);
  // every 2nd+ hit drops it — the player adds it back per ADDITIONAL target on a multi-target move.
  const repeat = sp.attacks > 1 && sp.damageDiceNoStab ? sp.damageDiceNoStab : undefined;
  const dieLabel = (die: string) => `${sp.rollLabel || "roll"} ${die}`;
  if (sp.casting === "attack") {
    // A move that crits on 19-20 (Slash, Karate Chop …) carries its range so Roll20 flags the crit.
    const effects = sp.critRange ? [{ op: "crit-range", target: "attack", range: sp.critRange, label: `${sp.name}: crit ${sp.critRange}-20` }] : undefined;
    return { kind: "attack", key: sp.name, baseAttackMod: sp.attackBonus ?? 0, baseDamage: d.dice, baseDamageRepeat: repeat, damageType: d.type, advantage: adv, attacks: sp.attacks, effects, ...extra };
  }
  if (sp.casting === "save") {
    // A save move whose damage hangs on a die (Magnitude's d100, Spite's PP drain) rolls that die alongside the DC.
    if (!d.dice && sp.rollDie) return { kind: "damage", key: `${sp.name} (DC ${sp.saveDc} ${sp.saveAbility}) — ${dieLabel(sp.rollDie)}`, baseDamage: sp.rollDie, ...extra };
    // No-damage save spell/move (Bane, Web, Growl …) → announce the DC instead of rolling empty dice.
    if (!d.dice) return { kind: "cast", key: `${sp.name} (${sp.saveAbility} DC ${sp.saveDc} save)`, verb, ...extra };
    // A move with several separate saves (Fire Blast's two pillars) fans into one damage card each.
    return { kind: "damage", key: `${sp.name} (DC ${sp.saveDc} ${sp.saveAbility})`, baseDamage: d.dice, baseDamageRepeat: repeat, damageType: d.type, attacks: sp.attacks, ...extra };
  }
  // Healing spells (Cure Wounds, Healing Word …) → roll the healing dice.
  if (sp.healDice) return { kind: "damage", key: `${sp.name} (heal)`, baseDamage: sp.healDice, ...extra };
  // A damage-reduction move (Harden: reduce damage by 1d4 + MOVE) rolls the amount it takes off.
  if (sp.reductionDice) return { kind: "damage", key: `${sp.name} (damage reduction)`, baseDamage: sp.reductionDice, ...extra };
  // Guaranteed-hit damage move (Swift, Aura Sphere, Magical Leaf …) — roll damage, no to-hit. A fixed
  // multi-hit autoHit move (Swift ×2, Hyperspace Fury ×3) carries `attacks` so it fans into N cards.
  if (sp.autoHit && sp.damageDice) return { kind: "damage", key: sp.name, baseDamage: sp.damageDice, baseDamageRepeat: repeat, damageType: sp.damageType, attacks: sp.attacks, ...extra };
  // Prose "roll a d20/d100/…" move (Sheer Cold & the OHKO moves, Metronome, Acupressure), or a move's
  // own die (Clangorous Soul's self-damage, Sing's hit-point pool) — roll it.
  if (sp.rollDie) return { kind: "damage", key: `${sp.name} — ${dieLabel(sp.rollDie)}`, baseDamage: sp.rollDie, ...extra };
  return { kind: "cast", key: sp.name, verb, ...extra };
}

// Advantage the 5e way: any advantage plus any disadvantage is a straight roll. Combines the sticky
// Adv/Dis control with the move's own (Dig, Fly → advantage; Revenge → disadvantage) and any ability or
// status effect. Super-advantage modes are left as chosen.
function combineAdvantage(base: AdvMode, extra: (string | null | undefined)[]): AdvMode {
  if (String(base).startsWith("super")) return base;
  const all = [base, ...extra];
  const a = all.includes("advantage"), d = all.includes("disadvantage");
  return a && d ? "normal" : a ? "advantage" : d ? "disadvantage" : "normal";
}

function rollLine(label: string, mod: number, dotCls: string, onclick: () => void, title = "", badge = ""): HTMLElement {
  const b = document.createElement("button");
  b.className = "roll-line";
  if (title) b.title = title;
  b.innerHTML = `<span class="label"><span class="dot ${dotCls}"></span>${label}${badge}</span><span class="mod">${sgn(mod)}</span>`;
  b.onclick = onclick;
  return b;
}

/** ADV / DIS tag for a save or skill the character always rolls with advantage / disadvantage (from
 *  D&D Beyond — Half Plate's Stealth, Vedalken Dispassion's saves); both at once cancel, so neither. */
function advBadge(v: { advantage?: { source: string }[]; disadvantage?: { source: string }[] }): string {
  const adv = v.advantage ?? [], dis = v.disadvantage ?? [];
  if (adv.length && dis.length) return "";
  const list = adv.length ? adv : dis;
  if (!list.length) return "";
  const what = adv.length ? "Advantage" : "Disadvantage";
  return ` <span class="stag ${adv.length ? "adv" : "dis"}" title="${esc(`${what} — ${list.map((c) => c.source).join(", ")}`)}">${adv.length ? "ADV" : "DIS"}</span>`;
}

async function refreshToggles() {
  // Show toggles applicable to this character. Probe with a save AND an attack request so a
  // toggle that only applies to one target still surfaces; merge, de-duped by id.
  const list = await window.api.listToggles({ kind: "save", key: "CON" });
  // List what could apply to a STR melee weapon attack too, so weapon-only options (Rage) appear.
  const attackList = await window.api.listToggles({ kind: "attack", weapon: { ability: "STR", melee: true, twoHanded: false } });
  const byId = new Map<string, string>();
  [...list, ...attackList].forEach((t) => byId.set(t.id, t.name));
  const sec = sectionEl("options");
  const box = $("toggles");
  box.innerHTML = "";
  if (byId.size === 0) { sec.hidden = true; return; }
  sec.hidden = false;

  // Tidy the list: split character abilities ("Features") from situational spell/condition
  // effects you toggle when they're on you ("Conditions"), each under a small label. The
  // registry already drops config placeholders and no-op options, so everything here acts.
  const clean = (name: string) => name.replace(/^(Feat|Effect|Effects|Fighting Style|Cleric|Class Feature|Artificer|Race|Racial Trait):\s*/i, "").trim();
  const isCondition = (id: string) => /^effects-/.test(id) || /exhaustion|bless|bane|enlarge|reduce|hex|hunter/i.test(id);
  const groups: { label: string; ids: string[] }[] = [
    { label: "Features", ids: [...byId.keys()].filter((id) => !isCondition(id)) },
    { label: "Conditions & Effects", ids: [...byId.keys()].filter((id) => isCondition(id)) },
  ];
  for (const g of groups) {
    if (!g.ids.length) continue;
    const head = document.createElement("div");
    head.className = "toggle-group-label";
    head.textContent = g.label;
    box.appendChild(head);
    const wrap = document.createElement("div");
    wrap.className = "toggle-group";
    for (const id of g.ids) {
      const lab = document.createElement("label");
      lab.className = "toggle";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = enabled.has(id);
      cb.onchange = () => { cb.checked ? enabled.add(id) : enabled.delete(id); };
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(clean(byId.get(id)!)));
      wrap.appendChild(lab);
    }
    box.appendChild(wrap);
  }
}

// Fire a roll, fanning a FIXED multi-attack (Bubble = 3) into N cards, and remember the PRE-expansion
// request so Reroll replays the WHOLE move (re-expanding) rather than just the last STAB-stripped card.
function fireRoll(request: any) {
  for (const one of expandAttacks(request)) sendRoll(one); // each sub-card overwrites lastRollRequest…
  lastRollRequest = request;                               // …so restore the full request for Reroll
}

async function sendRoll(request: any, onTotal?: (total: number | null) => void) {
  // A Hit Point Die heal is bookkeeping, not an attack: it doesn't consume the one-shot ± / Crit, and
  // Reroll mustn't repeat it (that would heal again without spending a die).
  const hitDie = !!request.hitDie;
  if (!hitDie) {
    lastRollRequest = request;
    ($("rerollBtn") as HTMLButtonElement).disabled = false;
  }
  // The Roll20 pane may have moved to another game since the character loaded — re-check which cards it
  // can render (cached per game in main, so this is cheap).
  if (!request.templateStyle) await detectTemplateStyle();
  const req = { ...request, whisper: whisperOn || request.whisper, templateStyle: request.templateStyle ?? templateStyle };
  delete req.hitDie;
  if (adhocMod && !hitDie) { req.adhocMod = adhocMod; resetAdhoc(); } // one-off: applies to this roll, then clears
  if (critNext && !hitDie) { req.crit = true; setCritNext(false); } // one-off: double the damage dice on this attack
  const exhEffects = hitDie ? [] : exhaustionEffects(exhaustionLevel(), characterRules());
  if (exhEffects.length) req.effects = [...(req.effects ?? []), ...exhEffects]; // Exhaustion applies to every d20 Test
  // Alt/Shift-click hold-to-modify: one-off advantage/disadvantage for THIS roll without touching the
  // sticky Adv/Dis control (Beyond20 convention). Leaves super-advantage (e.g. Elven Accuracy) intact.
  if (clickAdv && !String(req.advantage || "").startsWith("super")) {
    req.advantage = clickAdv;
    setStatus(clickAdv === "advantage" ? "Advantage — this roll" : "Disadvantage — this roll");
  }
  // Snapshot chat ids so we can spot OUR result once it lands (best-effort — needs a game open).
  const beforeIds = new Set((await window.api.roll20Scrape().catch(() => [])).map((r: any) => r.id));
  const toggles = [...enabled, ...activeConditionRuleIds()]; // active conditions auto-apply
  const res = await window.api.roll(req, toggles);
  const lr = $("lastRoll");
  const what = sentLabel(res.command || "") || request.key || "roll";
  const inj = res.injected;
  showSent(what, inj ?? res);
  if (!res.ok) { lr.innerHTML = `<b>⚠ not sent</b> — ${esc(String(inj?.error || res.error || "open a Roll20 game first"))}`; onTotal?.(null); return; }
  // Roll20 showed the D&D card empty in this game, so it was re-posted plainer — use the universal card
  // from now on (main remembers it for this game too).
  if (inj?.fellBack) templateStyle = "default";
  const landed = inj.delivery === "plain" ? "✓ sent to Roll20 (the card showed blank — re-sent as text)"
    : inj.fellBack ? "✓ sent to Roll20 (this game can't show D&D cards — re-sent as a plain card)"
    : inj.delivery === "unconfirmed" ? "? sent, but not seen in Roll20 chat"
    : "✓ sent to Roll20";
  lr.innerHTML = `<b>${landed}</b> &nbsp; <code>${(res.command || "").replace(/</g, "&lt;")}</code>`;
  // For an initiative roll, once the result lands we also add it to Roll20's turn order automatically —
  // using the bound token when there is one, else a name-labelled custom row.
  const initCtx = request.kind === "initiative"
    ? { token: boundToken?.id ?? null, label: model?.name || "Initiative" }
    : null;
  // Only attack rolls crit or auto-miss (2024 d20 Tests): a natural 20/1 on a save, check or initiative
  // is just a number, and a 1 on a damage or healing die isn't a fumble — so no 🎯/💀 for those.
  const canCrit = !["check", "skill", "save", "initiative", "damage"].includes(request.kind);
  if (inj?.ok) pollRollResult(beforeIds, req.name, initCtx, onTotal, canCrit); // read the total back and show it
  else onTotal?.(null);
}

// After a roll lands, poll the chat for OUR new result and surface the total (with crit/fumble). The
// scraper only fills `character` for the D&D-sheet-regex path (it's null for poke5e/default/most DDB
// rolls), so matching on it silently failed for most rolls. Instead take the newest record that's NEW
// since we snapshotted (almost always ours), preferring one that matches our character or this roll's
// name when several land in the same window.
async function pollRollResult(beforeIds: Set<string>, rollName?: string, initCtx?: { token: string | null; label: string } | null, onTotal?: (total: number | null) => void, canCrit = true) {
  const myName = (model?.name || "").toLowerCase();
  const want = String(rollName || "").toLowerCase();
  // Resolve our Roll20 display name once so we can pick OUR OWN rolls out of the shared chat — several
  // people can roll in the same window, and for poke5e/default rolls the scraper leaves `character`
  // null, so the chat 'by' name is the only reliable signal. Critical for the initiative→turn-order
  // write, which must never post someone else's number into the shared tracker.
  if (myR20Player === null) { const m = await window.api.r20Me().catch(() => null); myR20Player = m?.ok ? (m.name || "") : ""; }
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const recs = await window.api.roll20Scrape().catch(() => []);
    const fresh = recs.filter((r: any) => !beforeIds.has(r.id));
    if (fresh.length) {
      // Narrow to OUR rolls first (by player), then disambiguate within those by character/roll-name.
      const mine = myR20Player ? fresh.filter((r: any) => String(r.player || "") === myR20Player) : [];
      const pool = mine.length ? mine : fresh;
      const match =
        (myName && pool.find((r: any) => String(r.character || "").toLowerCase() === myName)) ||
        (want && pool.find((r: any) => String(r.name || "").toLowerCase() === want)) ||
        pool[pool.length - 1]; // newest in the pool
      showRollResult(match, canCrit);
      onTotal?.(typeof match?.total === "number" ? match.total : null);
      if (initCtx) {
        if (typeof match?.total === "number") await addInitiativeToTurnOrder(initCtx, match.total);
        else setStatus("Rolled initiative — the result wasn't a number, so it wasn't added to the turn order", true);
      }
      return;
    }
  }
  // Rolled, but the result never landed in the chat scrape (e.g. nothing captured) — can't add a value.
  onTotal?.(null);
  if (initCtx) setStatus("Rolled initiative — couldn't read the result to add it to the turn order", true);
}

/** Push a rolled initiative into Roll20's turn order: the bound token's turn if any, else a named row. */
async function addInitiativeToTurnOrder(ctx: { token: string | null; label: string }, total: number) {
  const r = await window.api.r20TurnAdd(ctx.token, ctx.label, total).catch(() => null);
  if (r?.ok) setStatus(`Added to the turn order — initiative ${total}${ctx.token ? "" : ` (${ctx.label})`}`);
  else setStatus(`Rolled initiative ${total} — couldn't add to the turn order${r?.reason ? ` (${r.reason})` : ""}`, true);
}

function showRollResult(r: any, canCrit = true) {
  const lr = $("lastRoll");
  const crit = canCrit && r.crit, fumble = canCrit && r.fumble;
  const cls = crit ? "res-crit" : fumble ? "res-fumble" : "";
  const badge = crit ? " 🎯" : fumble ? " 💀" : "";
  const dmg = r.damage ? `  ·  ${esc(r.damage)} dmg` : "";
  lr.innerHTML = `<b class="${cls}">${esc(r.name || "Roll")}: ${esc(r.total)}${badge}</b>${dmg}`;
}

// A poke5e status on the Pokémon's OWN d20 rolls (/rules/status-conditions): Asleep → every saving
// throw at disadvantage; Paralysis → STR/DEX saves; Flinched → ability checks and saves; Poisoned /
// Badly Poisoned → ability checks (skills, raw checks, initiative). Attack rolls are the moves' side.
function statusRollDisadvantage(req: { kind: string; key?: string }): string | null {
  if (!isPoke5ePokemon()) return null;
  const st = (pokeMeta?.status || "").toLowerCase();
  if (!st) return null;
  const save = req.kind === "save";
  const check = req.kind === "skill" || req.kind === "check" || req.kind === "initiative";
  if (save && /asleep/.test(st)) return "Asleep: disadvantage on saving throws";
  if (save && /paralys/.test(st) && (req.key === "STR" || req.key === "DEX")) return "Paralysis: disadvantage on STR and DEX saves";
  if ((save || check) && /flinch/.test(st)) return "Flinched: disadvantage on ability checks and saves";
  if (check && /poison/.test(st)) return "Poisoned: disadvantage on ability checks";
  return null;
}

function doRoll(req: { kind: string; key?: string }) {
  let advantage: AdvMode = adv;
  const why = statusRollDisadvantage(req); // cancels with a manual advantage, the 5e way
  if (why) {
    advantage = combineAdvantage(adv, ["disadvantage"]);
    setStatus(`⚠ ${why}`);
  }
  return sendRoll({ ...req, advantage });
}

// wire controls

// Long rest for a poke5e Pokémon: restore every move's PP to its max (write-key gated; local-only
// without one). Struggle has no PP, so it's naturally skipped.
async function restorePokemonPp() {
  const moves = (spellcasting?.spells || []).filter((m: any) => m.pp && m.pp.max > 0 && m.pp.current < m.pp.max && m.learnedId);
  if (!moves.length) { setStatus("Long rest — PP already full"); return; }
  for (const m of moves) m.pp.current = m.pp.max;
  renderSpells();
  if (!writable) { setStatus("Long rest — PP restored (local)"); return; }
  let failed = 0;
  for (const m of moves) {
    const r = await window.api.poke5eSetPp(m.learnedId, m.moveId, m.pp.current, m.pp.max, m.moveNotes).catch(() => ({ ok: false }));
    if (!r?.ok) failed++;
  }
  setStatus(failed ? `Long rest — PP restored (${failed} not saved to poke5e)` : "Long rest — all PP restored ✓", failed > 0);
}

// poke5e rests (top controls, by the Init button). Per poke5e's Fainting/Resting/Healing rules:
//  • Long rest → refresh ALL health, statuses, and PP (full HP + every move's PP + status cured).
//  • Short rest → recover HP via Hit Dice (spend them with the HP heal control); PP is NOT restored
//    and status is NOT cured. We announce it and leave the Hit-Dice HP spend to the player.
async function poke5eLongRest() {
  if (activeSource !== "poke5e") return;
  const pk = isPoke5ePokemon();
  // HP → full (writes back to poke5e + syncs the Roll20 token). Wait for that write: the rest below is
  // another full-row write, and must start from the row the HP write left behind.
  if (hp) { commitHp(0, hp.temp); await hpChain; }
  let extra = "";
  if (pk) {
    clearDisabled(); // anything that was disabling a move/ability ends too
    if (writable) {
      // HP, hit dice, status and every move's PP, as poke5e's long rest does.
      const r = await window.api.poke5eRestPokemon("long").catch(() => ({ ok: false } as any));
      if (!r?.ok) { setStatus(r?.error || "Long rest — not everything was saved to poke5e", true); await reloadCurrent(); return; }
    } else {
      await restorePokemonPp();
      if (pokeMeta?.status) await setPoke5eStatus(null);
    }
  } else if (writable) {
    // The trainer: hit dice back to full and the path resource refilled; path boosts end.
    const r = await window.api.poke5eTrainerRest().catch(() => ({ ok: false } as any));
    if (!r?.ok) setStatus(r?.error || "Long rest — hit dice / path resource not saved", true);
    else extra = `${r.hitDice ? ", hit dice restored" : ""}${r.resource != null && pathInfo?.resource ? `, ${pathInfo.resource.name} ${r.resource}/${pathInfo.resource.max}` : ""}`;
    saveBoosts([]);
  }
  say(`&{template:default} {{name=Long Rest}} {{${tclean(model?.name || "Trainer")}=Full HP${pk ? ", hit dice, all PP, status cured" : extra}}}`, model?.name);
  setStatus(`Long rest — ${pk ? "HP, hit dice, PP and status restored" : `HP restored${extra}`} ✓`);
  if (writable) await reloadCurrent();
}
function poke5eShortRest() {
  if (activeSource !== "poke5e") return;
  say(`&{template:default} {{name=Short Rest}} {{${tclean(model?.name || "Trainer")}=Recover HP by spending Hit Dice}} {{PP=not recovered}}`, model?.name);
  setStatus("Short rest — spend Hit Dice to recover HP (via the HP controls); PP is not recovered");
}

// Long rest the WHOLE team at once (every Pokémon → full HP + all PP + status cleared), via one
// main-process pass over the trainer's team. Used from the Long Rest scope menu.
async function longRestTeam() {
  setStatus("Long rest — resting the whole team…");
  const r = await window.api.poke5eLongRestTeam().catch(() => ({ ok: false } as any));
  if (!r?.ok) { setStatus(r?.error || "Couldn't long rest the team", true); return; }
  // A long rest ends whatever was disabling the team's moves and abilities too.
  for (const r of roster) {
    const id = pmonId(r.id), at = r.id.indexOf("@");
    if (id && (at < 0 || r.id.slice(at + 1) === poke5eTrainerKey)) { try { localStorage.removeItem(`disabled:pmon:${id}`); } catch { /* ignore */ } }
  }
  say(`&{template:default} {{name=Long Rest}} {{${tclean(model?.name || "Trainer")}=Whole team — full HP and hit dice, all PP restored, status cured}}`, model?.name);
  setStatus(r.failed ? `Long rest — team rested (${r.failed} write${r.failed === 1 ? "" : "s"} not saved)` : `Long rest — whole team restored ✓ (${r.rested} Pokémon)`, !!r.failed);
  await reloadCurrent(); // refresh the active sheet so its HP/PP/status reflect the rest
}

// Pokécentre, as poke5e has it: HP and status restored (2024); under the 2018 rules it's a full long
// rest for the Pokémon (HP, hit dice, status and PP). Heals the whole team when the trainer is ours;
// otherwise just the Pokémon on screen.
const centreText = (ed: string) => (ed === "2018" ? "full HP and hit dice, all PP, status cured" : "full HP, status cured");
async function pokecentre() {
  if (activeSource !== "poke5e") return;
  const who = tclean(model?.name || "Trainer");
  if (writable && pokeTeamCount > 0) {
    setStatus("Pokécentre — healing the team…");
    const r = await window.api.poke5ePokecentre().catch(() => ({ ok: false } as any));
    if (!r?.ok) { setStatus(r?.error || "Couldn't heal the team", true); return; }
    say(`&{template:default} {{name=Pokécentre}} {{${who}=Whole team — ${centreText(r.edition)}}}`, model?.name);
    setStatus(r.failed ? `Pokécentre — team healed (${r.failed} write${r.failed === 1 ? "" : "s"} not saved)` : `Pokécentre — ${r.rested} Pokémon: ${centreText(r.edition)} ✓`, !!r.failed);
    await reloadCurrent(); // refresh the active sheet so it reflects the visit
    return;
  }
  if (!isPoke5ePokemon() || !hp) { setStatus("Pokécentre heals Pokémon — open one of this trainer's Pokémon", true); return; }
  commitHp(0, hp.temp); // HP → full (syncs the Roll20 token; read-only sheets stay local)
  say(`&{template:default} {{name=Pokécentre}} {{${who}=Healed to full HP}}`, model?.name);
  setStatus("Pokécentre — HP restored ✓ (read-only trainer: status and PP aren't saved)");
}

// Small popover on the Long Rest button offering the rest scope (this Pokémon / this trainer vs. the
// whole team). Dismisses on selection, outside click, or scroll.
let longRestMenuEl: HTMLDivElement | null = null;
let longRestMenuCleanup: (() => void) | null = null;
function closeLongRestMenu() { longRestMenuEl?.remove(); longRestMenuEl = null; longRestMenuCleanup?.(); longRestMenuCleanup = null; }
function openLongRestMenu(anchor: HTMLElement) {
  closeLongRestMenu();
  const onMon = isPoke5ePokemon();
  const menu = document.createElement("div");
  menu.className = "rest-menu";
  longRestMenuEl = menu;
  const opts: { label: string; run: () => void }[] = [
    { label: onMon ? "🌙 This Pokémon" : "🌙 This Trainer (HP)", run: () => poke5eLongRest() },
    { label: `🌙 Whole team (${pokeTeamCount} Pokémon)`, run: () => longRestTeam() },
  ];
  for (const o of opts) {
    const b = document.createElement("button");
    b.className = "rest-opt";
    b.textContent = o.label;
    b.onclick = () => { closeLongRestMenu(); o.run(); };
    menu.appendChild(b);
  }
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.round(Math.min(r.left, Math.max(8, window.innerWidth - menu.offsetWidth - 8)))}px`;
  menu.style.top = `${Math.round(r.bottom + 4)}px`;
  const onDoc = (ev: Event) => { if (!menu.contains(ev.target as Node)) closeLongRestMenu(); };
  const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") closeLongRestMenu(); };
  // defer so the click that opened the menu doesn't immediately close it
  setTimeout(() => { document.addEventListener("mousedown", onDoc); window.addEventListener("scroll", closeLongRestMenu, true); document.addEventListener("keydown", onKey); }, 0);
  longRestMenuCleanup = () => { document.removeEventListener("mousedown", onDoc); window.removeEventListener("scroll", closeLongRestMenu, true); document.removeEventListener("keydown", onKey); };
}
$("shortRest").onclick = () => takeShortRest();
async function takeShortRest() {
  const pools: any[] = hitDice?.pools ?? [];
  const spent = hitPending.reduce((a, b) => a + b, 0);
  const dice = (n: number) => `${n} Hit Point ${n === 1 ? "Die" : "Dice"}`;
  if (!writable || !ddbConnected) {
    // Read-only or offline: the heals already went to Roll20 and were applied — just finish the rest.
    pools.forEach((p, i) => { p.used = p.total - (hitRemaining[i] ?? 0); });
    hitPending = hitPending.map(() => 0);
    restorePactSlots(); // Pact Magic comes back on a short rest
    renderHitDice();
    setStatus(spent ? `Short rest — ${dice(spent)} spent (local only)` : "Short rest (local)");
    return;
  }
  await withDdbLock(async () => {
    setStatus("Short rest — writing to D&D Beyond…");
    // One real DDB short rest records every class's spent dice (and resets short-rest features). With
    // nothing spent it's still a short rest — recharges features and Pact Magic.
    const spends = pools.map((p, i) => ({ cls: p.cls, count: hitPending[i] ?? 0 })).filter((x) => x.count > 0);
    const expectedUsed = pools.map((p, i) => p.used + (hitPending[i] ?? 0)); // what DDB should end up with
    const res = await window.api.ddbShortRest(spends);
    if (!res.ok) {
      // Partial or failed commit: adopt what DDB actually saved and keep only the unrecorded dice pending,
      // so pressing Short rest again records exactly the rest (their healing was already applied).
      if (res.pools?.length) {
        syncHitPoolsFromDdb(res.pools);
        hitPending = pools.map((p, i) => Math.max(0, (expectedUsed[i] ?? 0) - p.used));
        hitRemaining = pools.map((p, i) => p.total - p.used - (hitPending[i] ?? 0));
        renderHitDice();
      }
      setStatus(res.error || "Short rest failed", true);
      return;
    }
    hitPending = hitPending.map(() => 0);
    if (res.pools) syncHitPoolsFromDdb(res.pools);
    renderHitDice();
    // Pact Magic / short-rest slot changes: pull the slots back from DDB rather than waiting for the poll.
    window.api.ddbSync().then((r) => { if (r.ok && r.slots.length) applyDdbSlots(r.slots); }).catch(() => {});
    const done = spent ? `Short rest — ${dice(spent)} recorded on D&D Beyond ✓` : "Short rest taken on D&D Beyond ✓";
    if (res.autoHealRestored === false) setStatus(`${done} — but D&D Beyond's "Automatically apply healing" option was left off; re-tick it in its Short Rest pane`, true);
    else setStatus(done);
  });
}

/** Pact Magic slots recover on a Short or Long Rest. */
function restorePactSlots() {
  const pact = spellSlots.filter((s: any) => s.pact);
  if (!pact.length) return;
  for (const s of pact) remaining[s.level] = s.total;
  renderSpells();
}

$("longRest").onclick = async () => {
  // 2024 (and 2014): a Long Rest can only start with at least 1 HP.
  if (hp && hp.current <= 0) { setStatus("You need at least 1 HP to start a Long Rest", true); return; }
  const rule = hitDice?.longRest === "half" ? "half your Hit Point Dice" : "all Hit Point Dice";
  // Dice spent since the last short rest were spent IN a short rest — finish that one first so they count
  // as spent (D&D Beyond only learns of them on a short-rest commit).
  if (hitPending.some((n) => n > 0)) await takeShortRest();
  // Ending the rest: concentration and death saves don't carry over.
  concentrating = null;
  deathSaves = { success: 0, fail: 0 };
  renderConcentration();
  if (writable && ddbConnected) {
    // Let D&D Beyond take the rest with the sheet's own rules — Hit Dice (5.5e all / 5e half), HP,
    // slots, Pact Magic, limited-use features, exhaustion — then re-read the whole character.
    await withDdbLock(async () => {
      setStatus("Long rest — taking it on D&D Beyond…");
      const res = await window.api.ddbLongRest();
      if (!res.ok) { setStatus(res.error || "Long rest failed on D&D Beyond", true); return; }
      await reloadCurrent();
      setStatus(`Long rest taken on D&D Beyond ✓ — full HP, slots and ${rule} back`);
    });
    return;
  }
  // Read-only / offline: apply the same rules locally.
  const pools: any[] = hitDice?.pools ?? [];
  pools.forEach((p, i) => { p.used = p.total - (hitRemaining[i] ?? 0); }); // count every die actually spent
  const used = longRestUsed(pools, hitDice?.longRest ?? "all");
  pools.forEach((p, i) => { p.used = used[i] ?? 0; hitRemaining[i] = p.total - p.used; });
  hitPending = hitPending.map(() => 0);
  renderHitDice();
  for (const s of spellSlots) remaining[s.level] = s.total;
  renderSpells();
  const exh = exhaustionLevel(); // Exhaustion drops one level
  if (exh > 1) activeConditions.set(EXHAUSTION_ID, exh - 1); else activeConditions.delete(EXHAUSTION_ID);
  if (exh) renderConditions();
  if (hp) commitHp(0, 0); // full HP; temporary HP ends with a Long Rest
  setStatus(`Long rest (local) — full HP, slots and ${rule} back`);
};

// Reconcile local Hit Dice with the per-class used counts DDB reports after a short rest (matched by
// class name, falling back to row order).
function syncHitPoolsFromDdb(ddbPools: any[]) {
  const pools: any[] = hitDice?.pools ?? [];
  pools.forEach((pool, i) => {
    const d = (ddbPools || []).find((x: any) => String(x.cls || "").toLowerCase() === String(pool.cls).toLowerCase()) ?? (ddbPools || [])[i];
    if (!d || typeof d.used !== "number") return;
    pool.used = d.used;
    hitRemaining[i] = (d.total ?? pool.total) - d.used;
  });
}

let pendingInvRefresh = false;
$("paneSeg").querySelectorAll("button").forEach((b) => {
  b.addEventListener("click", () => {
    const pane = b.getAttribute("data-pane");
    $("paneSeg").querySelectorAll("button").forEach((x) => x.classList.remove("on"));
    b.classList.add("on");
    // Notebook is a full-window left-pane view; it doesn't touch the VTT/source pane.
    if (pane === "notebook") { setView("notebook"); return; }
    setView("character");
    const mode = (pane as "roll20" | "ddb") || "roll20";
    window.api.setRightPane(mode);
    if (mode === "ddb") setTimeout(refreshDdb, 1500); // user may be signing in
    // Returning to the Table after visiting DDB (e.g. adding items) → pull the fresh inventory.
    if (mode === "roll20" && pendingInvRefresh) { pendingInvRefresh = false; syncInventory(); }
  });
});

// "＋ Add / Manage" → open DDB's own inventory (search + add), and mark for re-sync on return.
$("manageItems").onclick = async () => {
  pendingInvRefresh = true;
  $("paneSeg").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.getAttribute("data-pane") === "ddb"));
  await window.api.ddbOpenInventory();
  setStatus("Search & add items on D&D Beyond, then switch back to Table to re-sync");
};

$("addPokeItem").onclick = () => openItemPicker();

// Pull the latest inventory from D&D Beyond (after adding/editing items there).
async function syncInventory() {
  const res = await window.api.inventoryRefresh();
  if (res.ok) { inventory = res.items || []; renderInventory(); applyFilter(); setStatus("Inventory synced from D&D Beyond ✓"); }
}
// Click the status chip to re-check DDB connection (e.g. right after signing in).
$("ddbStatus").onclick = () => { if (model) refreshDdb(); };

// Dropdown menus: a [data-dd="x"] button toggles #dd-x. Menus are position:fixed (cards clip with
// overflow:hidden) and close on an item click, outside click, Escape, or scroll. Clicks inside a
// menu that aren't on an item (e.g. Hit Dice pips in the Rest menu) keep it open.
function closeMenus(except?: HTMLElement) {
  document.querySelectorAll<HTMLElement>(".dd-menu").forEach((m) => { if (m !== except) m.hidden = true; });
}
function openMenu(btn: HTMLElement, menu: HTMLElement) {
  closeMenus(menu);
  menu.hidden = false;
  const r = btn.getBoundingClientRect();
  const w = menu.offsetWidth, h = menu.offsetHeight;
  const left = r.right - w >= 8 ? r.right - w : Math.min(r.left, window.innerWidth - w - 8);
  menu.style.left = `${Math.round(Math.max(8, left))}px`;
  const below = r.bottom + 4;
  menu.style.top = `${Math.round(below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 4) : below)}px`;
}
document.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  const btn = t.closest<HTMLElement>("[data-dd]");
  if (btn) {
    e.stopPropagation(); // don't collapse the section whose header holds the menu
    const menu = document.getElementById("dd-" + btn.dataset.dd);
    if (menu) { if (menu.hidden) openMenu(btn, menu); else menu.hidden = true; }
    return;
  }
  if (t.closest(".dd-menu")) {
    // Let the item's own handler run, then close; non-item clicks (pips) keep the menu open.
    if (t.closest(".mm-item")) setTimeout(() => closeMenus(), 0);
    return;
  }
  closeMenus();
}, true);
window.addEventListener("scroll", (e) => { if (!(e.target as HTMLElement)?.closest?.(".dd-menu")) closeMenus(); }, true);
window.addEventListener("resize", () => closeMenus());
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenus(); });

// The roll bar sticks just under the (sticky) header; track the header's height so they stack.
const topBar = document.querySelector<HTMLElement>("header.top")!;
new ResizeObserver(() => document.body.style.setProperty("--top-h", `${topBar.offsetHeight}px`)).observe(topBar);

// Collapsible sections (twisties)
document.querySelectorAll<HTMLElement>(".section-head").forEach((h) => {
  h.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("button, .dd-menu, label, input")) return; // header controls handle themselves
    h.closest(".card")!.classList.toggle("collapsed");
  });
});

// Live search across skills / attacks / spells
$("search").addEventListener("input", applyFilter);

// Session log & stats controls
$("logRefresh").onclick = refreshSession;
($("logCampaign") as HTMLSelectElement).onchange = (e) => {
  logFilter.campaign = (e.target as HTMLSelectElement).value;
  campaignPinned = true;
  logFilter.player = ""; // reset player filter when switching campaigns
  renderSession(sessionData);
};
$("logDeepSync").onclick = async () => {
  const btn = $("logDeepSync") as HTMLButtonElement;
  const prev = btn.textContent;
  btn.textContent = "Loading…";
  btn.disabled = true;
  setStatus("Loading full history from Roll20…");
  try {
    const data = await window.api.sessionDeepSync();
    renderSession(data);
    setStatus(`Loaded ${data.records.length} rolls of history`);
  } catch {
    setStatus("Full sync failed", true);
  } finally {
    btn.textContent = prev;
    btn.disabled = false;
  }
};
$("openRollLogs").onclick = async () => {
  const res = await window.api.openRollLogs().catch(() => null);
  if (res?.ok) setStatus(`Opened roll archive: ${res.dir}`);
  else setStatus(`Couldn't open the roll archive${res?.error ? `: ${res.error}` : ""}`, true);
};
$("exportJson").onclick = () => doExport("json");
$("exportCsvLog").onclick = () => doExport("csv-log");
$("exportCsvStats").onclick = () => doExport("csv-stats");
$("logClear").onclick = async () => {
  if (!confirm("Clear all saved roll history? This wipes the persisted log and can't be undone.")) return;
  await window.api.sessionClear();
  refreshSession();
};

// Live auto-refresh poll (Off/5s/15s/30s), persisted.
function setLive(sec: number) {
  if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
  if (sec > 0) { liveTimer = setInterval(refreshSession, sec * 1000); refreshSession(); }
  try { localStorage.setItem("liveInterval", String(sec)); } catch { /* ignore */ }
}
$("liveSeg").querySelectorAll("button").forEach((b) => {
  b.addEventListener("click", () => {
    $("liveSeg").querySelectorAll("button").forEach((x) => x.classList.remove("on"));
    b.classList.add("on");
    setLive(Number(b.getAttribute("data-live")) || 0);
  });
});
(function initLive() {
  let sec = 0;
  try { sec = Number(localStorage.getItem("liveInterval") || "0"); } catch { /* ignore */ }
  const btn = $("liveSeg").querySelector(`button[data-live="${sec}"]`) as HTMLElement | null;
  if (btn) { $("liveSeg").querySelectorAll("button").forEach((x) => x.classList.remove("on")); btn.classList.add("on"); }
  if (sec > 0) liveTimer = setInterval(refreshSession, sec * 1000);
})();

// Log filters
($("logPlayer") as HTMLSelectElement).onchange = (e) => { logFilter.player = (e.target as HTMLSelectElement).value; renderLog(); };
($("d20Only") as HTMLInputElement).onchange = (e) => { logFilter.d20Only = (e.target as HTMLInputElement).checked; renderLog(); };
($("showGM") as HTMLInputElement).onchange = (e) => { logFilter.showGM = (e.target as HTMLInputElement).checked; renderSession(sessionData); };

// Copy the (filtered) log to the clipboard as tab-separated text.
$("logCopy").onclick = async () => {
  const text = filteredRecords()
    .map((r) => `${r.ts ?? ""}\t${r.player}${r.character ? " (" + r.character + ")" : ""}\t${r.name}\t${r.total ?? ""}${r.crit ? "\t✦20" : r.fumble ? "\t✗1" : ""}`)
    .join("\n");
  await window.api.copyText(text);
  setStatus("Log copied to clipboard");
};
$("loadBtn").onclick = load;
($("charId") as HTMLInputElement).addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") load(); });

// A small deterministic color from the name, for the initial badge.
function badgeColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return `hsl(${h}, 42%, 45%)`;
}

function charMetaLine(c: any): string {
  const placeholder = (s: string) => !s || /no (classes|species|race)/i.test(s);
  const cls = !placeholder(c.classDescription) ? c.classDescription : !placeholder(c.raceName) ? c.raceName : "New character";
  return [cls, c.campaignName].filter(Boolean).join("  ·  ");
}

function setPickerLabel(c: any | null) {
  ($("charPickerLabel") as HTMLElement).textContent = c
    ? `${c.name}${c.level ? `  ·  Lvl ${c.level}` : ""}`
    : "Select a character…";
}

// Populate the custom picker from the signed-in D&D Beyond session (falls back to the ID box).
let didAutoLoad = false;
async function refreshCharacterList(): Promise<boolean> {
  const picker = $("charPicker");
  const idBox = $("charId") as HTMLInputElement;
  const refreshBtn = $("charRefresh");
  const res = await window.api.listCharacters().catch(() => ({ ok: false, characters: [] as any[] }));
  if (!res.ok || !res.characters?.length) {
    // Not signed in yet (or no characters). Show the ID box, but KEEP the refresh
    // button so signing in later can recover — and hint how in its tooltip.
    picker.hidden = true; idBox.hidden = false;
    refreshBtn.hidden = false;
    refreshBtn.title = "Sign in to D&D Beyond in the right pane, then click to load your characters";
    return false;
  }
  // Prefer the last character you opened; else keep the current pick; else the most recent.
  const saved = lastCharId();
  if (saved && res.characters.some((c) => String(c.id) === saved)) pickerCharId = saved;
  else if (!res.characters.some((c) => String(c.id) === pickerCharId)) pickerCharId = String(res.characters[0].id);
  const list = $("charPickerList");
  list.innerHTML = "";
  for (const c of res.characters) {
    const row = document.createElement("div");
    row.className = "cp-row" + (String(c.id) === pickerCharId ? " sel" : "");
    row.dataset.id = String(c.id);
    const initial = (c.name || "?").trim().charAt(0).toUpperCase() || "?";
    row.innerHTML =
      `<span class="cp-badge" style="background:${badgeColor(c.name || "")}">${initial}</span>` +
      `<span class="cp-info"><span class="cp-name">${esc(c.name)}</span><span class="cp-meta">${esc(charMetaLine(c))}</span></span>` +
      `<span class="cp-lvl">${c.level ? "Lvl " + c.level : ""}</span>`;
    row.onclick = () => {
      pickerCharId = String(c.id);
      setPickerLabel(c);
      closePicker();
      load();
    };
    list.appendChild(row);
  }
  setPickerLabel(res.characters.find((c) => String(c.id) === pickerCharId) || null);
  picker.hidden = false; refreshBtn.hidden = false; idBox.hidden = true;
  refreshBtn.title = "Reload your character list";
  // Auto-open the last character the first time the list resolves (don't clobber a loaded one).
  if (!didAutoLoad && !model && pickerCharId) { didAutoLoad = true; load(); }
  return true;
}

function openPicker() { $("charPickerList").hidden = false; }
function closePicker() { $("charPickerList").hidden = true; }
$("charPickerBtn").onclick = (e) => { e.stopPropagation(); $("charPickerList").hidden ? openPicker() : closePicker(); };
document.addEventListener("click", (e) => { if (!(e.target as HTMLElement).closest("#charPicker")) closePicker(); });
$("charRefresh").onclick = () => refreshCharacterList();
// "⇦ Menu" returns to the splash to pick a different source/VTT (works for every source; the
// account sign-out lives on the splash now, since each site handles its own login in its pane).
$("logoutBtn").onclick = () => window.api.showSplash();
// Populate the shared picker from the user's poke5e trainers (read from the poke5e pane's local
// list), so they auto-load like D&D Beyond instead of pasting a key. Returns true if any found.
async function refreshPoke5eTrainers(reloadPane = false): Promise<boolean> {
  // A manual ⟳ reloads the poke5e web pane first so its own list re-renders (e.g. after a deletion),
  // then rebuilds Conduit's picker (which drops trainers whose read key no longer resolves).
  if (reloadPane) { setStatus("Reloading poke5e…"); await window.api.poke5eReloadPane().catch(() => {}); }
  const res = await window.api.listPoke5eTrainers(getPoke5eKeys()).catch(() => ({ ok: false, trainers: [] as any[] }));
  const trainers = res.trainers || [];
  if (!trainers.length) return false;
  const saved = lastCharId();
  if (saved && trainers.some((t) => t.readKey === saved)) pickerCharId = saved;
  else if (!trainers.some((t) => t.readKey === pickerCharId)) pickerCharId = trainers[0].readKey;
  const list = $("charPickerList");
  list.innerHTML = "";
  for (const t of trainers) {
    const row = document.createElement("div");
    row.className = "cp-row" + (t.readKey === pickerCharId ? " sel" : "");
    row.dataset.id = t.readKey;
    const initial = (t.name || "?").trim().charAt(0).toUpperCase() || "?";
    row.innerHTML =
      `<span class="cp-badge" style="background:${badgeColor(t.name || "")}">${initial}</span>` +
      `<span class="cp-info"><span class="cp-name">${esc(t.name)}</span><span class="cp-meta">Pokémon 5e trainer${t.level ? " · Lvl " + t.level : ""}</span></span>`;
    row.onclick = () => { pickerCharId = t.readKey; setPickerLabel(t); closePicker(); load(); };
    list.appendChild(row);
  }
  setPickerLabel(trainers.find((t) => t.readKey === pickerCharId) || null);
  $("charPicker").hidden = false;
  $("charRefresh").hidden = false;
  ($("charId") as HTMLInputElement).hidden = true;
  if (!didAutoLoad && !model && pickerCharId) { didAutoLoad = true; load(); }
  return true;
}

// Adapt the loader to the character source chosen on the splash, then start the right flow.
(async function initSource() {
  try {
    const cfg = await window.api.getConfig();
    activeSource = cfg?.source === "poke5e" ? "poke5e" : cfg?.source === "monster" ? "monster" : "ddb";
  } catch { /* default to ddb */ }

  // The Pokédex is poke5e-only — reveal its Poké Ball button for poke5e, drop it for D&D Beyond / Monsters.
  const pdxBtn = document.getElementById("dexBtn");
  if (activeSource === "poke5e") { pdxBtn?.removeAttribute("hidden"); await loadHidden(); } // roster hide/show filter
  else pdxBtn?.remove();

  if (activeSource === "monster") {
    // Monster/NPC: a search box with a results dropdown; picking a creature loads it read-only.
    $("charPicker").hidden = true;
    $("charRefresh").hidden = true;
    $("ddbStatus").hidden = true;
    ($("loadBtn") as HTMLElement).hidden = true;
    const idBox = $("charId") as HTMLInputElement;
    idBox.hidden = false;
    idBox.placeholder = "Search a monster… e.g. Goblin";
    const srcBtn = $("paneSeg").querySelector('[data-pane="ddb"]');
    if (srcBtn) srcBtn.textContent = "Monsters";
    // Source toggle: D&D Beyond (your owned Monster Manual + SRD) vs Open5e (SRD + community).
    let monsterSrc: "ddb" | "open5e" = "ddb";
    const toggle = document.createElement("div");
    toggle.className = "mon-toggle";
    toggle.innerHTML = `<button data-src="ddb" class="on">D&D Beyond</button><button data-src="open5e">Open5e</button>`;
    $("loader").insertBefore(toggle, idBox);
    const results = document.createElement("div");
    results.className = "mon-results";
    results.hidden = true;
    $("loader").appendChild(results);
    let timer: ReturnType<typeof setTimeout>;
    const renderResults = (hits: { slug: string; name: string; cr: string; type: string }[]) => {
      results.innerHTML = hits
        .map((h) => `<div class="cp-row" data-slug="${esc(h.slug)}"><span class="cp-info"><span class="cp-name">${esc(h.name)}</span><span class="cp-meta">${h.cr ? "CR " + esc(h.cr) : ""}${h.type ? " · " + esc(h.type) : ""}</span></span></div>`)
        .join("");
      results.hidden = hits.length === 0;
      results.querySelectorAll<HTMLElement>(".cp-row").forEach((row) => {
        row.onclick = () => {
          results.hidden = true;
          idBox.value = row.querySelector(".cp-name")?.textContent || "";
          loadMonster(row.dataset.slug!, idBox.value, monsterSrc);
        };
      });
    };
    const doSearch = async () => {
      const q = idBox.value.trim();
      if (q.length < 2) { results.hidden = true; return; }
      const res = monsterSrc === "ddb"
        ? await window.api.searchDdbMonsters(q).catch(() => ({ ok: false, results: [] as any[] }))
        : await window.api.searchMonsters(q).catch(() => ({ ok: false, results: [] as any[] }));
      // Distinguish a service failure (ok:false) from a genuine no-match — otherwise an outage looks
      // identical to "no such creature" and the user retries a name that was never the problem.
      if ((res as any).ok === false) {
        const svc = monsterSrc === "ddb" ? "D&D Beyond" : "Open5e";
        results.innerHTML = `<div class="cp-note">Couldn't reach the ${svc} monster service — check your connection and try again.</div>`;
        results.hidden = false; return;
      }
      const hits = res.results || [];
      if (!hits.length) {
        results.innerHTML = `<div class="cp-note">No creatures match “${esc(q)}”.</div>`;
        results.hidden = false; return;
      }
      renderResults(hits);
    };
    toggle.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
      b.onclick = () => {
        toggle.querySelectorAll("button").forEach((x) => x.classList.remove("on"));
        b.classList.add("on");
        monsterSrc = (b.dataset.src as "ddb" | "open5e") || "ddb";
        doSearch();
      };
    });
    idBox.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(doSearch, 350); });
    idBox.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") { clearTimeout(timer); doSearch(); } });
    document.addEventListener("click", (e) => { if (!(e.target as HTMLElement).closest("#loader")) results.hidden = true; });
    return;
  }

  if (activeSource === "poke5e") {
    const srcBtn = $("paneSeg").querySelector('[data-pane="ddb"]');
    if (srcBtn) srcBtn.textContent = "poke5e";
    $("ddbStatus").hidden = true; // no spell-slot sync for poke5e
    const idBox = $("charId") as HTMLInputElement;
    idBox.placeholder = "poke5e share link or read key";
    $("charRefresh").onclick = () => refreshPoke5eTrainers(true);
    // Auto-discover the trainers you've opened in poke5e (like the D&D Beyond list). The poke5e
    // pane may still be loading, so poll a few times before falling back to the paste box.
    for (let i = 0; i < 12; i++) {
      if (await refreshPoke5eTrainers()) return; // got a trainer picker
      await new Promise((r) => setTimeout(r, 2000));
    }
    // None found in poke5e's local list → paste box.
    $("charPicker").hidden = true;
    $("charRefresh").hidden = true;
    idBox.hidden = false;
    const saved = lastCharId();
    if (saved) idBox.value = saved;
    return;
  }

  // D&D Beyond: poll for the character list on startup. On a fresh machine the DDB pane isn't
  // signed in yet, so keep retrying (every 3s, up to ~90s) until it resolves — that way the
  // picker appears on its own once you sign in, without a manual refresh.
  for (let i = 0; i < 30; i++) {
    if (await refreshCharacterList()) return; // got the list — stop polling
    if (!$("charPicker").hidden) return; // a manual refresh succeeded meanwhile
    await new Promise((r) => setTimeout(r, 3000));
  }
})();
/** Switch the sheet's Roll mode (normal / advantage / disadvantage), as clicking its button does. */
function setAdvMode(mode: AdvMode) {
  $("advSeg").querySelector<HTMLElement>(`button[data-adv="${mode}"]`)?.click();
}
$("advSeg").querySelectorAll("button").forEach((b) => {
  b.addEventListener("click", () => {
    $("advSeg").querySelectorAll("button").forEach((x) => x.classList.remove("on"));
    b.classList.add("on");
    adv = (b.getAttribute("data-adv") as AdvMode) || "normal";
  });
});
$("longRestBtn").onclick = () => {
  if (activeSource !== "poke5e") return;
  // Solo team or read-only → just do the single long rest (no menu). With a team of >1 on an owned
  // trainer, offer the scope choice: this Pokémon (or the trainer) vs. the whole team.
  if (!(writable && pokeTeamCount > 1)) { poke5eLongRest(); return; }
  openLongRestMenu($("restMenuBtn"));
};
$("shortRestBtn").onclick = () => poke5eShortRest();
$("pokecentreBtn").onclick = () => pokecentre();
document.querySelectorAll<HTMLElement>('[data-kind="initiative"]').forEach((b) => {
  b.onclick = () => doRoll({ kind: "initiative" });
});

// ---- Roll extras: ad-hoc modifier, whisper, reroll ----
const modInput = $("adhocMod") as HTMLInputElement;
function syncAdhoc() {
  adhocMod = Math.trunc(Number(modInput.value) || 0);
  modInput.value = String(adhocMod);
  ($("adhocMod").closest(".ex-mod") as HTMLElement).classList.toggle("active", adhocMod !== 0);
}
function resetAdhoc() { modInput.value = "0"; syncAdhoc(); }
modInput.addEventListener("input", syncAdhoc);
$("modUp").onclick = () => { modInput.value = String((Number(modInput.value) || 0) + 1); syncAdhoc(); };
$("modDown").onclick = () => { modInput.value = String((Number(modInput.value) || 0) - 1); syncAdhoc(); };
$("whisperToggle").onclick = () => {
  whisperOn = !whisperOn;
  $("whisperToggle").classList.toggle("on", whisperOn);
};
function setCritNext(on: boolean) { critNext = on; $("critToggle").classList.toggle("on", on); }
$("critToggle").onclick = () => setCritNext(!critNext);

// Hold-to-modify: Alt-click any rollable for one-off advantage, Shift-click for disadvantage — without
// touching the sticky Adv/Dis control. Captured on pointerdown (capture phase, so it runs before the
// row's own click handler) and cleared after that one gesture's synchronous roll dispatch.
let clickAdv: AdvMode | null = null;
document.addEventListener("pointerdown", (e) => {
  const pe = e as PointerEvent;
  clickAdv = pe.altKey ? "advantage" : pe.shiftKey ? "disadvantage" : null;
  if (clickAdv) setTimeout(() => { clickAdv = null; }, 0);
}, true);

// Keyboard niceties: Cmd/Ctrl+F focuses the sheet's filter box; Escape clears it when it's focused,
// and otherwise closes the Notebook (parity with the Pokédex's own Escape-to-close).
document.addEventListener("keydown", (e) => {
  const ke = e as KeyboardEvent;
  const search = $("search") as HTMLInputElement | null;
  if ((ke.metaKey || ke.ctrlKey) && ke.key.toLowerCase() === "f") {
    if (search && search.offsetParent !== null) { e.preventDefault(); search.focus(); search.select(); }
    return;
  }
  if (ke.key === "Escape") {
    if (search && search.offsetParent !== null && document.activeElement === search && search.value) {
      search.value = ""; search.dispatchEvent(new Event("input")); return;
    }
    // Don't steal Escape from an open modal (catch/evo/PP/item) — those wire their own handlers.
    if (!$("notebook").hidden && !document.querySelector(".catch-overlay.open")) setView("character");
  }
});
$("rerollBtn").onclick = () => { if (lastRollRequest) fireRoll(lastRollRequest); };
document.querySelector("#stabNote .sn-x")?.addEventListener("click", () => showStabNote(null));

// Roster dropdown: the ▾ caret (and clicking the name) opens the character/team switcher.
function toggleRosterMenu(e: Event) {
  e.stopPropagation();
  if (($("rosterToggle") as HTMLButtonElement).hidden) return; // solo character → no switcher
  ($("rosterMenu") as HTMLElement).hidden ? openRosterMenu() : closeRosterMenu();
}
$("rosterToggle").onclick = toggleRosterMenu;
$("charName").onclick = toggleRosterMenu;
$("reloadChar").onclick = () => reloadCurrent();
$("exportPdfBtn").onclick = () => exportSheetPdf();
$("restorePpBtn").onclick = () => openRestorePp();

// ── Restore PP (Ether / Elixir / Leppa) ─────────────────────────────────────────────────────────
// One picker used from both sheets. On a Pokémon it targets that Pokémon; on a trainer you pick a
// team Pokémon. It shows each move's current/max PP so you can see what an item will fill, then
// consumes one item from the trainer's bag and writes the restored PP back (poke5e-only).
type PpWiz = { pid: number | null; pName: string; items: any[]; itemId: string | null; moves: any[] | null; learnedId: number | null };
let ppWiz: PpWiz | null = null;

function ensurePpOverlay(): HTMLElement {
  let ov = document.getElementById("ppWizard");
  if (!ov) {
    ov = document.createElement("div"); ov.id = "ppWizard"; ov.className = "catch-overlay";
    ov.innerHTML = `<div class="catch-modal evo-modal" role="dialog" aria-modal="true" aria-label="Restore PP"><button class="cm-x" id="ppX" title="Close">✕</button><div id="ppBody"></div></div>`;
    document.body.appendChild(ov);
    ov.addEventListener("click", (e) => { if (e.target === ov) closePpWizard(); });
    (ov.querySelector("#ppX") as HTMLElement).onclick = closePpWizard;
    document.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Escape" && ov!.classList.contains("open")) closePpWizard(); });
  }
  return ov;
}
function closePpWizard() { document.getElementById("ppWizard")?.classList.remove("open"); }

async function openRestorePp(preselect: string | null = null) {
  const res = await window.api.poke5ePpItems().catch(() => ({ items: [], writable: false }));
  if (!res.writable) { setStatus("This trainer is read-only — can't use items", true); return; }
  if (!res.items.length) { setStatus("No Ether/Elixir/Leppa in the trainer's bag", true); return; }
  const onPokemon = isPoke5ePokemon();
  ppWiz = { pid: onPokemon ? Number(pmonId(activeRef)) || null : null, pName: onPokemon ? (model?.name || "Pokémon") : "", items: res.items, itemId: res.items.some((i: any) => i.itemId === preselect) ? preselect : null, moves: null, learnedId: null };
  ensurePpOverlay().classList.add("open");
  if (ppWiz.pid) await loadPpMoves(ppWiz.pid);
  renderPpWizard();
}

async function loadPpMoves(pid: number) {
  const r = await window.api.poke5ePokemonMovesPp(pid).catch(() => ({ moves: [] }));
  if (ppWiz) ppWiz.moves = r.moves;
}

function renderPpWizard() {
  const body = document.getElementById("ppBody");
  if (!body || !ppWiz) return;
  const w = ppWiz;
  let h = `<div class="cm-head"><div class="cm-name">Restore PP</div></div>`;

  // Target (only when launched from the trainer — on a Pokémon it's fixed).
  if (!w.pid) {
    const team = roster.filter((r) => r.id.startsWith("pmon:"));
    h += `<div class="pp-label">Target Pokémon</div><div class="ew-targets">` +
      team.map((r) => `<button class="ew-tgt" data-pid="${esc(pmonId(r.id))}"><span>${esc(r.name)}</span></button>`).join("") + `</div>`;
  } else {
    h += `<div class="ew-into">Restoring PP on <b>${esc(w.pName)}</b></div>`;
  }

  // Item choice.
  if (w.pid) {
    h += `<div class="pp-label">Item</div><div class="ew-targets">` + w.items.map((it) =>
      `<button class="ew-tgt${it.itemId === w.itemId ? " on" : ""}" data-item="${esc(it.itemId)}"><span>${esc(it.name)} ×${it.quantity}</span><span class="ew-cond">${esc(it.effect)}</span></button>`).join("") + `</div>`;
  }

  // Move list (with current PP) — for single-move items; shown once an item is chosen.
  const spec = w.items.find((it) => it.itemId === w.itemId);
  if (w.pid && spec) {
    const moves = w.moves || [];
    if (spec.scope === "one") {
      h += `<div class="pp-label">Move to restore <span class="muted-note">(+${spec.restore} PP)</span></div>`;
      h += moves.length
        ? `<div class="pp-moves">` + moves.map((m) => {
            const full = m.ppCur >= m.ppMax;
            return `<button class="pp-move${m.learnedId === w.learnedId ? " on" : ""}" data-lid="${m.learnedId}" ${full ? "disabled" : ""}><span class="pp-mn">${esc(m.name)}</span><span class="pp-pp">${m.ppCur}/${m.ppMax}${full ? " (full)" : ""}</span></button>`;
          }).join("") + `</div>`
        : `<div class="muted-note">No PP-tracked moves.</div>`;
    } else {
      h += `<div class="muted-note">Restores +${spec.restore} PP to <b>all</b> of ${esc(w.pName)}'s moves.</div>`;
    }
  }

  const ready = !!(w.pid && spec && (spec.scope === "all" || w.learnedId));
  h += `<div class="ew-actions"><button class="mini-btn" id="ppCancel">Cancel</button><button class="mini-btn ew-go" id="ppUse" ${ready ? "" : "disabled"}>Use ${spec ? esc(spec.name) : "item"}</button></div>`;
  body.innerHTML = h;

  body.querySelectorAll<HTMLElement>(".ew-tgt[data-pid]").forEach((b) => { b.onclick = async () => { w.pid = Number(b.dataset.pid); w.pName = roster.find((r) => pmonId(r.id) === b.dataset.pid)?.name || "Pokémon"; w.learnedId = null; await loadPpMoves(w.pid); renderPpWizard(); }; });
  body.querySelectorAll<HTMLElement>(".ew-tgt[data-item]").forEach((b) => { b.onclick = () => { w.itemId = b.dataset.item!; w.learnedId = null; renderPpWizard(); }; });
  body.querySelectorAll<HTMLElement>(".pp-move").forEach((b) => { b.onclick = () => { w.learnedId = Number(b.dataset.lid); renderPpWizard(); }; });
  (document.getElementById("ppCancel") as HTMLElement).onclick = closePpWizard;
  (document.getElementById("ppUse") as HTMLElement).onclick = () => usePpItem();
}

async function usePpItem() {
  if (!ppWiz || !ppWiz.pid || !ppWiz.itemId) return;
  const usedItemId = ppWiz.itemId;
  const r = await window.api.poke5eUsePpItem(ppWiz.pid, usedItemId, ppWiz.learnedId).catch(() => null);
  if (!r || !r.ok) { setStatus(r?.error || "Couldn't restore PP", true); return; }
  const n = r.restored?.length || 0;
  setStatus(`${r.itemName}: restored PP on ${n} move${n === 1 ? "" : "s"} ✓`);
  // If we're on the TRAINER's sheet (Option B), its bag is on screen — drop the consumed item's
  // count right away so the UI matches poke5e (a Pokémon sheet doesn't show the bag; switching back
  // to the trainer re-fetches it fresh anyway).
  if (activeSource === "poke5e" && !activeRef.startsWith("pmon:")) {
    const inv = inventory.find((i: any) => i.itemId === usedItemId);
    if (inv) { inv.quantity = r.remaining ?? Math.max(0, (Number(inv.quantity) || 1) - 1); noteEmptied(inv); renderInventory(); }
  }
  // Refresh the target Pokémon's moves/PP if it's the currently-loaded sheet (Option A).
  if (isPoke5ePokemon() && Number(pmonId(activeRef)) === ppWiz.pid) await reloadCurrent();
  const it = ppWiz.items.find((i) => i.itemId === usedItemId);
  if (it) it.quantity = r.remaining ?? Math.max(0, it.quantity - 1);
  ppWiz.items = ppWiz.items.filter((i) => i.quantity > 0);
  ppWiz.itemId = null; ppWiz.learnedId = null;
  if (ppWiz.pid) await loadPpMoves(ppWiz.pid);
  if (!ppWiz.items.length) { closePpWizard(); return; }
  renderPpWizard();
}

// Defenses rows for the printable sheet — mirrors the on-screen Defenses block: a poke5e Pokémon's
// type matchup (Weak ×4/×2 · Resist ×½/×¼ · Immune), else DDB's resist/immune/vulnerable.
function sheetDefenseRows(): { tier: string; detail: string }[] {
  const rows: { tier: string; detail: string }[] = [];
  const monTypes = (pokeMeta?.types ?? []).filter(Boolean);
  if (isPoke5ePokemon() && monTypes.length) {
    const m = typeMatchup(monTypes);
    const list = (arr: string[], mult: string) => arr.map((t) => `${cap(t)} ${mult}`).join(" · ");
    if (m.vulnerable.length) rows.push({ tier: "Vulnerable", detail: list(m.vulnerable, "×2") });
    if (m.resist.length) rows.push({ tier: "Resist", detail: list(m.resist, "×½") });
    if (m.immune.length) rows.push({ tier: "Immune", detail: m.immune.map(cap).join(" · ") });
    return rows;
  }
  if (defenses.immune.length) rows.push({ tier: "Immune", detail: defenses.immune.map(cap).join(", ") });
  if (defenses.resist.length) rows.push({ tier: "Resist", detail: defenses.resist.map(cap).join(", ") });
  if (defenses.vulnerable.length) rows.push({ tier: "Vulnerable", detail: defenses.vulnerable.map(cap).join(", ") });
  return rows;
}

// Build the printable-sheet DTO from the live sheet state and hand it to the main process to render
// → print → save as a PDF (D&D-Beyond-style layout).
async function exportSheetPdf() {
  if (!model) { setStatus("Load a character first", true); return; }
  const subtitle = charClassLine
    || (activeSource === "poke5e" ? (activeRef.startsWith("pmon:") ? "poke5e Pokémon" : "poke5e Trainer") : activeSource === "monster" ? "Monster" : "Character")
       + (model.level ? ` · Level ${model.level}` : "");
  const hdByDie = new Map<number, number>();
  for (const p of hitDice?.pools ?? []) hdByDie.set(p.die, (hdByDie.get(p.die) ?? 0) + p.total);
  const hd = hdByDie.size ? [...hdByDie].sort((a, b) => b[0] - a[0]).map(([die, n]) => `${n}d${die}`).join(" ") : null;
  const dto = buildSheetDto({
    model, subtitle,
    ac: acValue,
    hp: hp ? { current: hp.current, max: hp.max, temp: hp.temp } : null,
    hitDice: hd,
    weapons, spellcasting, spellSlots, inventory, feats,
    imageUrl: pokeMeta?.sprite || "", // Pokémon art (main embeds it into the PDF)
    defenses: sheetDefenseRows(), // DDB resist/immune/vuln, or a poke5e Pokémon's type matchup
  });
  const btn = $("exportPdfBtn") as HTMLButtonElement;
  btn.disabled = true;
  const r = await window.api.exportCharacterPdf(dto).catch(() => ({ ok: false, error: "failed" } as any));
  btn.disabled = false;
  if (!r || r.canceled) return;
  if (!r.ok) { setStatus(r.error || "Couldn't export the PDF", true); return; }
  setStatus(`Saved PDF ✓`);
}

// Reveal + copy the loaded poke5e trainer's keys so they can be backed up. The write key is a
// secret cached only in the poke5e pane — it can't be regenerated if lost, so make it retrievable.
$("keysBtn").onclick = async () => {
  const k = await window.api.poke5eKeys().catch(() => null);
  if (!k?.ok) { setStatus(k?.error || "Load a trainer first", true); return; }
  const block = [
    `poke5e trainer: ${k.name}`,
    `Read key:  ${k.readKey}`,
    k.writeKey ? `Write key: ${k.writeKey}` : `Write key: (none cached — this trainer was loaded read-only)`,
  ].join("\n");
  await window.api.copyText(block).catch(() => {});
  setStatus(`🔑 Read ${k.readKey}${k.writeKey ? ` · Write ${k.writeKey}` : " · (read-only)"} — copied to clipboard`);
};
$("removeTrainerBtn").onclick = () => removeCurrent();
$("evolveBtn").onclick = () => openEvoWizard();
$("deleteTrainerBtn").onclick = () => deleteCurrentTrainer();

// ---- Hit points ----
// Fill the damage-type dropdown for the active source: poke5e uses the 18 Pokémon types (for type
// effectiveness), D&D / monsters use the 5e damage types (for resistances). Refilled on each load.
function populateDamageTypes() {
  const sel = $("hpDamageType") as HTMLSelectElement;
  const cur = sel.value;
  const list = [...(activeSource === "poke5e" ? POKE_TYPES : DAMAGE_TYPES)].sort(); // alphabetical dropdown
  sel.innerHTML = `<option value="">untyped</option>`;
  for (const dt of list) { const o = document.createElement("option"); o.value = dt; o.textContent = cap(dt); sel.appendChild(o); }
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
}
populateDamageTypes();
$("hpDamage").onclick = () => applyHp("damage");
$("hpHeal").onclick = () => applyHp("heal");
$("bindToken").onclick = () => toggleBindToken();
$("levelUpBtn").onclick = () => { void openLevelUp(); };
($("hpAmount") as HTMLInputElement).addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") applyHp("damage"); });
($("hpTemp") as HTMLInputElement).addEventListener("change", () => {
  if (!hp) return;
  const t = Math.max(0, Math.floor(Number(($("hpTemp") as HTMLInputElement).value) || 0));
  if (t !== hp.temp) commitHp(hp.removed, t);
});
// Close any open popover. In a multi-WebContentsView window, clicking the RIGHT pane (Roll20/DDB)
// never reaches this document, so an in-document outside-click listener alone can't catch it —
// hence also closing on window blur (focus left the sheet pane) and on Escape.
function closePopovers() {
  $("condList").hidden = true;
  $("charPickerList").hidden = true;
}
window.addEventListener("blur", closePopovers);
document.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Escape") closePopovers(); });

// Conditions picker popover
$("condAddBtn").onclick = (e) => { e.stopPropagation(); const l = $("condList"); l.hidden = !l.hidden; };
document.addEventListener("click", (e) => { if (!(e.target as HTMLElement).closest("#conditions")) $("condList").hidden = true; });

$("hpUndo").onclick = () => {
  if (!hpUndo) return;
  const u = hpUndo;
  hpUndo = null;
  ($("hpUndo") as HTMLButtonElement).disabled = true;
  commitHp(u.removed, u.temp, /*recordUndo*/ false); // undo is a plain revert, not a new undo point
};

// ---- Remember & auto-load the last character opened ----
function rememberLastChar(id: string) {
  try { localStorage.setItem("lastCharId", id); } catch { /* ignore */ }
}
function lastCharId(): string | null {
  try { return localStorage.getItem("lastCharId"); } catch { return null; }
}

// Token bindings persist per character ref, so a bound token survives app restart / character switch
// (and, with auto-rebind below, a map change or rename).
function saveBinding() {
  try {
    if (!activeRef) return;
    if (boundToken) localStorage.setItem("bind:" + activeRef, JSON.stringify(boundToken));
    else localStorage.removeItem("bind:" + activeRef);
  } catch { /* ignore */ }
}
function loadBinding(ref: string): { id: string; name: string } | null {
  try { const s = localStorage.getItem("bind:" + ref); return s ? JSON.parse(s) : null; } catch { return null; }
}

// The app's own memory of poke5e read keys the user has loaded (so the picker rebuilds even if
// poke5e's local list is empty — e.g. the trainer was first opened via a pasted link).
function getPoke5eKeys(): string[] {
  try { return JSON.parse(localStorage.getItem("poke5eKeys") || "[]"); } catch { return []; }
}
function addPoke5eKey(key: string) {
  if (!key) return;
  try {
    const keys = getPoke5eKeys();
    if (!keys.includes(key)) { keys.push(key); localStorage.setItem("poke5eKeys", JSON.stringify(keys)); }
  } catch { /* ignore */ }
}
function forgetPoke5eKey(key: string) {
  if (!key) return;
  try { localStorage.setItem("poke5eKeys", JSON.stringify(getPoke5eKeys().filter((k) => k !== key))); } catch { /* ignore */ }
}

// Shared teardown after a trainer leaves the list (removed or deleted): forget its key, refresh the
// picker (reloads the poke5e pane + drops it), and load whatever trainer remains.
async function afterTrainerGone(readKey?: string) {
  if (readKey) forgetPoke5eKey(readKey);
  model = null;
  $("sheet").hidden = true;
  const stillHave = await refreshPoke5eTrainers(true);
  if (stillHave && pickerCharId) { didAutoLoad = false; load(); }
}

// "Remove" is context-aware: on a Pokémon it removes that Pokémon from the trainer; on the trainer
// it forgets the trainer from your list.
function removeCurrent(): Promise<void> {
  return activeSource === "poke5e" && activeRef.startsWith("pmon:") ? removeCurrentPokemon() : removeCurrentTrainer();
}

// Remove the selected Pokémon from the trainer (permanent on poke5e; main shows a confirm dialog).
async function removeCurrentPokemon() {
  const pid = pmonId(activeRef);
  if (!pid) return;
  const r = await window.api.poke5eRemovePokemon(Number(pid)).catch(() => null);
  if (!r || r.canceled) return;
  if (!r.ok) { setStatus(r.error || "Couldn't remove the Pokémon", true); return; }
  setStatus("Pokémon removed from the trainer ✓");
  gmRosterCache = null; // force a team re-fetch so the roster switcher drops it
  const trainerRef = activeRefTrainerKey() || pickerCharId; // fall back to the loaded trainer
  if (trainerRef) await switchTo(trainerRef);
  else { model = null; $("sheet").hidden = true; }
}

// "Remove" — forget the loaded trainer from your list only (stays in poke5e; re-add with its read key).
async function removeCurrentTrainer() {
  const r = await window.api.poke5eRemoveTrainer().catch(() => null);
  if (!r?.ok) { setStatus(r?.error || "Couldn't remove trainer", true); return; }
  setStatus("Removed from your list (still in poke5e — re-add with its read key)");
  await afterTrainerGone(r.readKey);
}

// ── Evolution ─────────────────────────────────────────────────────────────
// The Evolve button (eligible targets, owned Pokémon) + the pending-ASI reminder banner.
function renderEvoBar(canEvolve: boolean) {
  const bar = $("evoBar") as HTMLElement, btn = $("evolveBtn") as HTMLElement, banner = $("asiBanner") as HTMLElement;
  const showBtn = canEvolve && evolveTargets.length > 0;
  btn.hidden = !showBtn;
  if (showBtn) btn.textContent = evolveTargets.length === 1 ? `✨ Evolve to ${evolveTargets[0]!.name}` : "✨ Evolve…";
  if (asiPending) {
    banner.hidden = false;
    const txt = asiPending.feat
      ? `✨ Evolved to ${esc(asiPending.toSpecies)} — add its +${asiPending.asi} ASI feat on poke5e.`
      : `✨ Evolved to ${esc(asiPending.toSpecies)} — ${asiPending.remaining} of ${asiPending.asi} ASI to spend on poke5e (ability points or a feat).`;
    banner.innerHTML = `<span class="asi-txt">${txt}</span><button id="asiDismiss" class="asi-x" title="Dismiss this reminder">Dismiss</button>`;
    const d = document.getElementById("asiDismiss"); if (d) d.onclick = dismissAsi;
  } else {
    banner.hidden = true; banner.innerHTML = "";
  }
  bar.hidden = btn.hidden && banner.hidden;
}

async function dismissAsi() {
  const pid = pmonId(activeRef); if (!pid) return;
  await window.api.poke5eEvoDismiss(Number(pid)).catch(() => {});
  asiPending = null;
  renderEvoBar(activeSource === "poke5e" && activeRef.startsWith("pmon:") && writable);
}

// ── Experience tracker (poke5e Pokémon) ────────────────────────────────────────────────────────
// Shows the Pokémon's EXP, progress to the next level, and an editable total + quick "add" — the
// incremental tracker from poke5e.app. Write-key gated; leveling itself is still done on poke5e.
function renderExpBar(isPokemon: boolean) {
  const bar = $("expBar") as HTMLElement;
  if (!isPokemon || !pokeMeta) { bar.hidden = true; bar.innerHTML = ""; return; }
  const exp = Number(pokeMeta.exp) || 0;
  const level = model?.level || 1;
  const { pct, readyToLevel } = expProgress(exp, level);
  const until = expUntilLevelUp(exp, level);
  const note = level >= MAX_LEVEL ? "Max level"
    : readyToLevel ? `⭐ Ready to level up`
    : `${formatExp(until)} to Lv ${level + 1}`;
  const controls = writable
    ? `<input id="expInput" class="exp-input" type="number" min="0" value="${exp}" title="Set total EXP">`
      + `<span class="exp-add"><input id="expAdd" class="exp-input sm" type="number" min="1" placeholder="+ gained"><button id="expAddBtn" class="mini-btn">Add</button></span>`
    : `<b class="exp-val">${formatExp(exp)}</b>`;
  bar.hidden = false;
  const lvlBtn = writable && level < MAX_LEVEL ? `<button id="expLvlBtn" class="mini-btn lvl-btn${readyToLevel ? " ready" : ""}" title="Level up: roll the hit die for HP on Roll20 and save the new level to poke5e">⬆ Level up</button>` : "";
  bar.innerHTML = `<span class="exp-lbl">EXP</span>${controls}<span class="exp-note${readyToLevel ? " ready" : ""}">${note}</span>${lvlBtn}`
    + `<div class="exp-track"><div class="exp-fill" style="width:${Math.round(pct * 100)}%"></div></div>`;
  if (writable) {
    const inp = document.getElementById("expInput") as HTMLInputElement | null;
    if (inp) inp.onchange = () => setExp(Math.max(0, Math.round(Number(inp.value) || 0)));
    const add = document.getElementById("expAdd") as HTMLInputElement | null;
    const addBtn = document.getElementById("expAddBtn");
    if (addBtn) addBtn.onclick = () => { const g = Math.round(Number(add?.value) || 0); if (g) { setExp(exp + g); if (add) add.value = ""; } };
    const lb = document.getElementById("expLvlBtn"); if (lb) lb.onclick = () => { void openLevelUp(); };
  }
}

async function setExp(newExp: number) {
  if (!pokeMeta || !writable) return;
  const prev = Number(pokeMeta.exp) || 0;
  const next = Math.max(0, Math.round(newExp));
  if (next === prev) return;
  pokeMeta.exp = next; // optimistic
  renderExpBar(true);
  const pid = pmonId(activeRef);
  const r = pid ? await window.api.poke5eSetExp(Number(pid), next).catch(() => ({ ok: false, error: "failed" } as any)) : { ok: false, error: "No Pokémon loaded" };
  if (!r.ok) { pokeMeta.exp = prev; renderExpBar(true); setStatus(r.error || "Couldn't save EXP", true); return; }
  setStatus(`EXP set to ${formatExp(next)} ✓`);
}

// ── Level up (poke5e trainer or Pokémon) ───────────────────────────────────────────────────────
// poke5e's Level Up, minus its choices: +1 level and hit die, and HP from a hit-die roll made publicly
// on Roll20 (or poke5e's average). Saved straight to poke5e. Choices the level brings (ASI or feat,
// new moves, a path …) are listed, and stay as a reminder until dismissed — they're made on poke5e.
type LevelInfo = Awaited<ReturnType<typeof window.api.poke5eLevelUpInfo>>;
let lvlInfo: LevelInfo | null = null;
let lvlState: { busy: boolean; msg?: string; err?: boolean; manual?: boolean; done?: { level: number; from: number; to: number; how: string } } = { busy: false };

function ensureLvlOverlay(): HTMLElement {
  let ov = document.getElementById("lvlWizard");
  if (!ov) {
    ov = document.createElement("div"); ov.id = "lvlWizard"; ov.className = "catch-overlay";
    ov.innerHTML = `<div class="catch-modal evo-modal" role="dialog" aria-modal="true" aria-label="Level up"><button class="cm-x" id="lwX" title="Close">✕</button><div id="lwBody"></div></div>`;
    document.body.appendChild(ov);
    ov.addEventListener("click", (e) => { if (e.target === ov && !lvlState.busy) closeLevelUp(); });
    (ov.querySelector("#lwX") as HTMLElement).onclick = () => { if (!lvlState.busy) closeLevelUp(); };
    document.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Escape" && ov!.classList.contains("open") && !lvlState.busy) closeLevelUp(); });
  }
  return ov;
}
function closeLevelUp() { document.getElementById("lvlWizard")?.classList.remove("open"); lvlInfo = null; }

async function openLevelUp() {
  if (activeSource !== "poke5e" || !writable) return;
  const info = await window.api.poke5eLevelUpInfo().catch(() => null);
  if (!info?.ok) { setStatus(info?.error || "Couldn't start the level-up", true); return; }
  lvlInfo = info;
  lvlState = { busy: false };
  ensureLvlOverlay().classList.add("open");
  renderLevelUp();
}

/** "1d8 + 2" style formula text for the dialog. */
function lvlFormula(i: LevelInfo): string {
  const m = i.mod || 0;
  return `1d${i.die}${m ? (m > 0 ? ` + ${m}` : ` − ${Math.abs(m)}`) : ""}`;
}
/** Roll20 template-safe text (a nickname mustn't break the {{…}} card). */
const tplSafe = (t: string) => String(t).replace(/[{}[\]|=]/g, "");

function renderLevelUp() {
  const body = document.getElementById("lwBody");
  const i = lvlInfo;
  if (!body || !i) return;
  const next = (i.level || 1) + 1;
  const parts = [`d${i.die}`, `CON ${sgn(i.conMod || 0)}`, i.featBonus ? `Tough +${i.featBonus}` : ""].filter(Boolean).join(" · ");
  let h = `<div class="cm-head"><div class="cm-name">⬆ Level up ${esc(i.name || "")}</div></div>`;
  if (lvlState.done) {
    const d = lvlState.done;
    h += `<div class="ew-stats">${evoStatRow("Level", d.level - 1, d.level)}${evoStatRow("Max HP", d.from, d.to)}</div>`
      + `<div class="ew-hp-note">${esc(d.how)} — saved to poke5e ✓</div>`;
  } else {
    h += `<div class="ew-stats">${evoStatRow("Level", i.level, next)}${evoStatRow("Hit dice", i.level, next)}`
      + `<div class="ew-stat"><span class="ew-k">Max HP</span><span class="ew-v chg">${i.hpMax} → ${i.hpMax} + (${esc(lvlFormula(i))})</span></div></div>`
      + `<div class="ew-hp-note">HP roll: ${esc(parts)}, at least 1. Rolled publicly on Roll20; current HP goes up by the same amount.</div>`;
  }
  if (i.notes?.length) h += `<div class="lw-notes"><div class="lw-notes-h">Level ${next} also brings</div><ul>${i.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div>`;
  if (lvlState.msg) h += `<div class="ew-hp-note${lvlState.err ? " err" : ""}">${esc(lvlState.msg)}</div>`;
  if (lvlState.manual && !lvlState.done) h += `<div class="lw-manual"><input id="lwTotal" class="exp-input" type="number" min="1" max="${Math.max(1, i.die! + (i.mod || 0))}" placeholder="Total"><button class="mini-btn" id="lwManual">Level up with this total</button></div>`;
  if (lvlState.done) h += `<div class="ew-actions"><button class="mini-btn ew-go" id="lwClose">Done</button></div>`;
  else h += `<div class="ew-actions"><button class="mini-btn" id="lwCancel" ${lvlState.busy ? "disabled" : ""}>Cancel</button>`
    + `<button class="mini-btn" id="lwAvg" ${lvlState.busy ? "disabled" : ""} title="poke5e's default instead of a roll">Take the average (+${i.average})</button>`
    + `<button class="mini-btn ew-go" id="lwRoll" ${lvlState.busy ? "disabled" : ""}>${lvlState.busy ? "🎲 Rolling…" : `🎲 Roll ${esc(lvlFormula(i))} on Roll20`}</button></div>`;
  body.innerHTML = h;
  const on = (id: string, f: () => void) => { const el = document.getElementById(id); if (el) el.onclick = f; };
  on("lwClose", closeLevelUp);
  on("lwCancel", closeLevelUp);
  on("lwRoll", () => { void levelUpRoll(); });
  on("lwAvg", () => { void levelUpAverage(); });
  on("lwManual", () => {
    const v = Math.round(Number((document.getElementById("lwTotal") as HTMLInputElement | null)?.value));
    if (Number.isFinite(v) && v !== 0) void commitLevelUp(hpGainFromTotal(v), `Roll20 total ${v}`);
  });
}

async function levelUpRoll() {
  const i = lvlInfo; if (!i || lvlState.busy) return;
  lvlState = { busy: true }; renderLevelUp();
  const next = (i.level || 1) + 1;
  const total = await rollHpOnVtt(i.die!, i.mod || 0, `${tplSafe(i.name || "")} reaches level ${next}!`);
  if (total == null) {
    lvlState = { busy: false, manual: true, err: true, msg: "Couldn't read the roll back from Roll20. If it posted, type its total below; otherwise open a game and roll again." };
    renderLevelUp();
    return;
  }
  await commitLevelUp(hpGainFromTotal(total), `${pokeRollSpeaker() || "Rolled"} rolled ${total} (${lvlFormula(i)}) on Roll20`);
}

async function levelUpAverage() {
  const i = lvlInfo; if (!i || lvlState.busy) return;
  lvlState = { busy: true }; renderLevelUp();
  const next = (i.level || 1) + 1;
  // Still announced on the table, so everyone sees the level-up even without a roll.
  await say(`&{template:default} {{name=${tplSafe(i.name || "")} reaches level ${next}!}} {{HP gained=${i.average} (average)}}`, pokeRollSpeaker() || undefined);
  await commitLevelUp(i.average!, `Took the average, +${i.average}`);
}

async function commitLevelUp(gain: number, how: string) {
  const i = lvlInfo; if (!i) return;
  lvlState = { ...lvlState, busy: true }; renderLevelUp();
  const r = await window.api.poke5eLevelUp(i.level!, gain).catch(() => null);
  if (!r?.ok) { lvlState = { busy: false, manual: lvlState.manual, err: true, msg: r?.error || "Couldn't save the level-up to poke5e." }; renderLevelUp(); return; }
  lvlState = { busy: false, done: { level: r.level!, from: i.hpMax!, to: r.hpMax!, how: `${how} → +${r.gain} HP` } };
  renderLevelUp();
  const todo = (r.notes || []).filter((n) => /on poke5e/.test(n));
  saveLevelTodo(activeRef, todo.length ? { level: r.level!, notes: todo } : null);
  await reloadCurrent(); // new level, HP, hit dice, proficiency, STAB and move dice
  if (hp) { // the token's bar should show the new max straight away
    if (boundToken) window.api.r20SetTokenHpById(boundToken.id, hp.current, hp.max).catch(() => {});
    else if (model?.name) window.api.r20SetTokenHp(model.name, hp.current, hp.max).catch(() => {});
  }
  setStatus(`${r.name} is now level ${r.level} — Max HP ${r.hpMax} ✓`);
}

// The level's choices still to make on poke5e, kept per character until dismissed.
function loadLevelTodo(ref: string): { level: number; notes: string[] } | null {
  try { const s = localStorage.getItem("lvlTodo:" + ref); return s ? JSON.parse(s) : null; } catch { return null; }
}
function saveLevelTodo(ref: string, todo: { level: number; notes: string[] } | null) {
  try { if (todo) localStorage.setItem("lvlTodo:" + ref, JSON.stringify(todo)); else localStorage.removeItem("lvlTodo:" + ref); } catch { /* reminder only */ }
}
function renderLevelTodo() {
  const el = $("lvlBanner") as HTMLElement;
  const todo = activeSource === "poke5e" ? loadLevelTodo(activeRef) : null;
  if (!todo?.notes?.length) { el.hidden = true; el.innerHTML = ""; return; }
  el.hidden = false;
  el.innerHTML = `<span class="asi-txt">⬆ Level ${todo.level}: ${todo.notes.map(esc).join(" ")}</span><button id="lvlDismiss" class="asi-x" title="Done on poke5e — dismiss this reminder">Dismiss</button>`;
  (document.getElementById("lvlDismiss") as HTMLElement).onclick = () => { saveLevelTodo(activeRef, null); renderLevelTodo(); };
}

// ── Evolve wizard (matches poke5e: pick target → re-stat AC/HP → spend the ASI → save in place) ──
const EVO_ZERO = (): Record<string, number> => ({ STR: 0, DEX: 0, CON: 0, INT: 0, WIS: 0, CHA: 0 });

function ensureEvoOverlay(): HTMLElement {
  let ov = document.getElementById("evoWizard");
  if (!ov) {
    ov = document.createElement("div"); ov.id = "evoWizard"; ov.className = "catch-overlay";
    ov.innerHTML = `<div class="catch-modal evo-modal" role="dialog" aria-modal="true" aria-label="Evolve"><button class="cm-x" id="ewX" title="Close">✕</button><div id="ewBody"></div></div>`;
    document.body.appendChild(ov);
    ov.addEventListener("click", (e) => { if (e.target === ov) closeEvoWizard(); });
    (ov.querySelector("#ewX") as HTMLElement).onclick = closeEvoWizard;
    document.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Escape" && ov!.classList.contains("open")) closeEvoWizard(); });
  }
  return ov;
}
function closeEvoWizard() { document.getElementById("evoWizard")?.classList.remove("open"); }

const curMaxHp = () => evolveFrom?.hpMax ?? hp?.max ?? 0;

function openEvoWizard() {
  const first = evolveTargets[0];
  if (!first) return;
  evoWiz = { targetId: first.id, deltas: EVO_ZERO(), hpMax: curMaxHp(), tookFeat: false }; // HP carries over by default
  evoHpRoll = null;
  ensureEvoOverlay().classList.add("open");
  renderEvoWizard();
}

// The Roll20 speaker for a poke5e HP roll: the bound token if one is bound (v0.2.5 renames it to the
// poke5e name), otherwise the owning trainer — both are real Roll20 characters, so the roll attributes
// correctly and we can read the total back. Falls back to the Pokémon's own name only as a last resort.
function pokeRollSpeaker(): string { return boundToken?.name || pokeTrainerName || model?.name || ""; }

// Roll a level's HP on Roll20 (real dice on the VTT), read the total back, and return it. Dedicated
// path — NOT sendRoll — so combat toggles / the one-off modifier never leak into an HP roll.
async function rollHpOnVtt(die: number, mod: number, name: string, extraRows = ""): Promise<number | null> {
  const speaker = pokeRollSpeaker();
  const before = new Set((await window.api.roll20Scrape().catch(() => [])).map((r: any) => r.id));
  const modStr = mod ? (mod > 0 ? ` + ${mod}` : ` - ${Math.abs(mod)}`) : "";
  const card = `&{template:default} {{name=${name}}} {{HP roll=[[1d${die}${modStr}]]}}${extraRows}`;
  const inj = await say(card, speaker || undefined);
  if (!inj?.ok) return null;
  const sp = speaker.toLowerCase();
  for (let i = 0; i < 12; i++) { // up to ~6s for Roll20 to render the result
    await new Promise((r) => setTimeout(r, 500));
    const recs = await window.api.roll20Scrape().catch(() => []);
    const fresh = recs.filter((r: any) => !before.has(r.id) && r.total != null && !Number.isNaN(Number(r.total)));
    if (!fresh.length) continue;
    // Prefer the roll attributed to our speaker; match loosely because Roll20 shows the CHARACTER the
    // token represents (e.g. "002 - Ivysaur"), which may only contain our speaker name ("Ivysaur").
    const mine = fresh.filter((r: any) => {
      const c = String(r.character || "").trim().toLowerCase();
      return (!!sp && (c === sp || c.includes(sp) || sp.includes(c))) || /\bhp\b/i.test(String(r.name || ""));
    });
    const pick = (mine.length ? mine : fresh)[(mine.length ? mine : fresh).length - 1];
    const t = Number(pick.total);
    return Number.isFinite(t) ? t : null;
  }
  return null; // posted, but couldn't read the total back
}

function evoStatRow(label: string, from: unknown, to: unknown): string {
  const f = from ?? "—", t = to ?? "—";
  const changed = String(f) !== String(t);
  return `<div class="ew-stat"><span class="ew-k">${label}</span><span class="ew-v${changed ? " chg" : ""}">${esc(String(f))} → ${esc(String(t))}</span></div>`;
}

// A Pokémon's ability score as stored on poke5e — without any trainer-path increase the sheet shows —
// so evolving never writes a path bonus into poke5e.
function storedScore(ab: string): number {
  return storedScores?.[ab] ?? model?.abilities?.[ab as Ability]?.score ?? 10;
}

function stepAsi(ab: string, dir: number, asi: number) {
  if (!evoWiz) return;
  const used = ABILITIES.reduce((s, a) => s + (evoWiz!.deltas[a] || 0), 0);
  const cur = storedScore(ab);
  let d = evoWiz.deltas[ab] || 0;
  if (dir > 0) { if (used >= asi || cur + d >= 22) return; d++; } // poke5e caps a score at 22
  else { if (d <= 0) return; d--; }
  evoWiz.deltas[ab] = d;
  renderEvoWizard();
}

function renderEvoWizard() {
  const body = document.getElementById("ewBody");
  if (!body || !evoWiz) return;
  const t = evolveTargets.find((x) => x.id === evoWiz!.targetId) || evolveTargets[0];
  if (!t) return;
  // Evolution points can't buy a feat — except with the trainer's Researcher path (Evolution Expert),
  // which lets two of them go on one; the rest are still allocated.
  const canFeat = !!pathInfo?.evolutionExpert && (t.asi || 0) >= 2;
  if (!canFeat) evoWiz.tookFeat = false;
  const asi = (t.asi || 0) - (evoWiz.tookFeat ? 2 : 0); // points left to allocate
  const used = ABILITIES.reduce((s, a) => s + (evoWiz!.deltas[a] || 0), 0);
  const remaining = asi - used;
  let h = `<div class="cm-head"><div class="cm-name">Evolve ${esc(model?.name || "Pokémon")}</div></div>`;
  if (evolveTargets.length > 1) {
    h += `<div class="ew-targets">` + evolveTargets.map((x) =>
      `<button class="ew-tgt${x.id === t.id ? " on" : ""}" data-tid="${esc(x.id)}"><span>${esc(x.name)}</span>${x.cond ? `<span class="ew-cond">${esc(x.cond)}</span>` : ""}</button>`).join("") + `</div>`;
  } else {
    h += `<div class="ew-into">→ <b>${esc(t.name)}</b>${t.cond ? ` <span class="ew-cond">${esc(t.cond)}</span>` : ""}</div>`;
  }
  const newDie = parseInt(String(t.hitDie || "").replace(/\D/g, ""), 10) || 0;
  const conMod = model?.abilities?.CON?.mod ?? 0;
  const avgGain = newDie ? Math.max(1, Math.ceil(0.5 + newDie / 2) + conMod) : 0; // one level's HP at the new die
  h += `<div class="ew-stats">${evoStatRow("AC", evolveFrom?.ac, t.ac)}${evoStatRow("Hit die", evolveFrom?.hitDie, t.hitDie)}`
    + `<div class="ew-stat ew-hp-row"><span class="ew-k">Max HP</span><span class="ew-v"><input id="ewHp" class="ew-hp" type="number" min="1" value="${evoWiz.hpMax}">`
    + (newDie ? ` <button class="ew-hpbtn" id="ewRoll" title="Leveled up too? Roll 1${t.hitDie}+CON and add it">🎲 Roll</button><button class="ew-hpbtn" id="ewAvg" title="Add the average, ${avgGain}">+avg</button>` : "")
    + `</span></div></div>`
    + (evoHpRoll
      ? `<div class="ew-hp-note${evoHpRoll.err ? " err" : ""}">${esc(evoHpRoll.text)}</div>`
      : `<div class="ew-hp-note">Evolving keeps current HP (${curMaxHp()}). Use Roll / +avg only if this evolution came with a level-up.</div>`);
  if ((t.asi || 0) > 0) {
    h += `<div class="ew-asi"><div class="ew-asi-head"><span>Ability Score Increase <b>+${t.asi}</b></span>${canFeat ? `<label class="ew-feat" title="Researcher — Evolution Expert"><input type="checkbox" id="ewFeat" ${evoWiz.tookFeat ? "checked" : ""}> spend 2 on a feat (Evolution Expert)</label>` : ""}</div>`;
    if (evoWiz.tookFeat) h += `<div class="ew-note">Add the feat on poke5e — Conduit will leave a reminder.</div>`;
    {
      h += `<div class="ew-remaining${remaining < 0 ? " over" : ""}">${remaining} point${remaining === 1 ? "" : "s"} left</div>`;
      h += `<div class="ew-alloc">` + ABILITIES.map((a) => {
        const cur = storedScore(a);
        const d = evoWiz!.deltas[a] || 0;
        return `<div class="ew-row"><span class="ew-ab">${a}</span><button class="ew-step" data-ab="${a}" data-dir="-1" ${d <= 0 ? "disabled" : ""}>−</button><span class="ew-score">${cur + d}</span><button class="ew-step" data-ab="${a}" data-dir="1" ${remaining <= 0 || cur + d >= 22 ? "disabled" : ""}>+</button>${d ? `<span class="ew-delta">+${d}</span>` : ""}</div>`;
      }).join("") + `</div>`;
    }
  }
  const canGo = asi === 0 || remaining === 0;
  h += `<div class="ew-actions"><button class="mini-btn" id="ewCancel">Cancel</button><button class="mini-btn ew-go" id="ewGo" ${canGo ? "" : "disabled"}>Evolve into ${esc(t.name)}</button></div>`;
  body.innerHTML = h;
  body.querySelectorAll<HTMLElement>(".ew-tgt").forEach((b) => { b.onclick = () => { const nt = evolveTargets.find((x) => x.id === b.dataset.tid); if (nt) { evoWiz = { targetId: nt.id, deltas: EVO_ZERO(), hpMax: curMaxHp(), tookFeat: false }; evoHpRoll = null; renderEvoWizard(); } }; });
  body.querySelectorAll<HTMLElement>(".ew-step").forEach((b) => { b.onclick = () => stepAsi(b.dataset.ab!, Number(b.dataset.dir), asi); });
  const feat = document.getElementById("ewFeat") as HTMLInputElement | null; if (feat) feat.onchange = () => { evoWiz!.tookFeat = feat.checked; evoWiz!.deltas = EVO_ZERO(); renderEvoWizard(); };
  const hpIn = document.getElementById("ewHp") as HTMLInputElement | null; if (hpIn) hpIn.onchange = () => { evoWiz!.hpMax = Math.max(1, Math.round(Number(hpIn.value) || evoWiz!.hpMax)); };
  const roll = document.getElementById("ewRoll") as HTMLButtonElement | null;
  if (roll) roll.onclick = async () => {
    roll.disabled = true; roll.textContent = "🎲 Rolling…";
    const total = await rollHpOnVtt(newDie, conMod, `${t.name} HP (evolution)`);
    if (total == null) { evoHpRoll = { text: "Couldn't roll on Roll20 — open a game, or use +avg.", err: true }; }
    else { evoWiz!.hpMax = curMaxHp() + total; evoHpRoll = { text: `🎲 ${pokeRollSpeaker() || "Rolled"} rolled ${total} (1d${newDie}${conMod ? ` + ${conMod}` : ""}) on Roll20 → Max HP ${evoWiz!.hpMax}`, err: false }; }
    renderEvoWizard();
  };
  const avg = document.getElementById("ewAvg"); if (avg) avg.onclick = () => { evoWiz!.hpMax = curMaxHp() + avgGain; evoHpRoll = { text: `Average +${avgGain} (⌈½+d${newDie}/2⌉ + CON) → Max HP ${evoWiz!.hpMax}`, err: false }; renderEvoWizard(); };
  (document.getElementById("ewCancel") as HTMLElement).onclick = closeEvoWizard;
  (document.getElementById("ewGo") as HTMLElement).onclick = () => submitEvolve(t);
}

async function submitEvolve(t: EvoTarget) {
  if (!evoWiz) return;
  const pid = pmonId(activeRef); if (!pid) return;
  const abilities: Record<string, number> = {};
  for (const a of ABILITIES) abilities[a] = storedScore(a) + (evoWiz.deltas[a] || 0);
  const r = await window.api.poke5eEvolve(Number(pid), t.id, { abilities, hpMax: evoWiz.hpMax, tookFeat: evoWiz.tookFeat }).catch(() => null);
  if (!r || r.canceled) return;
  if (!r.ok) { setStatus(r.error || "Couldn't evolve", true); return; }
  closeEvoWizard();
  setStatus(`Evolved into ${r.toName} ✓${r.tookFeat ? " — add its feat on poke5e" : r.asi ? ` — +${r.asi} ASI applied` : ""}`);
  await reloadCurrent(); // same roster entry — now the evolved, re-statted form
}

// Permanently delete the loaded poke5e trainer (main shows a confirm dialog first).
async function deleteCurrentTrainer() {
  const r = await window.api.poke5eDeleteTrainer().catch(() => null);
  if (!r || r.canceled) return;
  if (!r.ok) { setStatus(r.error || "Couldn't delete trainer", true); return; }
  setStatus("Trainer deleted from poke5e ✓");
  await afterTrainerGone(r.readKey);
}

// ============================ Pokédex tab ============================
const DEX_TYPES = ["normal","fire","water","grass","electric","ice","fighting","poison","ground","flying","psychic","bug","rock","ghost","dragon","dark","steel","fairy"];
let dex: any[] = [];
let dexSeen = new Set<string>();        // MANUAL "seen" flags, persisted (DM confirms you've seen it)
let dexCaughtManual = new Set<string>(); // MANUAL "caught" flags, persisted (e.g. inventory ball throw)
let dexCaughtTeam = new Set<string>();   // DERIVED from the loaded trainer's team (species they own)
let dexLoaded = false, dexLoading = false;
let dexOfficial = 0; // count of official (non-fakémon) species — the completion denominator
let dexSel: string | null = null;
const dexActiveTypes = new Set<string>();

/** Effective state: caught (team OR manual) outranks a manual seen flag. */
function dexState(id: string): "caught" | "seen" | null {
  if (dexCaughtTeam.has(id) || dexCaughtManual.has(id)) return "caught";
  if (dexSeen.has(id)) return "seen";
  return null;
}
function isTeam(id: string): boolean { return dexCaughtTeam.has(id); }
async function loadCaught() {
  const r = await window.api.pokedexCaught().catch(() => null);
  dexCaughtTeam = new Set((r?.species || []).map((s) => String(s).toLowerCase()));
}

function setView(v: "character" | "pokedex" | "notebook") {
  const isDex = v === "pokedex";
  const isNb = v === "notebook";
  document.body.classList.toggle("dex-open", isDex);
  document.body.classList.toggle("nb-open", isNb);
  $("pokedex").hidden = !isDex;
  $("notebook").hidden = !isNb;
  if (!isNb) nbHideResizer(); // never leave resize handles floating over another view
  window.api.pokedexView(isDex).catch(() => {}); // expand the sheet pane full-width for the dex
  window.api.notebookView(isNb).catch(() => {}); // …and for the notebook
  if (isDex) {
    if (!dexLoaded && !dexLoading) loadDex();
    else loadCaught().then(() => { updateDexProgress(); renderDexList(); renderDexDetail(); }); // trainer may have changed
  }
  if (isNb) openNotebook(); // (re)load notes for whatever campaign is open now
}

// ============================ Notebook tab ============================
// Free-form notes tied to the Roll20 campaign currently open (window.campaign_id). Multiple named
// "pages" per campaign, autosaved to a per-campaign JSON file in main (notebook-load/-save). Page
// bodies are plain contenteditable HTML (execCommand for bold / italic / list / heading).
let nbCampaign = "unknown";
let nbCampaignName: string | null = null;
let nbPages: NotebookPage[] = [];
let nbActiveId: string | null = null;
let nbSaveTimer: ReturnType<typeof setTimeout> | null = null;
let nbLoadedFor: string | null = null; // campaign id the in-memory notes belong to

async function openNotebook() {
  const res = await window.api.notebookLoad().catch(() => null);
  const cid = res?.campaign || "unknown";
  // Re-entering the tab with edits still pending for the same campaign → keep the in-memory copy.
  if (nbLoadedFor === cid && nbSaveTimer) { renderNbHeader(); return; }
  // Switching to a DIFFERENT campaign with an edit still pending → flush it to the old campaign's file
  // now (nbSaveNow reads the still-current nbCampaign/nbPages) before we overwrite the globals below.
  if (nbSaveTimer && nbLoadedFor !== null && nbLoadedFor !== cid) nbSaveNow();
  nbCampaign = cid;
  nbCampaignName = res?.name ?? null;
  nbPages = Array.isArray(res?.data?.pages) ? (res!.data!.pages as NotebookPage[]) : [];
  nbActiveId = res?.data?.activeId ?? (nbPages[0]?.id ?? null);
  if (nbActiveId && !nbPages.some((p) => p.id === nbActiveId)) nbActiveId = nbPages[0]?.id ?? null;
  nbLoadedFor = cid;
  renderNbHeader();
  renderNbPages();
  renderNbEditor();
}

function renderNbHeader() {
  $("nbCampName").textContent = nbCampaignName || (nbCampaign === "unknown" ? "No game open" : `Campaign ${nbCampaign}`);
  $("nbCid").textContent = nbCampaign;
}

function nbActivePage(): NotebookPage | null {
  return nbPages.find((p) => p.id === nbActiveId) || null;
}

function nbRelTime(ts: number): string {
  const s = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60); if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

function renderNbPages() {
  const list = $("nbPages");
  if (!nbPages.length) { list.innerHTML = `<div class="nb-empty-list">No pages yet — hit ＋ New.</div>`; return; }
  list.innerHTML = [...nbPages]
    .sort((a, b) => b.updated - a.updated)
    .map((p) => {
      const on = p.id === nbActiveId ? " on" : "";
      return `<button class="nb-pageitem${on}" data-id="${esc(p.id)}"><span class="nb-emoji">${esc(p.emoji || "📄")}</span><span class="nb-t">${esc(p.title || "Untitled")}</span><span class="nb-when">${esc(nbRelTime(p.updated))}</span></button>`;
    })
    .join("");
  list.querySelectorAll<HTMLElement>(".nb-pageitem").forEach((row) => {
    row.onclick = () => { nbActiveId = row.dataset.id!; renderNbPages(); renderNbEditor(); };
  });
}

// ---- Notebook: images (paste / capture) + markdown shortcuts -------------------------------------

// Downscale a pasted image to a sane width and JPEG-encode it, so the data URI embedded in the note
// stays small (a raw screenshot can be several MB; this yields a few hundred KB). We decode straight
// from the Blob via createImageBitmap — no blob:/object URL, which the note's CSP img-src wouldn't allow.
async function nbScaleImage(blob: Blob, maxW = 1600, quality = 0.85): Promise<string> {
  const bmp = await createImageBitmap(blob);
  const scale = bmp.width > maxW ? maxW / bmp.width : 1;
  const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  const ctx = cv.getContext("2d");
  try {
    if (!ctx) throw new Error("no canvas context");
    ctx.drawImage(bmp, 0, 0, w, h);
    return cv.toDataURL("image/jpeg", quality);
  } finally {
    bmp.close?.();
  }
}

/** Insert a node (or fragment) at the caret in the editor — deterministic (execCommand("insertHTML")
 *  is unreliable in this webview). Falls back to appending when the caret isn't in the editor. */
function nbInsertNodeAtCaret(body: HTMLElement, node: Node) {
  const last = node.nodeType === 11 ? (node as DocumentFragment).lastChild : node; // capture before insert
  const sel = window.getSelection();
  const inEditor = !!(sel && sel.rangeCount && body.contains(sel.getRangeAt(0).commonAncestorContainer));
  if (inEditor) { const r = sel!.getRangeAt(0); r.deleteContents(); r.insertNode(node); }
  else body.appendChild(node);
  if (last) { const rr = document.createRange(); rr.setStartAfter(last); rr.collapse(true); sel?.removeAllRanges(); sel?.addRange(rr); }
}

/** Insert an image (a self-generated data URL) at the caret. */
function nbInsertImage(body: HTMLElement, dataUrl: string) {
  const img = document.createElement("img");
  img.className = "nb-img"; img.src = dataUrl; img.alt = "note image";
  nbInsertNodeAtCaret(body, img);
}

// ---- Notebook: drag-to-resize images -------------------------------------------------------------
// Pasted/captured images are downscaled to keep the note small, which can leave them hard to read.
// Click an image to select it → corner handles appear; drag a corner to change its WIDTH (height stays
// auto, so the aspect ratio is preserved). The size persists as the img's `width` ATTRIBUTE — the note
// sanitizer strips inline styles but keeps a numeric width, so it survives save/reload. The handle
// overlay lives on document.body (outside the editor), so it never becomes part of the saved note.
let nbRz: HTMLDivElement | null = null;      // the handle overlay (singleton)
let nbRzImg: HTMLImageElement | null = null; // the image currently selected for resize
let nbRzBody: HTMLElement | null = null;     // the editor that image lives in (for save-on-resize)

function nbResizerNode(): HTMLDivElement {
  if (nbRz) return nbRz;
  nbRz = document.createElement("div");
  nbRz.className = "nb-rz";
  nbRz.hidden = true;
  // Note images are left-aligned blocks (margin-left:0), so only the RIGHT edge can move — handles live
  // on the right corners and always grow the image rightward. (Left handles would detach from the
  // cursor since the left edge is pinned.)
  for (const pos of ["tr", "br"]) {
    const h = document.createElement("div");
    h.className = `nb-rz-h ${pos}`;
    h.addEventListener("mousedown", (e) => nbRzStart(e));
    nbRz.appendChild(h);
  }
  document.body.appendChild(nbRz);
  window.addEventListener("scroll", nbLayoutResizer, true); // track the image as the note scrolls
  window.addEventListener("resize", nbLayoutResizer);
  return nbRz;
}
/** Re-point the overlay at the selected image's current on-screen box. */
function nbLayoutResizer() {
  if (!nbRz || nbRz.hidden || !nbRzImg) return;
  if (!nbRzImg.isConnected) { nbHideResizer(); return; } // image was deleted / page re-rendered
  const r = nbRzImg.getBoundingClientRect();
  nbRz.style.left = `${Math.round(r.left)}px`;
  nbRz.style.top = `${Math.round(r.top)}px`;
  nbRz.style.width = `${Math.round(r.width)}px`;
  nbRz.style.height = `${Math.round(r.height)}px`;
}
function nbSelectImage(img: HTMLImageElement, body: HTMLElement) {
  nbRzImg = img; nbRzBody = body;
  nbResizerNode().hidden = false;
  nbLayoutResizer();
}
function nbHideResizer() { if (nbRz) nbRz.hidden = true; nbRzImg = null; nbRzBody = null; }

/** Begin a drag on a right-edge handle. The image's left edge is pinned, so dragging right widens it
 *  and dragging left narrows it, with the handle tracking the moving right edge. Width is clamped to
 *  [40px, editor width]; height stays auto so the ratio is kept. */
function nbRzStart(e: MouseEvent) {
  if (!nbRzImg) return;
  e.preventDefault(); e.stopPropagation(); // no caret move / text selection while dragging
  const img = nbRzImg, body = nbRzBody;
  const startX = e.clientX;
  const startW = img.getBoundingClientRect().width;
  const maxW = Math.max(60, body ? body.clientWidth : 800);
  const onMove = (me: MouseEvent) => {
    const dx = me.clientX - startX;
    const w = Math.max(40, Math.min(Math.round(startW + dx), maxW));
    img.setAttribute("width", String(w));
    img.removeAttribute("height"); // defer to CSS height:auto → aspect ratio preserved
    nbLayoutResizer();
  };
  const onUp = () => {
    document.removeEventListener("mousemove", onMove);
    document.removeEventListener("mouseup", onUp);
    const p = nbActivePage();
    if (p && body) { p.html = body.innerHTML; nbQueueSave(); } // persist the new width attribute
  };
  document.addEventListener("mousemove", onMove);
  document.addEventListener("mouseup", onUp);
}

/** Insert ALREADY-SANITIZED HTML at the caret. Caller must pass sanitizeNoteHtml() output. */
function nbInsertHtmlSafe(body: HTMLElement, safeHtml: string) {
  const tmp = document.createElement("div");
  tmp.innerHTML = safeHtml; // sanitized by the caller
  const frag = document.createDocumentFragment();
  while (tmp.firstChild) frag.appendChild(tmp.firstChild);
  nbInsertNodeAtCaret(body, frag);
}

/** Resolve the collapsed caret to a text node + the line text up to it. Robust to the caret sitting
 *  on an element container (common in a fresh contenteditable): descend to the text node before it. */
function nbCaretInfo(): { node: Text; offset: number; prefix: string } | null {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
  const r = sel.getRangeAt(0);
  let node: Node = r.startContainer;
  let offset = r.startOffset;
  if (node.nodeType === Node.ELEMENT_NODE) {
    const prev = node.childNodes[offset - 1]; // the node just before the caret
    if (prev && prev.nodeType === Node.TEXT_NODE) { node = prev; offset = (prev.textContent || "").length; }
    else return null;
  }
  if (node.nodeType !== Node.TEXT_NODE) return null;
  return { node: node as Text, offset, prefix: (node.textContent || "").slice(0, offset) };
}

/** Nearest block-level ancestor of a node within the editor (else null → text is a bare root child). */
function nbBlockOf(node: Node, root: HTMLElement): HTMLElement | null {
  let n: Node | null = node;
  while (n && n !== root) {
    if (n.nodeType === Node.ELEMENT_NODE && /^(DIV|P|H[1-6]|LI|BLOCKQUOTE|PRE)$/.test((n as Element).tagName)) return n as HTMLElement;
    n = n.parentNode;
  }
  return null;
}

/** Markdown shortcuts on Space: block markers (#/-/1./>) via execCommand, inline (**bold**, _italic_,
 *  `code`) via deterministic DOM surgery (execCommand("insertHTML") is unreliable in this webview). */
function nbApplyMdSpace(body: HTMLElement): boolean {
  const c = nbCaretInfo();
  if (!c) return false;
  const blk = matchBlock(c.prefix);
  if (blk) {
    c.node.textContent = (c.node.textContent || "").slice(c.offset); // strip the marker
    const sel = window.getSelection()!; const r = document.createRange();
    r.setStart(c.node, 0); r.collapse(true); sel.removeAllRanges(); sel.addRange(r);
    body.focus();
    if (blk.kind === "ul") document.execCommand("insertUnorderedList", false);
    else if (blk.kind === "ol") document.execCommand("insertOrderedList", false);
    else document.execCommand("formatBlock", false, blockTag(blk)); // heading / blockquote
    return true;
  }
  const inl = matchInline(c.prefix);
  if (inl) {
    const full = c.node.textContent || "";
    const frag = document.createDocumentFragment();
    const before = full.slice(0, c.offset - inl.remove);
    if (before) frag.appendChild(document.createTextNode(before));
    const el = document.createElement(inl.tag); el.textContent = inl.text; frag.appendChild(el);
    const tail = document.createTextNode(" " + full.slice(c.offset)); frag.appendChild(tail); // the typed space
    c.node.parentNode!.replaceChild(frag, c.node);
    const sel = window.getSelection()!; const r = document.createRange();
    r.setStart(tail, 1); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); // caret after the space
    return true;
  }
  return false;
}

/** `---` / `***` / `___` alone on a line, then Enter → a horizontal rule (deterministic DOM). */
function nbApplyMdEnter(body: HTMLElement): boolean {
  const c = nbCaretInfo();
  if (!c) return false;
  const line = (c.node.textContent || "").trim();
  if (!isHrLine(c.prefix.trim()) || c.prefix.trim() !== line) return false;
  const hr = document.createElement("hr");
  const nl = document.createElement("div"); nl.appendChild(document.createElement("br"));
  const block = nbBlockOf(c.node, body);
  if (block && block !== body) { block.replaceWith(hr); hr.after(nl); }
  else { c.node.textContent = ""; c.node.after(hr); hr.after(nl); }
  const sel = window.getSelection()!; const r = document.createRange();
  r.setStart(nl, 0); r.collapse(true); sel.removeAllRanges(); sel.addRange(r);
  return true;
}

function renderNbEditor() {
  const host = $("nbEditor");
  nbHideResizer(); // drop any resize selection from the page we're leaving
  const p = nbActivePage();
  if (!p) {
    host.innerHTML = `<div class="nb-empty"><div class="nb-empty-ico">📓</div><div>No page yet for this campaign.</div><button id="nbEmptyNew" class="mini-btn">＋ New page</button></div>`;
    ($("nbEmptyNew") as HTMLElement).onclick = nbNewPage;
    return;
  }
  host.innerHTML =
    `<div class="nb-toolbar">` +
      `<input id="nbTitle" class="nb-title" placeholder="Untitled page" />` +
      `<button class="nb-fmt" data-cmd="bold" title="Bold"><b>B</b></button>` +
      `<button class="nb-fmt" data-cmd="italic" title="Italic"><i>I</i></button>` +
      `<button class="nb-fmt" data-cmd="insertUnorderedList" title="Bullet list">•</button>` +
      `<button class="nb-fmt" data-cmd="formatBlock:H2" title="Heading">H</button>` +
      `<button id="nbCapture" class="nb-fmt" title="Capture the Roll20 view into this note (you can also paste any image, e.g. a screenshot)">📷</button>` +
      `<span id="nbSaveState" class="nb-save">Saved ✓</span>` +
      `<button id="nbDel" class="nb-del" title="Delete this page">🗑</button>` +
    `</div>` +
    `<div class="nb-body-wrap"><div class="nb-body">` +
      `<div id="nbContent" class="nb-content" contenteditable="true" data-ph="Start writing — session recaps, NPCs, clues, loot…"></div>` +
    `</div></div>`;
  const title = $("nbTitle") as HTMLInputElement;
  const body = $("nbContent");
  title.value = p.title || "";
  body.innerHTML = sanitizeNoteHtml(p.html || ""); // never render unsanitized stored HTML
  nbSetSaved(true);
  title.addEventListener("input", () => { p.title = title.value; nbQueueSave(); });
  body.addEventListener("input", () => { nbHideResizer(); p.html = body.innerHTML; nbQueueSave(); });
  // Click an image to show resize handles; click anything else (or type) to dismiss them.
  body.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (t && t.tagName === "IMG") nbSelectImage(t as HTMLImageElement, body);
    else nbHideResizer();
  });
  // Paste handling. Images (OS screenshot / Roll20 "Copy Image") → downscale + embed as a data URI
  // (the canvas re-encode also discards any embedded payload). Rich text/HTML → sanitize before
  // inserting (strip scripts, handlers, remote resources). Plain text → let the browser insert it.
  body.addEventListener("paste", async (e) => {
    const cd = (e as ClipboardEvent).clipboardData;
    if (!cd) return;
    const imgItem = [...cd.items].find((i) => i.kind === "file" && i.type.startsWith("image/"));
    if (imgItem) {
      e.preventDefault();
      const blob = imgItem.getAsFile();
      if (!blob) return;
      try { const url = await nbScaleImage(blob); body.focus(); nbInsertImage(body, url); p.html = body.innerHTML; nbQueueSave(); }
      catch { setStatus("Couldn't paste that image", true); }
      return;
    }
    const html = cd.getData("text/html");
    if (html && html.trim()) {
      e.preventDefault();
      body.focus();
      nbInsertHtmlSafe(body, sanitizeNoteHtml(html));
      p.html = body.innerHTML; nbQueueSave();
    }
    // else: plain text — inert, let the default paste insert it verbatim
  });
  // Markdown shortcuts: block rules (#/-/1./>) + inline (**bold**, _italic_, `code`) on Space; --- → hr on Enter.
  body.addEventListener("keydown", (e) => {
    const ev = e as KeyboardEvent;
    if (ev.key === " " && nbApplyMdSpace(body)) { ev.preventDefault(); p.html = body.innerHTML; nbQueueSave(); }
    else if (ev.key === "Enter" && !ev.shiftKey && nbApplyMdEnter(body)) { ev.preventDefault(); p.html = body.innerHTML; nbQueueSave(); }
  });
  host.querySelectorAll<HTMLElement>(".nb-fmt[data-cmd]").forEach((btn) => {
    btn.addEventListener("mousedown", (e) => e.preventDefault()); // don't steal the editor selection
    btn.onclick = () => {
      const cmd = btn.getAttribute("data-cmd")!;
      body.focus();
      if (cmd.startsWith("formatBlock:")) document.execCommand("formatBlock", false, cmd.split(":")[1]);
      else document.execCommand(cmd, false);
      p.html = body.innerHTML; nbQueueSave();
    };
  });
  // 📷 Capture the live Roll20 view into the note.
  const cap = $("nbCapture");
  cap.addEventListener("mousedown", (e) => e.preventDefault()); // keep the editor caret where it is
  cap.onclick = async () => {
    setStatus("Capturing Roll20…");
    const r = await window.api.captureRoll20().catch(() => ({ ok: false } as any));
    if (!r?.ok || !r.dataUrl) { setStatus(r?.error || "Couldn't capture Roll20", true); return; }
    body.focus();
    // If the caret isn't inside the editor yet, drop the image at the end.
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !body.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      const rg = document.createRange(); rg.selectNodeContents(body); rg.collapse(false); sel?.removeAllRanges(); sel?.addRange(rg);
    }
    nbInsertImage(body, r.dataUrl); p.html = body.innerHTML; nbQueueSave();
    setStatus("Captured Roll20 into the note ✓");
  };
  // Delete needs two clicks: the first arms (3s window), the second deletes — so one misclick can't
  // wipe a campaign page. (A fresh closure per editor render, so the armed state can't leak.)
  const delBtn = $("nbDel") as HTMLButtonElement;
  let delArmed = false; let delTimer: ReturnType<typeof setTimeout> | null = null;
  const disarmDel = () => { delArmed = false; delBtn.classList.remove("arm"); delBtn.title = "Delete this page"; if (delTimer) clearTimeout(delTimer); };
  delBtn.onclick = () => {
    if (!delArmed) {
      delArmed = true; delBtn.classList.add("arm"); delBtn.title = "Click again to delete this page";
      setStatus("Click 🗑 again to delete this page");
      delTimer = setTimeout(disarmDel, 3000);
      return;
    }
    disarmDel();
    nbPages = nbPages.filter((x) => x.id !== p.id);
    nbActiveId = nbPages[0]?.id ?? null;
    nbSaveNow();
    renderNbPages(); renderNbEditor();
    setStatus("Page deleted");
  };
}

function nbSetSaved(saved: boolean) {
  const s = document.getElementById("nbSaveState");
  if (!s) return;
  s.textContent = saved ? "Saved ✓" : "Saving…";
  s.classList.toggle("saving", !saved);
}

function nbDoc(): NotebookDoc { return { pages: nbPages, activeId: nbActiveId }; }

function nbSaveNow() {
  if (nbSaveTimer) { clearTimeout(nbSaveTimer); nbSaveTimer = null; }
  window.api.notebookSave(nbCampaign, nbDoc()).then(() => nbSetSaved(true)).catch(() => {});
}

function nbQueueSave() {
  nbSetSaved(false);
  const p = nbActivePage();
  if (p) p.updated = Date.now();
  if (nbSaveTimer) clearTimeout(nbSaveTimer);
  // Snapshot the campaign id AND its page array now. If the user switches the Roll20 game before the
  // timer fires, openNotebook() reassigns the nbPages global — but this captured reference still points
  // at the campaign being saved, so one campaign's notes can never be written into another's file.
  const campaign = nbCampaign, doc = nbDoc();
  nbSaveTimer = setTimeout(() => {
    nbSaveTimer = null;
    window.api.notebookSave(campaign, doc).then(() => { nbSetSaved(true); renderNbPages(); }).catch(() => {});
  }, 600);
}

function nbNewPage() {
  const id = "p" + Date.now().toString(36);
  nbPages.push({ id, emoji: "📝", title: "", html: "", updated: Date.now() });
  nbActiveId = id;
  nbSaveNow();
  renderNbPages(); renderNbEditor();
  setTimeout(() => { (document.getElementById("nbTitle") as HTMLInputElement | null)?.focus(); }, 0);
}

$("nbNew").onclick = nbNewPage;
$("nbFolder").onclick = () => { window.api.notebookOpen().catch(() => {}); };

async function loadDex() {
  dexLoading = true;
  $("dexList").innerHTML = `<div class="dex-empty">Loading the Pokédex…</div>`;
  const res = await window.api.pokedexLoad().catch(() => null);
  dexLoading = false;
  if (!res?.ok || !res.species?.length) {
    $("dexList").innerHTML = `<div class="dex-empty">Couldn't load the Pokédex.${res?.error ? " " + esc(res.error) : ""}</div>`;
    return;
  }
  dex = res.species; dexLoaded = true;
  // Split the persisted manual flags into seen / caught.
  dexSeen = new Set(); dexCaughtManual = new Set();
  for (const [id, st] of Object.entries(res.collection || {})) {
    if (st === "caught") dexCaughtManual.add(id); else dexSeen.add(id);
  }
  await loadCaught();
  dexOfficial = dex.filter((p) => !p.fakemon).length;
  ($("dexTotal") as HTMLElement).textContent = String(dexOfficial);
  // regions
  const regions = [...new Set(dex.map((p) => p.region).filter(Boolean))].sort();
  const rsel = $("dexRegion") as HTMLSelectElement;
  for (const r of regions) { const o = document.createElement("option"); o.value = r; o.textContent = r; rsel.appendChild(o); }
  // type chips
  const tc = $("dexTypes"); tc.innerHTML = "";
  for (const t of DEX_TYPES) {
    const b = document.createElement("button");
    b.className = "dex-tchip"; b.textContent = t; b.style.background = `var(--t-${t})`; b.style.color = `var(--t-${t})`;
    b.style.setProperty("color", "#12121a");
    b.onclick = () => { b.classList.toggle("on"); dexActiveTypes.has(t) ? dexActiveTypes.delete(t) : dexActiveTypes.add(t); renderDexList(); };
    tc.appendChild(b);
  }
  renderDexList(); updateDexProgress();
  if (dex.length) selectDex(dexSel || dex[0].id);
}

function dexPass(p: any): boolean {
  if (p.fakemon && !($("dexFakemon") as HTMLInputElement).checked) return false; // hidden by default
  const q = ($("dexQ") as HTMLInputElement).value.trim().toLowerCase();
  if (q && !p.name.toLowerCase().includes(q)) return false;
  const region = ($("dexRegion") as HTMLSelectElement).value;
  if (region && p.region !== region) return false;
  const sr = ($("dexSR") as HTMLSelectElement).value;
  if (sr === "lo" && p.sr > 1) return false;
  if (sr === "mid" && (p.sr < 2 || p.sr > 6)) return false;
  if (sr === "hi" && p.sr < 7) return false;
  const st = ($("dexState") as HTMLSelectElement).value;
  const s = dexState(p.id);
  if (st === "caught" && s !== "caught") return false;
  if (st === "seen" && !s) return false; // seen OR caught
  if (st === "unseen" && s) return false;
  if (dexActiveTypes.size && !p.types.some((t: string) => dexActiveTypes.has(t))) return false;
  if (($("dexSleep") as HTMLInputElement | null)?.checked && !p.sleep) return false; // "has a sleep move" lens
  return true;
}

function dexTypeChip(t: string, cls: string): string {
  return `<span class="${cls}" style="background:var(--t-${t})">${esc(t)}</span>`;
}

function renderDexList() {
  const L = $("dexList");
  const rows = dex.filter(dexPass);
  if (!rows.length) { L.innerHTML = `<div class="dex-empty">No species match those filters.</div>`; return; }
  L.innerHTML = "";
  for (const p of rows) {
    const r = document.createElement("div");
    r.className = "dex-row" + (p.id === dexSel ? " sel" : "");
    r.onclick = () => selectDex(p.id);
    const st = dexState(p.id);
    const state = st === "caught" ? '<span class="caught" title="Caught (in your team)">●</span>' : st === "seen" ? '<span class="seen" title="Seen">○</span>' : "";
    // Undiscovered species are masked — name, types and SR are hidden behind "?????????" and a
    // silhouette until the player marks them Seen/Caught (or catches one). The search still matches
    // the real name (see dexPass), so a masked row still surfaces when you type its name.
    const revealed = st !== null;
    const rname = revealed ? esc(p.name) : "?????????";
    const ini = revealed ? esc((p.name || "?").charAt(0)) : "?";
    const spriteImg = p.sprite
      ? `<img loading="lazy" alt="${revealed ? esc(p.name) : "Undiscovered species"}" src="${esc(p.sprite)}"${revealed ? "" : ' class="dex-silhouette"'}>`
      : "";
    const typesHtml = revealed ? p.types.map((t: string) => dexTypeChip(t, "dex-mini")).join("") : "";
    const srHtml = revealed ? `SR ${p.sr}` : "SR ?";
    r.innerHTML =
      `<div class="dex-sprite${p.sprite ? "" : " noimg"}" data-ini="${ini}">${spriteImg}</div>` +
      `<div><div class="dex-rname">${rname}</div>` +
      `<div class="dex-rmeta"><span class="dex-rnum">#${String(p.num).padStart(3, "0")}</span>${typesHtml}</div></div>` +
      `<div class="dex-spacer"></div><span class="dex-sr">${srHtml}</span><div class="dex-state">${state}</div>`;
    L.appendChild(r);
  }
}

function updateDexProgress() {
  let seen = 0, caught = 0; // official only (caught implies seen)
  for (const p of dex) {
    if (p.fakemon) continue;
    const s = dexState(p.id);
    if (s === "caught") { caught++; seen++; }
    else if (s === "seen") seen++;
  }
  ($("dexSeen") as HTMLElement).textContent = String(seen);
  ($("dexCaught") as HTMLElement).textContent = String(caught);
  if (dexOfficial) ($("dexBar") as HTMLElement).style.width = Math.min(100, 100 * caught / dexOfficial).toFixed(1) + "%";
}

// Set the MANUAL dex flag (persisted): "seen", "caught", or null to clear. Team membership is a
// separate, derived caught source and is never changed here.
function markState(id: string, state: "seen" | "caught" | null) {
  dexSeen.delete(id); dexCaughtManual.delete(id);
  if (state === "seen") dexSeen.add(id);
  else if (state === "caught") dexCaughtManual.add(id);
  window.api.pokedexMark(id, state).catch(() => {});
  updateDexProgress(); renderDexList(); renderDexDetail();
}

function selectDex(id: string) {
  // Selecting a species only VIEWS it — "Seen" is an encounter flag the player sets manually when
  // the DM confirms they've come across it in the VTT (via the Seen/Caught toggle in the detail).
  dexSel = id;
  renderDexList();
  renderDexDetail();
}

function renderDexDetail() {
  const p = dex.find((x) => x.id === dexSel);
  const D = $("dexDetail");
  if (!p) { D.innerHTML = `<div class="dex-empty">Select a species.</div>`; return; }
  const onTeam = isTeam(p.id), seen = dexSeen.has(p.id), caughtManual = dexCaughtManual.has(p.id);
  const canWrite = activeSource === "poke5e" && writable; // can we add to the poke5e roster?

  // Undiscovered species: mask everything (silhouette + "?????????"), no stat block / abilities /
  // moves / evolution. Only the Seen/Caught toggle and Catch are offered — using any of them reveals
  // the entry. (Selecting a masked row is fine; the data stays hidden until it's Seen or Caught.)
  if (dexState(p.id) === null) {
    D.innerHTML = `<div class="dd-top">
      <div class="dd-art dex-silhouette${p.art ? "" : " noimg"}" data-ini="?">${p.art ? `<img alt="Undiscovered species" src="${esc(p.art)}">` : ""}</div>
      <div class="dd-title"><span class="num">#${String(p.num).padStart(3, "0")}</span><h2>?????????</h2>
        <div class="dd-types"><span class="dd-type dd-type-unknown">???</span></div></div>
      <div class="dd-actions">
        <div class="dd-sr">Species Rating <b>?</b></div>
        <div class="dd-toggle">
          <button class="seen" id="dexSeenBtn">👁 Seen</button>
          <button class="caught" id="dexCaughtBtn" title="${canWrite ? "Add this Pokémon to your poke5e roster (PC)" : "Flag as caught in your dex"}">● Caught</button>
        </div>
      </div></div>
      <div class="dd-locked">🔒 Undiscovered. Mark this species <b>Seen</b> or <b>Caught</b> — or catch one — to reveal its stat block, abilities, moves and evolution.</div>
      <h3 class="dd-sec">Catch</h3><div class="dd-catch">
        <div class="roll"><button class="dd-btn primary" id="dexCatchOpen">🎯 Catch…</button></div>
        <div class="note">Throw a Poké Ball and roll Animal Handling into Roll20; catching it reveals the entry.</div></div>`;
    const sb = document.getElementById("dexSeenBtn");
    if (sb) sb.onclick = () => { markState(p.id, "seen"); setStatus(`Marked ${p.name} as seen`); };
    const cb = document.getElementById("dexCaughtBtn");
    // Writer → add to the poke5e roster (the PC) via the add flow (to set its level); read-only viewer
    // → flag caught locally. Either way the entry then reveals.
    if (cb) cb.onclick = () => {
      if (canWrite) { openCatch({ species: p }); return; }
      markState(p.id, "caught"); setStatus(`Marked ${p.name} as caught`);
    };
    const co = document.getElementById("dexCatchOpen");
    if (co) co.onclick = () => catchSpeciesRoll(p); // just roll, like the inventory Poké Ball throw
    return;
  }

  const ahMod = model?.skills?.["animal-handling"]?.mod;
  const mod = (s: number) => Math.floor((s - 10) / 2), sg = (n: number) => (n >= 0 ? "+" + n : "" + n);

  let h = `<div class="dd-top">
    <div class="dd-art${p.art ? "" : " noimg"}" data-ini="${esc((p.name || "?").charAt(0))}">${p.art ? `<img alt="${esc(p.name)}" src="${esc(p.art)}">` : ""}</div>
    <div class="dd-title"><span class="num">#${String(p.num).padStart(3, "0")}</span><h2>${esc(p.name)}</h2>
      <div class="dd-types">${p.types.map((t: string) => dexTypeChip(t, "dd-type")).join("")}</div></div>
    <div class="dd-actions">
      <div class="dd-sr">Species Rating <b>${p.sr}</b></div>
      <div class="dd-toggle">
        ${onTeam
          ? `<span class="dd-caught-badge" title="On your poke5e roster">● Caught · on poke5e</span>`
          : `<button class="seen ${seen ? "on" : ""}" id="dexSeenBtn">👁 Seen</button>` +
            `<button class="caught ${caughtManual ? "on" : ""}" id="dexCaughtBtn" title="${canWrite ? "Add this Pokémon to your poke5e roster (PC)" : "Flag as caught in your dex"}">● Caught</button>`}
      </div>
    </div></div>`;

  h += `<h3 class="dd-sec">Stat block</h3><div class="dd-stats">
    <div class="dd-stat"><div class="k">AC</div><div class="v">${p.ac}</div></div>
    <div class="dd-stat"><div class="k">HP</div><div class="v">${p.hp}</div></div>
    <div class="dd-stat"><div class="k">Hit Die</div><div class="v">${esc(p.hitDice)}</div></div>
    <div class="dd-stat"><div class="k">Size</div><div class="v" style="font-size:12px">${esc(p.size)}</div></div></div>
    <div class="dd-abils">${(["STR","DEX","CON","INT","WIS","CHA"] as const).map((k) => `<div class="dd-ab"><div class="k">${k}</div><div class="v">${p.stats[k]}</div><div class="m">${sg(mod(p.stats[k]))}</div></div>`).join("")}</div>
    <div class="dd-kv"><b>Speed:</b> ${esc(p.speed || "—")} &nbsp;·&nbsp; <b>Saves:</b> ${p.saves.join(", ") || "—"} &nbsp;·&nbsp; <b>Skills:</b> ${p.skills.join(", ") || "—"}<br>
    <b>Region:</b> ${esc(p.region || "—")} &nbsp;·&nbsp; <b>Found:</b> ${p.biomes.join(" · ") || "—"}</div>`;

  h += `<h3 class="dd-sec">Abilities</h3><div id="dexAbils"></div>`;

  h += `<h3 class="dd-sec">Moves</h3><div id="dexMoves"></div>`;

  h += `<h3 class="dd-sec">Evolution</h3><div class="dd-evo">` +
    p.evolution.map((s: any) => (s.here ? `<span class="stage here">${esc(s.name)}</span>` : (s.cond ? `<span class="arr">→ ${esc(s.cond)} →</span><span class="stage">${esc(s.name)}</span>` : `<span class="stage">${esc(s.name)}</span>`))).join("") + `</div>`;

  h += `<h3 class="dd-sec">Catch</h3><div class="dd-catch">
    <div class="roll">
      <button class="dd-btn primary" id="dexCatchOpen">🎯 Catch…</button>
      <button class="dd-btn" id="dexDisplaySpecies">📖 Display species</button>
    </div>
    <div class="note">Rolls your Animal Handling to Roll20 (with your first Poké Ball's name; throw a specific ball from the bag's Inventory). The GM adjudicates; then mark it Caught.</div></div>`;

  D.innerHTML = h;

  // wire the manual Seen / Caught toggles (only present when the species isn't on the team)
  const seenBtn = document.getElementById("dexSeenBtn");
  if (seenBtn) seenBtn.onclick = () => {
    const now = !dexSeen.has(p.id);
    markState(p.id, now ? "seen" : null);
    setStatus(now ? `Marked ${p.name} as seen` : `Unmarked ${p.name}`);
  };
  const caughtBtn = document.getElementById("dexCaughtBtn");
  if (caughtBtn) caughtBtn.onclick = () => {
    // Writers record the catch on their poke5e roster (the PC) via the add flow, so it works even when
    // the ball was thrown from the inventory "Use" button outside the dex; read-only viewers toggle a
    // local caught flag in their own dex.
    if (canWrite) { openCatch({ species: p }); return; }
    const now = !dexCaughtManual.has(p.id);
    markState(p.id, now ? "caught" : null);
    setStatus(now ? `Marked ${p.name} as caught` : `Unmarked ${p.name}`);
  };
  // abilities with text + 📖 Display
  const ab = D.querySelector("#dexAbils")!;
  for (const a of p.abilities) {
    const el = document.createElement("div"); el.className = "dd-abil";
    el.innerHTML = `<div class="dd-abil-head"><span class="dd-abil-name">${esc(a.name)}${a.hidden ? '<span class="h">Hidden</span>' : ""}</span>` +
      (a.description ? `<button class="disp" title="Display in VTT">📖</button>` : "") + `</div>` +
      (a.description ? `<div class="dd-abil-desc">${esc(a.description)}</div>` : "");
    const db = el.querySelector<HTMLButtonElement>(".disp");
    if (db) db.onclick = () => doDisplay(a.name, a.description, `${p.name} ability`, "Ability");
    ab.appendChild(el);
  }
  // moves with 📖
  const mv = D.querySelector("#dexMoves")!;
  for (const m of p.moves) {
    const el = document.createElement("div"); el.className = "dd-move";
    // Header line, then the full wording on its own wrapping line (no longer clipped to one line).
    el.innerHTML = `<div class="dd-move-head">` +
      `<span class="mt" style="background:var(--t-${m.type})"></span>` +
      `<span class="mn">${esc(m.name)}</span>` +
      `<span class="mlvl">${esc(m.level)}</span>` +
      `<span class="mrt">${esc(m.type)}</span>` +
      (m.description ? `<button class="disp" title="Display in VTT">📖</button>` : "") +
      `</div>` +
      (m.description ? `<div class="md">${esc(m.description)}</div>` : "");
    const db = el.querySelector<HTMLButtonElement>(".disp");
    if (db) db.onclick = () => doDisplay(m.name, m.description, `${cap(m.type)} · ${m.level}`, "Move");
    // Hover shows the richer meta (action/range/duration/PP) and level-scaling that aren't shown inline.
    const tipMeta = [cap(m.type), m.level, m.time, m.range,
      m.duration && m.duration.toLowerCase() !== "instantaneous" ? m.duration : null,
      m.pp ? `${m.pp} PP` : null].filter(Boolean).join(" · ");
    attachTip(el, detailTipHtml({ name: m.name, meta: tipMeta, description: m.description, higher: m.higherLevels }));
    mv.appendChild(el);
  }
  // catch actions
  const catchOpen = document.getElementById("dexCatchOpen");
  if (catchOpen) catchOpen.onclick = () => catchSpeciesRoll(p); // just roll, like the inventory Poké Ball throw
  const dispSp = document.getElementById("dexDisplaySpecies");
  if (dispSp) dispSp.onclick = () => {
    const body = `${p.types.map(cap).join("/")} · SR ${p.sr} · AC ${p.ac} · HP ${p.hp} (${p.hitDice}). Abilities: ${p.abilities.map((a: any) => a.name).join(", ")}. ${p.region ? "Native to " + p.region + "." : ""}`;
    doDisplay(p.name, body, `#${p.num} · ${p.size}`, "Pokémon");
  };
}

// ---- Ball catalogue: each Poké Ball's effect on the capture DC (from poke5e items.json) ----
const BALL_DC: Record<string, { mod: number | "auto" | string; note?: string }> = {
  "poke-ball": { mod: 0 },
  "great-ball": { mod: -5 },
  "ultra-ball": { mod: -10 },
  "master-ball": { mod: "auto" },
  "safari-ball": { mod: "skill:nature", note: "− your Nature modifier" },
  "friend-ball": { mod: "skill:persuasion", note: "− your Persuasion modifier" },
  "sport-ball": { mod: "skill:athletics", note: "− your Athletics modifier" },
  "net-ball": { mod: "cond", note: "−10 vs Water- or Bug-type Pokémon" },
  "dive-ball": { mod: "cond", note: "−10 while underwater" },
  "heavy-ball": { mod: "cond", note: "−10 vs a Medium or larger Pokémon" },
  "repeat-ball": { mod: "cond", note: "−10 vs a species you've caught before" },
  "moon-ball": { mod: "cond", note: "−10 vs Pokémon that evolve with a Moon Stone" },
  "lure-ball": { mod: "cond", note: "−10 while fishing" },
  "level-ball": { mod: "cond", note: "−5 if your level is higher than the target's" },
  "nest-ball": { mod: "cond", note: "−5 vs a Pokémon of level 5 or lower" },
  "quick-ball": { mod: "cond", note: "−15 on the first round of combat" },
  "dusk-ball": { mod: "cond", note: "−10 at night or in darkness" },
  "love-ball": { mod: "cond", note: "− twice your active Pokémon's CHA modifier" },
  "timer-ball": { mod: "cond", note: "2024 rules: −15 if its timer was activated (Utilize action) on your previous turn · 2018 rules: −1 per turn spent concentrating, max −10" },
  "fast-ball": { mod: 0, note: "throw as a reaction to a fleeing Pokémon" },
  "dream-ball": { mod: "cond", note: "−5 vs a Pokémon that is asleep" },
  "heal-ball": { mod: 0, note: "no catch bonus; held Pokémon rerolls a short-rest hit die, keeping the higher" },
  "luxury-ball": { mod: 0, note: "no catch bonus; held Pokémon gains +1 to max hit dice" },
  "premier-ball": { mod: 0, note: "no catch bonus; a rare collector's ball" },
};
/** Resolve a ball's DC effect for the current trainer (skill balls read the trainer's skill mod).
 *  The GM holds the hidden DC and applies the reduction; ballCardField posts what it is. */
function ballEffect(itemId: string): { flat: number; auto: boolean; skill?: string } {
  const b = BALL_DC[itemId];
  if (!b) return { flat: 0, auto: false };
  if (b.mod === "auto") return { flat: 0, auto: true };
  if (typeof b.mod === "number") return { flat: b.mod, auto: false };
  if (String(b.mod).startsWith("skill:")) {
    // Safari / Friend / Sport: the DC drops by the TRAINER's own Nature / Persuasion / Athletics mod,
    // which we know from the sheet (the GM doesn't) — so `skill` is surfaced and posted with the throw.
    const skill = String(b.mod).slice(6);
    return { flat: -(model?.skills?.[skill]?.mod || 0), auto: false, skill };
  }
  return { flat: 0, auto: false }; // conditional — the GM applies it from the posted ball name
}

/** The ball's effect on the capture DC, as a Roll20 card row for the GM: a flat −5/−10, the trainer's
 *  own skill modifier for Safari/Friend/Sport (which only the sheet knows), or the condition to check. */
function ballCardField(itemId: string): string {
  const b = BALL_DC[itemId];
  if (!b || b.mod === "auto") return "";
  const eff = ballEffect(itemId);
  if (eff.skill) {
    const skMod = -eff.flat;
    return skMod !== 0 ? ` {{Ball effect=${sgn(-skMod).replace("-", "−")} to DC (your ${tclean(SKILL_NAMES[eff.skill] || cap(eff.skill))} ${sgn(skMod)})}}` : "";
  }
  if (typeof b.mod === "number" && b.mod !== 0) return ` {{Ball effect=${sgn(b.mod).replace("-", "−")} to DC}}`;
  return b.note ? ` {{Ball effect=${tclean(b.note)}}}` : "";
}

// ---- Catch modal (shared by the Pokédex "Catch…" button and inventory Poké Ball throws) ----
let catchCtx: { species: any | null; ballItemId: string | null; level: number; adv: boolean; other: number } = { species: null, ballItemId: null, level: 5, adv: false, other: 0 };
// Trainer-path catch options the player ticks in the catch dialog (Ranger's Capture Styler, Collector's
// once-per-rest advantage); cleared after each throw.
let catchStyler = false, catchGotta = false;

/** What the trainer's path adds to a catch roll at this species: Catching Expert's CHA, a ticked Capture
 *  Styler (+10), and advantage from Gotta Catch 'Em All (ticked) or Poké Assist (shares a type with the
 *  Ranger's partner). */
function catchPath(species: any | null): { bonus: number; adv: boolean; notes: string[] } {
  const out = { bonus: 0, adv: false, notes: [] as string[] };
  if (!pathInfo || activeSource !== "poke5e") return out;
  for (const b of pathInfo.catchBonus || []) { out.bonus += b.value; out.notes.push(`${b.value >= 0 ? "+" : ""}${b.value} ${b.label}`); }
  if (pathInfo.captureStyler && catchStyler) { out.bonus += 10; out.notes.push("+10 Capture Styler"); }
  if (catchGotta) { out.adv = true; out.notes.push("advantage (Gotta Catch 'Em All)"); }
  const shared = (species?.types || []).map((t: string) => t.toLowerCase()).filter((t: string) => (pathInfo.assistTypes || []).map((x: string) => x.toLowerCase()).includes(t));
  if (shared.length) { out.adv = true; out.notes.push(`advantage (Poké Assist — ${shared.join("/")})`); }
  return out;
}
const tclean = (s: any) => String(s ?? "").replace(/[{}]/g, "");
function bagBalls(): any[] { return (inventory || []).filter((it) => String(it.itemType || "").toLowerCase() === "pokeball"); }
function ballName(id: string | null): string { return bagBalls().find((b) => b.itemId === id)?.name || "ball"; }

// ── Add-item picker (poke5e) ──────────────────────────────────────────────
// Lets an owner add a standard item to the bag via add_inventory_item — the only way back once an
// item has been fully removed (the ± controls can only touch rows that still exist).
let itemCatalog: { id: string; name: string; type: string }[] | null = null;
let itemPickerBusy = false;
let itemPickerMode: "bag" | "held" = "bag"; // "bag" → trainer inventory; "held" → a Pokémon's held items
// Bag mode is multi-select: tick items, set each one's quantity, add them all in one pass. Held items
// stay one click = one item (a Pokémon holds a handful, one at a time).
const ipSel = new Map<string, number>(); // catalogue item id → quantity to add
let ipType = "all"; // type filter chip
let ipView: { id: string; name: string; type: string }[] = []; // the rows currently listed
let ipNote = ""; // a failed add, shown in the picker's footer (the status line sits behind the overlay)
const IP_MAX_ROWS = 300; // a type chip (TMs: 256) fits whole; "All" shows a narrowing note past this

function ensureItemPicker(): HTMLElement {
  let ov = document.getElementById("itemPicker");
  if (!ov) {
    ov = document.createElement("div");
    ov.id = "itemPicker"; ov.className = "catch-overlay";
    ov.innerHTML = `<div class="catch-modal ip-modal" role="dialog" aria-modal="true" aria-label="Add items">` +
      `<button class="cm-x" id="ipX" title="Close" aria-label="Close">✕</button>` +
      `<div class="cm-head"><div class="cm-name">Add an item</div></div>` +
      `<input id="ipQ" class="cm-target" type="text" placeholder="Search items — e.g. Poké Ball…" autocomplete="off" aria-label="Search items">` +
      `<div class="ip-chips" id="ipChips"></div>` +
      `<div class="ip-bulk" id="ipBulk"><button id="ipAll" class="ip-link">Select all in view</button><button id="ipClear" class="ip-link muted">Clear</button></div>` +
      `<div class="cm-hits ip-list" id="ipList"></div>` +
      `<div class="ip-foot" id="ipFoot"><div class="ip-sum"><b id="ipSum"></b><span id="ipDet"></span></div><button id="ipAdd" class="ip-add">Add to bag</button></div></div>`;
    document.body.appendChild(ov);
    ov.addEventListener("click", (e) => { if (e.target === ov) closeItemPicker(); });
    (ov.querySelector("#ipX") as HTMLElement).onclick = closeItemPicker;
    (ov.querySelector("#ipQ") as HTMLInputElement).addEventListener("input", () => renderItemHits());
    (ov.querySelector("#ipAll") as HTMLElement).onclick = () => { for (const it of ipView) if (!ipSel.has(it.id)) ipSel.set(it.id, 1); renderItemHits(); };
    (ov.querySelector("#ipClear") as HTMLElement).onclick = () => { ipSel.clear(); renderItemHits(); };
    (ov.querySelector("#ipAdd") as HTMLElement).onclick = () => addPokeItems();
    document.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Escape" && ov!.classList.contains("open")) closeItemPicker(); });
  }
  return ov;
}
function closeItemPicker() { document.getElementById("itemPicker")?.classList.remove("open"); }

async function openItemPicker(mode: "bag" | "held" = "bag") {
  itemPickerMode = mode;
  const ov = ensureItemPicker();
  const bag = mode === "bag";
  const nameEl = ov.querySelector(".cm-name"); if (nameEl) nameEl.textContent = bag ? "Add items to the bag" : "Add a held item";
  const q0 = ov.querySelector("#ipQ") as HTMLInputElement; q0.placeholder = bag ? "Search items — e.g. berry…" : "Search held items — e.g. Leftovers…";
  for (const id of ["ipChips", "ipBulk", "ipFoot"]) (ov.querySelector(`#${id}`) as HTMLElement).hidden = !bag;
  ov.querySelector(".ip-modal")?.classList.toggle("multi", bag);
  ipSel.clear(); ipType = "all"; ipNote = "";
  ov.classList.add("open");
  q0.value = ""; q0.focus();
  if (!itemCatalog) {
    renderItemHits(); // shows "Loading…"
    const r = await window.api.poke5eItemsCatalog().catch(() => null);
    itemCatalog = r?.ok ? r.items : [];
  }
  renderItemHits();
}

/** How many of a catalogue item the bag already holds (0 if none). */
function bagHas(itemId: string): number {
  return inventory.filter((it: any) => it.itemId && String(it.itemId) === itemId).reduce((a: number, it: any) => a + (Number(it.quantity) || 0), 0);
}

function renderItemHits() {
  const list = document.getElementById("ipList"); if (!list) return;
  const query = (document.getElementById("ipQ") as HTMLInputElement | null)?.value ?? "";
  if (!itemCatalog) { list.innerHTML = `<div class="cm-note">Loading items…</div>`; return; }
  const q = query.trim().toLowerCase();
  const bag = itemPickerMode === "bag";
  // Held-item picker only offers catalogue items of type "held item"; the bag picker offers everything.
  const pool = bag ? itemCatalog : itemCatalog.filter((it) => (it.type || "").toLowerCase() === "held item");
  if (bag) renderItemChips(pool);
  const typed = bag && ipType !== "all" ? pool.filter((it) => (it.type || "").toLowerCase() === ipType) : pool;
  const hits = (q ? typed.filter((it) => it.name.toLowerCase().includes(q) || (it.type || "").toLowerCase().includes(q)) : typed).slice(0, bag ? IP_MAX_ROWS : 60);
  ipView = hits;
  const scroll = list.scrollTop;
  list.innerHTML = "";
  if (!hits.length) list.innerHTML = `<div class="cm-note">No matching items.</div>`;
  const total = q ? typed.filter((it) => it.name.toLowerCase().includes(q) || (it.type || "").toLowerCase().includes(q)).length : typed.length;
  for (const it of hits) {
    if (!bag) {
      const b = document.createElement("button");
      b.className = "ip-hit";
      b.innerHTML = `<span class="label">${esc(it.name)}</span>${it.type ? `<span class="item-note">${esc(cap(it.type))}</span>` : ""}`;
      b.onclick = () => addHeldItemUi(it);
      list.appendChild(b);
      continue;
    }
    const qty = ipSel.get(it.id) ?? 0;
    const have = bagHas(it.id);
    const row = document.createElement("div");
    row.className = "ip-row" + (qty ? " on" : "");
    const b = document.createElement("button");
    b.className = "ip-hit";
    b.setAttribute("aria-pressed", String(qty > 0));
    b.innerHTML = `<span class="ip-box" aria-hidden="true">${qty ? "✓" : ""}</span><span class="label">${esc(it.name)}</span>` +
      (have && !qty ? `<span class="ip-have">in bag ×${have}</span>` : "") +
      (it.type ? `<span class="item-note">${esc(cap(it.type))}</span>` : "");
    b.onclick = () => { if (qty) ipSel.delete(it.id); else ipSel.set(it.id, 1); renderItemHits(); };
    row.appendChild(b);
    if (qty) {
      const step = document.createElement("div");
      step.className = "ip-step";
      const dec = document.createElement("button");
      dec.textContent = "−"; dec.setAttribute("aria-label", `One fewer ${it.name}`);
      dec.onclick = () => { if (qty <= 1) ipSel.delete(it.id); else ipSel.set(it.id, qty - 1); renderItemHits(); };
      const n = document.createElement("span");
      n.textContent = String(qty);
      const inc = document.createElement("button");
      inc.textContent = "+"; inc.setAttribute("aria-label", `One more ${it.name}`);
      inc.onclick = () => { ipSel.set(it.id, Math.min(99, qty + 1)); renderItemHits(); };
      step.append(dec, n, inc);
      row.appendChild(step);
    }
    list.appendChild(row);
  }
  if (total > hits.length) list.insertAdjacentHTML("beforeend", `<div class="cm-note">Showing ${hits.length} of ${total} — search or pick a type to see the rest.</div>`);
  list.scrollTop = scroll;
  if (bag) renderItemFooter();
}

// Type filter chips: All + the catalogue's types, most common first.
function renderItemChips(pool: { type: string }[]) {
  const box = document.getElementById("ipChips"); if (!box) return;
  const counts = new Map<string, number>();
  for (const it of pool) { const t = (it.type || "").toLowerCase(); if (t) counts.set(t, (counts.get(t) ?? 0) + 1); }
  // Biggest groups first, except TMs (256 of them, rarely what you're after) go last.
  const types = [...counts.entries()].sort((a, b) => Number(a[0] === "tm") - Number(b[0] === "tm") || b[1] - a[1]).map(([t]) => t);
  box.innerHTML = "";
  for (const t of ["all", ...types]) {
    const c = document.createElement("button");
    c.className = "ip-chip" + (ipType === t ? " on" : "");
    c.setAttribute("aria-pressed", String(ipType === t));
    c.textContent = t === "all" ? "All" : t === "tm" ? "TMs" : cap(t);
    c.onclick = () => { ipType = t; renderItemHits(); };
    box.appendChild(c);
  }
}

function renderItemFooter() {
  const all = document.getElementById("ipAll"); if (all) all.textContent = `Select all in view (${ipView.length})`;
  const names = itemCatalog?.filter((it) => ipSel.has(it.id)).map((it) => `${it.name} ×${ipSel.get(it.id)}`) ?? [];
  const total = [...ipSel.values()].reduce((a, b) => a + b, 0);
  const n = ipSel.size;
  $("ipSum").textContent = n ? `${n} item${n === 1 ? "" : "s"} selected · ${total} total` : "Nothing selected";
  const det = $("ipDet");
  det.textContent = ipNote || (n ? names.join(", ") : "Tick items to add several at once");
  det.classList.toggle("err", !!ipNote);
  const add = $("ipAdd") as HTMLButtonElement;
  add.disabled = !n || itemPickerBusy;
  add.textContent = itemPickerBusy ? "Adding…" : n ? `Add ${n} item${n === 1 ? "" : "s"}` : "Add to bag";
}

// Items just added get a "new" / "+N" badge in the bag for a minute, so the change is easy to spot.
const recentAdds = new Map<string, { add: number; isNew: boolean; until: number }>();

async function addPokeItems() {
  if (itemPickerBusy || !ipSel.size || !itemCatalog) return;
  const picks = [...ipSel.entries()].map(([itemId, quantity]) => ({ itemId, quantity }));
  const byId = new Map(itemCatalog.map((it) => [it.id, it]));
  const hadBefore = new Map(picks.map((p) => [p.itemId, bagHas(p.itemId)]));
  itemPickerBusy = true;
  ipNote = "";
  renderItemFooter();
  setStatus(`Adding ${picks.length} item${picks.length === 1 ? "" : "s"}…`);
  const r = await window.api.poke5eAddItems(picks).catch((e) => ({ ok: false, error: String(e) } as any));
  itemPickerBusy = false;
  if (Array.isArray(r?.inventory)) { inventory = r.inventory; renderInventory(); applyFilter(); }
  const addedIds: string[] = r?.added ?? [];
  const failedIds: string[] = r?.failed ?? [];
  const until = Date.now() + 60_000;
  for (const id of addedIds) recentAdds.set(id, { add: ipSel.get(id) ?? 1, isNew: !hadBefore.get(id), until });
  if (addedIds.length) { renderInventory(); applyFilter(); setTimeout(() => { renderInventory(); applyFilter(); }, 61_000); }
  // One table card for the batch, grouped by item type.
  const groups = new Map<string, string[]>();
  for (const id of addedIds) {
    const it = byId.get(id); if (!it) continue;
    const t = cap(it.type || "Item");
    groups.set(t, [...(groups.get(t) ?? []), `${it.name} ×${ipSel.get(id) ?? 1}`]);
  }
  if (groups.size) say(`&{template:default} {{name=Added to bag}} ${[...groups].map(([t, xs]) => `{{${tclean(t)}=${tclean(xs.join(", "))}}}`).join(" ")}`, model?.name);
  const total = addedIds.reduce((a, id) => a + (ipSel.get(id) ?? 1), 0);
  for (const id of addedIds) ipSel.delete(id); // leave only the failures ticked, ready to retry
  if (!r?.ok && !addedIds.length) { ipNote = r?.error || "Couldn't add those items — try again"; setStatus(ipNote, true); renderItemHits(); return; }
  if (failedIds.length) {
    const names = failedIds.map((id) => byId.get(id)?.name ?? id).join(", ");
    ipNote = `${addedIds.length} of ${addedIds.length + failedIds.length} added — ${names} failed, still ticked: try again`;
    setStatus(ipNote, true);
    renderItemHits();
    return;
  }
  setStatus(`Added ${addedIds.length} item${addedIds.length === 1 ? "" : "s"} (${total} total) to the bag ✓ (saved to poke5e)`);
  closeItemPicker();
}

function ensureCatchOverlay(): HTMLElement {
  let ov = document.getElementById("catchOverlay");
  if (!ov) {
    ov = document.createElement("div");
    ov.id = "catchOverlay"; ov.className = "catch-overlay";
    ov.innerHTML = `<div class="catch-modal" role="dialog" aria-modal="true" aria-label="Catch"><button class="cm-x" id="cmX" title="Close">✕</button><div id="cmBody"></div></div>`;
    document.body.appendChild(ov);
    ov.addEventListener("click", (e) => { if (e.target === ov) closeCatch(); });
    (ov.querySelector("#cmX") as HTMLElement).onclick = closeCatch;
    document.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Escape" && ov!.classList.contains("open")) closeCatch(); });
  }
  return ov;
}
function closeCatch() {
  document.getElementById("catchOverlay")?.classList.remove("open");
}
async function openCatch(opts: { species?: any; ballItemId?: string }) {
  const sp = opts.species || null;
  catchCtx = { species: sp, ballItemId: opts.ballItemId || bagBalls()[0]?.itemId || null, level: catchCtx.level || 5, adv: false, other: 0 };
  ensureCatchOverlay().classList.add("open");
  renderCatch();
  // The target-species search needs the dex dataset — load it on demand if the Pokédex tab hasn't
  // been opened yet (e.g. when launched from an inventory Poké Ball throw).
  if (!sp && !dexLoaded && !dexLoading) {
    await loadDex();
    if (document.getElementById("catchOverlay")?.classList.contains("open")) renderCatch();
  }
}

function renderCatch() {
  const body = document.getElementById("cmBody"); if (!body) return;
  const balls = bagBalls(), sp = catchCtx.species, ahMod = model?.skills?.["animal-handling"]?.mod;
  let h = "";
  if (sp) {
    h += `<div class="cm-head"><div class="cm-art${sp.art ? "" : " noimg"}" data-ini="${esc((sp.name || "?").charAt(0))}">${sp.art ? `<img alt="${esc(sp.name)}" src="${esc(sp.art)}">` : ""}</div>` +
      `<div><div class="cm-name">${esc(sp.name)}</div><div class="cm-sub">#${String(sp.num).padStart(3, "0")} · ${sp.types.map((t: string) => cap(t)).join("/")} · SR ${sp.sr}</div></div></div>`;
  } else {
    h += `<div class="cm-head"><div class="cm-name">Throw a Poké Ball</div></div>` +
      `<input id="cmTarget" class="cm-target" type="text" placeholder="Target species — search…" autocomplete="off" ${dexLoaded ? "" : "disabled"}><div class="cm-hits" id="cmHits"></div>` +
      (dexLoaded ? "" : `<div class="cm-note">Loading species…</div>`);
  }
  if (!balls.length) { body.innerHTML = h + `<div class="cm-note">No Poké Balls in your bag.</div>`; wireTarget(); return; }
  if (!catchCtx.ballItemId || !balls.some((b) => b.itemId === catchCtx.ballItemId)) catchCtx.ballItemId = balls[0].itemId;

  // Ball / advantage / level pickers removed for now — Throw uses your first Poké Ball and a straight
  // Animal Handling check; the GM applies the ball / SR / level DC reduction from the posted ball name.
  if (sp) {
    const eff = ballEffect(catchCtx.ballItemId || "");
    catchCtx.adv = false; catchCtx.other = 0;
    // Record the catch at the species' minimum level (no level picker now).
    catchCtx.level = Math.max(1, sp.minLevel ?? catchCtx.level ?? 1);
    // A species whose minimum level is above your trainer level can't be caught yet — keep that guard
    // even though the level picker is gone, so we never record an under-min-level roster entry.
    const tooHigh = model?.level != null && catchCtx.level > model.level;
    const canWrite = activeSource === "poke5e" && writable;
    const ballLabel = ballName(catchCtx.ballItemId);

    h += `<div class="cm-mods">${eff.auto
      ? `<b>${esc(ballLabel)}: automatic catch</b>`
      : (ahMod != null ? `Throwing <b>${esc(ballLabel)}</b> · catch roll <b>d20 ${sgn(ahMod)}</b> (Animal Handling)` : `Load your trainer to roll Animal Handling`)}</div>`;

    // Skill balls (Safari/Friend/Sport) lower the DC by the trainer's own Nature/Persuasion/Athletics
    // modifier — a sheet value the GM can't see — so surface it here and post it with the throw.
    if (!eff.auto && eff.skill) {
      const skMod = -eff.flat, skName = SKILL_NAMES[eff.skill] || cap(eff.skill);
      h += `<div class="cm-note">${esc(ballLabel)}: the GM lowers the catch DC by your <b>${esc(skName)} ${sgn(skMod)}</b> — sent to Roll20 with your throw.</div>`;
    }
    // Trainer-path options for this throw.
    if (!eff.auto && pathInfo && activeSource === "poke5e") {
      const gotta = (pathInfo.actions || []).some((a: any) => a.id === "collector-adv") && (pathInfo.resource?.current ?? 0) > 0;
      if (pathInfo.captureStyler) h += `<label class="cm-note cm-path"><input type="checkbox" id="cmStyler"${catchStyler ? " checked" : ""}> Capture Styler: +10 (you ran all the way around it)</label>`;
      if (gotta) h += `<label class="cm-note cm-path"><input type="checkbox" id="cmGotta"${catchGotta ? " checked" : ""}> Gotta Catch 'Em All: advantage (uses your 1 per long rest)</label>`;
      const cp = catchPath(sp);
      if (cp.notes.length) h += `<div class="cm-note">Path: ${esc(cp.notes.join(", "))}</div>`;
    }
    if (tooHigh) h += `<div class="cm-note" style="color:#ff7a6b">Its minimum level (${catchCtx.level}) is above your trainer level (${model!.level}) — it can't be caught yet.</div>`;

    if (isTeam(sp.id)) {
      h += `<div class="cm-actions"><span class="dd-caught-badge" style="align-self:center">● Caught · on poke5e</span></div>`;
    } else {
      // Throw posts the Animal Handling roll to Roll20 (GM adjudicates vs their DC); recording the
      // catch adds it to your poke5e roster (or a local tick on a read-only trainer).
      h += `<div class="cm-actions"><button class="dd-btn primary" id="cmThrow"${tooHigh ? " disabled" : ""}>${eff.auto ? "🎯 Auto-catch" : "🎲 Throw"}</button>` +
        `<button class="dd-btn good" id="cmAddNoRoll"${tooHigh ? " disabled" : ""}>${canWrite ? "✔ Add to poke5e" : "✔ Mark caught"}</button></div>`;
    }
  }
  h += `<div class="result" id="cmResult"></div>`;
  body.innerHTML = h;
  wireTarget(); wireCatchControls();
}

function wireTarget() {
  const t = document.getElementById("cmTarget") as HTMLInputElement | null; if (!t) return;
  const hits = document.getElementById("cmHits")!;
  const render = (q: string) => {
    const ql = q.trim().toLowerCase(); hits.innerHTML = ""; if (!ql) return;
    dex.filter((p) => !p.fakemon && p.name.toLowerCase().includes(ql)).slice(0, 12).forEach((p) => {
      const r = document.createElement("div"); r.className = "cm-hit";
      r.innerHTML = `<span class="pnum">#${String(p.num).padStart(3, "0")}</span><span>${esc(p.name)}</span><span class="cm-sr">SR ${p.sr}</span>`;
      r.onclick = () => { catchCtx.species = p; renderCatch(); };
      hits.appendChild(r);
    });
  };
  t.oninput = () => render(t.value); t.focus();
}

function wireCatchControls() {
  // Ball / advantage / level pickers removed for now — only Throw + record actions remain.
  const th = document.getElementById("cmThrow"); if (th) th.onclick = doThrow;
  const st = document.getElementById("cmStyler") as HTMLInputElement | null; if (st) st.onchange = () => { catchStyler = st.checked; renderCatch(); };
  const go = document.getElementById("cmGotta") as HTMLInputElement | null; if (go) go.onchange = () => { catchGotta = go.checked; renderCatch(); };
  const noRoll = document.getElementById("cmAddNoRoll"); if (noRoll) noRoll.onclick = () => { const sp = catchCtx.species; if (sp) recordCatch(sp); };
}

function consumeBall(ball: any) {
  const q = Math.max(0, (ball.quantity || 0) - 1); ball.quantity = q;
  if (Array.isArray(ball.entries) && ball.entries[0]) ball.entries[0].quantity = q;
  window.api.poke5eItemQty({ rowId: ball.rowId, itemId: ball.itemId, name: ball.name, customName: ball.customName, note: ball.note }, q).catch(() => {});
  noteEmptied(ball);
  renderInventory();
}

// Inventory Poké Ball "Throw" — the direct path (no target picker): roll the Animal Handling catch
// check straight to Roll20 (honoring the current Roll advantage mode) and decrement THIS specific
// ball. The GM adjudicates against their hidden DC; mark the catch afterwards from the Pokédex.
// The one catch dice mechanic, shared by the inventory Poké Ball "Throw" and the Pokédex "Catch…":
// roll 1d20 + Animal Handling (honoring the Roll adv/dis mode) to Roll20, with the ball's name and —
// for Safari/Friend/Sport — the sheet-derived DC reduction the GM can't compute, and decrement the
// ball. `speciesName` labels the card when catching a specific species from the Pokédex. With no ball
// (empty bag), it still rolls the check so the GM can adjudicate.
function rollCatch(ball: any | null, speciesName?: string) {
  const title = speciesName ? `Catch — ${tclean(speciesName)}` : "Catch";
  // Catching Expert's CHA (the dialog's ticked options aren't part of a bag throw).
  const pathBonus = activeSource === "poke5e" ? (pathInfo?.catchBonus || []).reduce((n: number, b: any) => n + b.value, 0) : 0;
  const ahMod = (model?.skills?.["animal-handling"]?.mod ?? 0) + pathBonus;
  const die = adv === "advantage" ? "2d20kh1" : adv === "disadvantage" ? "2d20kl1" : "1d20";
  const modStr = ahMod ? (ahMod >= 0 ? ` + ${ahMod}` : ` - ${Math.abs(ahMod)}`) : "";
  const advField = adv === "advantage" ? ` {{Advantage=yes}}` : adv === "disadvantage" ? ` {{Disadvantage=yes}}` : ``;
  if (ball) {
    if ((ball.quantity ?? 0) <= 0) { setStatus(`No ${ball.name || "ball"} left`, true); return; }
    window.api.throwBallAnim(ball.itemId).catch(() => {}); // play the throw over the window (cosmetic)
    const eff = ballEffect(ball.itemId);
    consumeBall(ball); // decrement this ball (poke5e write + local), re-render
    if (eff.auto) { // Master Ball
      say(`&{template:default} {{name=${title}}} {{Ball=${tclean(ball.name)}}} {{Result=Automatic catch}}`, model?.name);
      setStatus(`Threw a ${ball.name} — automatic catch`);
      return;
    }
    const ballField = ballCardField(ball.itemId);
    say(`&{template:default} {{name=${title}}} {{Ball=${tclean(ball.name)}}}${ballField} {{Animal Handling=[[${die}${modStr}]]}}${advField}`, model?.name);
    setStatus(`Threw a ${ball.name} — Animal Handling catch roll sent to Roll20`);
  } else {
    say(`&{template:default} {{name=${title}}} {{Animal Handling=[[${die}${modStr}]]}}${advField}`, model?.name);
    setStatus("Animal Handling catch roll sent to Roll20");
  }
}
// Inventory Poké Ball "Throw": roll with THIS specific ball. Pokédex "Catch…": roll at a species,
// using the first ball in the bag (if any) — same dice as the inventory throw, no multi-field card.
function throwBallFromBag(it: any) { rollCatch(it); }
/** Spend Gotta Catch 'Em All's one use (ticked for a throw) on poke5e. */
async function spendCatchGotta() {
  const r = await window.api.poke5ePathSpend(1).catch(() => ({ ok: false } as any));
  if (r?.ok && pathInfo?.resource) { pathInfo.resource.current = r.value; renderPath(); }
  else setStatus(r?.error || "Couldn't spend Gotta Catch 'Em All on poke5e", true);
}
function catchSpeciesRoll(p: any) { rollCatch(bagBalls()[0] ?? null, p?.name); }

function doThrow() {
  const sp = catchCtx.species; if (!sp) return;
  const ball = bagBalls().find((b) => b.itemId === catchCtx.ballItemId);
  if (!ball || ball.quantity <= 0) { setStatus(`No ${ballName(catchCtx.ballItemId)} left`, true); return; }
  window.api.throwBallAnim(ball.itemId).catch(() => {}); // play the throw over the window (cosmetic)
  const eff = ballEffect(ball.itemId);
  consumeBall(ball);
  const res = document.getElementById("cmResult");
  if (eff.auto) {
    say(`&{template:default} {{name=Catch — ${tclean(sp.name)}}} {{Ball=${tclean(ball.name)}}} {{Result=Automatic catch}}`, model?.name);
    if (res) { res.className = "result show hit"; res.innerHTML = `Threw a <b>${esc(ball.name)}</b> — automatic catch. Recording…`; }
    recordCatch(sp); return;
  }
  // Post the raw Animal Handling catch roll (+ advantage + any ad-hoc "other") to Roll20. We DON'T
  // compute a DC or apply the ball — the GM has the hidden DC and lowers it for the ball / SR / level /
  // target HP; they adjudicate the result and you then record the catch. The ball's name is posted so
  // the GM knows which reduction to apply.
  const ahMod = model?.skills?.["animal-handling"]?.mod ?? 0;
  const cp = catchPath(sp);
  if (catchGotta) void spendCatchGotta();
  catchStyler = false; catchGotta = false;
  const total = ahMod + (catchCtx.other || 0) + cp.bonus;
  const useAdv = catchCtx.adv || cp.adv;
  const die = useAdv ? "2d20kh1" : "1d20";
  const modStr = total ? (total >= 0 ? ` + ${total}` : ` - ${Math.abs(total)}`) : "";
  // Skill balls (Safari/Friend/Sport) carry a sheet-derived DC reduction the GM can't compute — post
  // it so they can apply it to their hidden DC. Other balls the GM already knows, so only their name goes.
  const ballField = ballCardField(ball.itemId);
  const card = `&{template:default} {{name=Catch — ${tclean(sp.name)}}} {{Ball=${tclean(ball.name)}}}${ballField} {{Animal Handling=[[${die}${modStr}]]}}` + (useAdv ? ` {{Advantage=yes}}` : "") + (cp.notes.length ? ` {{Path=${tclean(cp.notes.join(", "))}}}` : "");
  say(card, model?.name);
  if (res) {
    const rec = (activeSource === "poke5e" && writable) ? "Add to poke5e" : "Mark caught";
    res.className = "result show"; res.innerHTML = `Threw a <b>${esc(ball.name)}</b> — catch roll sent to Roll20. If the GM confirms the catch, hit <b>${rec}</b>.`;
  }
}

/** Record a confirmed catch: write it to the poke5e roster if we can, else a local caught tick. */
async function recordCatch(sp: any) {
  if (activeSource === "poke5e" && writable) await addTeam();
  else { markState(sp.id, "caught"); setStatus(`Marked ${sp.name} as caught`); renderCatch(); }
}

async function addTeam() {
  const sp = catchCtx.species; if (!sp) return;
  const btn = document.getElementById("cmAddNoRoll") as HTMLButtonElement | null;
  if (btn) { btn.disabled = true; btn.textContent = "Adding…"; }
  const r = await window.api.poke5eAddTeam(sp.id, catchCtx.level || 5).catch(() => ({ ok: false, error: "failed" }));
  if (r?.ok) { await loadCaught(); updateDexProgress(); renderDexList(); setStatus(`Added ${sp.name} to your poke5e roster ✓`); renderCatch(); }
  else { setStatus(`Couldn't add ${sp.name}${r?.error ? ": " + r.error : ""}`, true); if (btn) { btn.disabled = false; btn.textContent = "✔ Add to poke5e"; } }
}

// wiring (the Pokédex tab lives in #paneSeg — handled by that seg's click listener)
["dexQ"].forEach((id) => { const e = document.getElementById(id); if (e) (e as HTMLInputElement).oninput = renderDexList; });
["dexRegion", "dexSR", "dexState"].forEach((id) => { const e = document.getElementById(id); if (e) (e as HTMLSelectElement).onchange = renderDexList; });
["dexFakemon", "dexSleep"].forEach((id) => { const e = document.getElementById(id); if (e) (e as HTMLInputElement).onchange = renderDexList; });

// The Poké Ball button opens the dex popup over whatever you're looking at (it doesn't change tabs).
$("dexBtn").onclick = () => setView("pokedex");
// Close the Pokédex popup → drop back to the character view (main restores the panes + sheet width).
// If a catch modal (which reuses .catch-overlay) is open over the dex, Escape/close should dismiss only
// that modal — its own handler does — so leave the dex standing. The dex's keydown listener is
// registered before any modal's (they wire lazily on first open), so it runs first and sees .open here.
function closeDex() {
  if ($("pokedex").hidden) return;
  if (document.querySelector(".catch-overlay.open")) return;
  setView("character");
}
$("dexClose").onclick = closeDex;
$("pokedex").addEventListener("click", (e) => { if (e.target === $("pokedex")) closeDex(); }); // click the dim scrim, not the device
document.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Escape") closeDex(); });

export {};
