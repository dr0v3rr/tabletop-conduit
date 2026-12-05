// poke5e.app character source. Trainers are stored in the site's public Supabase project and
// read through SECURITY-DEFINER RPCs keyed by a 32-char "read key" — the same call the site
// itself makes. A shared character URL is poke5e.app/trainers?id=<readKey>, so the `id` query
// param IS the read key. No login is required to read.
//
// We normalize a Trainer into the engine's RollModel so the existing sheet/roll pipeline can
// drive it. (Pokémon team members & their moves are a later phase — this covers the trainer.)

import type { Ability, RollModel, SkillKey, SaveValue, SkillValue } from "../engine/types";

// poke5e's API endpoint. The site moved from the raw Supabase host
// (logncbjjfmnvbfrjdxmg.supabase.co) to the custom domain api.poke5e.app — both proxy the same
// project and still speak the Supabase REST API (/rest/v1/rpc/...). We default to the custom
// domain and auto-detect whatever the live site actually uses (see setPoke5eCredentials).
const DEFAULT_SUPABASE_URL = "https://api.poke5e.app";
// Public anon key (shipped in poke5e's own client bundle; safe to embed). This is only a FALLBACK:
// at runtime the app auto-detects the live key from poke5e.app's own API calls (see
// setPoke5eCredentials), so a rotated key — or even a new Supabase project — is picked up without a
// code change. If detection hasn't happened yet (e.g. before the pane loads), we use this default.
const DEFAULT_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxvZ25jYmpqZm1udmJmcmpkeG1nIiwicm9sZSI6ImFub24iLCJpYXQiOjE2Njk1ODY2MzEsImV4cCI6MTk4NTE2MjYzMX0.RXw9pfN-4qOR2AbqPoM6GMzjDGRwYnClF9LEiI2VE5k";

let supabaseUrl = DEFAULT_SUPABASE_URL;
let anonKey = DEFAULT_ANON_KEY;

/** Decode a JWT payload without verifying the signature (we only need the claims). Portable across
 *  the Node main process and any browser-y context — no direct Buffer/atob typing dependency. */
function jwtPayload(token: string): any | null {
  const parts = token.split(".");
  const payload = parts.length === 3 ? parts[1] : "";
  if (!payload) return null;
  try {
    const b64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const g = globalThis as any;
    const json: string =
      typeof g.Buffer !== "undefined" ? g.Buffer.from(b64, "base64").toString("utf8")
      : typeof g.atob === "function" ? decodeURIComponent(escape(g.atob(b64)))
      : "";
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
}

/** A token we'll accept as the poke5e key: a Supabase JWT whose role is exactly `anon`. We refuse
 *  anything elevated (e.g. a leaked `service_role`) so a bad detection can never escalate us. */
function isAcceptableAnonKey(token: string): boolean {
  const p = jwtPayload(token);
  return !!p && p.role === "anon" && p.iss === "supabase";
}

/** A host we're willing to send the read/write keys to: HTTPS on poke5e's own domain or its
 *  Supabase project host. Prevents a stray/hostile request from repointing us at an arbitrary
 *  server (which would leak keys). */
function isTrustedApiOrigin(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return null;
    if (/(^|\.)poke5e\.app$/i.test(u.hostname) || /(^|\.)supabase\.co$/i.test(u.hostname)) return u.origin;
    return null;
  } catch {
    return null;
  }
}

/** Point the RPC layer at credentials detected live from the poke5e site — handles key rotation or
 *  an endpoint move (e.g. supabase.co → api.poke5e.app). Validates before adopting; no-ops on
 *  empty/invalid/unchanged input. Returns true only if something actually changed. */
export function setPoke5eCredentials(creds: { url?: string | null; anonKey?: string | null }): boolean {
  let changed = false;
  const origin = isTrustedApiOrigin((creds.url || "").trim());
  const key = (creds.anonKey || "").trim();
  if (origin && origin !== supabaseUrl) {
    supabaseUrl = origin;
    changed = true;
  }
  if (key && key !== anonKey && isAcceptableAnonKey(key)) {
    anonKey = key;
    changed = true;
  }
  return changed;
}

/** The currently active poke5e endpoint + anon key (detected, or the baked-in default). */
export function getPoke5eCredentials(): { url: string; anonKey: string } {
  return { url: supabaseUrl, anonKey };
}

/** Pull a read key out of whatever the user pastes: a full share URL or the bare key. */
export function extractReadKey(input: string): string | null {
  const s = (input || "").trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    const id = u.searchParams.get("id");
    if (id) return id.trim();
  } catch {
    /* not a URL — fall through */
  }
  // Bare key: alphanumeric, up to 32 chars.
  const m = s.match(/[A-Za-z0-9]{6,32}/);
  return m ? m[0] : null;
}

/** Current poke5e endpoint / anon key. These reflect live-detected credentials (see
 *  setPoke5eCredentials); call them at use-time rather than caching the return value. */
export const POKE5E_URL = () => supabaseUrl;
export const POKE5E_ANON = () => anonKey;

/** Call a poke5e Supabase RPC. Exported so the team/moves module can reuse it. Reads the current
 *  (possibly auto-detected) credentials on every call so a mid-session key rotation is honored. */
export async function poke5eRpc(fn: string, body: unknown): Promise<any> {
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`poke5e ${fn} HTTP ${res.status}`);
  return res.json();
}
const rpc = poke5eRpc;

/** Fetch the raw trainer row for a read key (null if the key is unknown). */
export async function fetchTrainer(readKey: string): Promise<any | null> {
  const rows = await rpc("get_trainer", { _read_key: readKey });
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

// ---- Write-back (needs the trainer's write key) ----------------------------------------------
// poke5e has no targeted HP setter — HP is written by re-upserting the WHOLE row. Every RPC param
// name equals its row column with a leading underscore, so we rebuild the param set from the
// cached row and override the fields we're changing.

const PROF = ["_prof_athletics", "_prof_acrobatics", "_prof_sleight_of_hand", "_prof_stealth", "_prof_arcana", "_prof_history", "_prof_investigation", "_prof_nature", "_prof_religion", "_prof_animal_handling", "_prof_insight", "_prof_medicine", "_prof_perception", "_prof_survival", "_prof_deception", "_prof_intimidation", "_prof_performance", "_prof_persuasion"];
const SAVES = ["_save_str", "_save_dex", "_save_con", "_save_int", "_save_wis", "_save_cha"];
// The 18 skills as update_trainer spells them: `_rank_<skill>` (an int rank), NOT the pokemon RPC's
// `_prof_<skill>`. get_trainer returns the matching `rank_*` columns.
const RANK = ["_rank_athletics", "_rank_acrobatics", "_rank_sleight_of_hand", "_rank_stealth", "_rank_arcana", "_rank_history", "_rank_investigation", "_rank_nature", "_rank_religion", "_rank_animal_handling", "_rank_insight", "_rank_medicine", "_rank_perception", "_rank_survival", "_rank_deception", "_rank_intimidation", "_rank_performance", "_rank_persuasion"];
const SPECIAL = ["_special_normal", "_special_fighting", "_special_flying", "_special_poison", "_special_ground", "_special_rock", "_special_bug", "_special_ghost", "_special_steel", "_special_fire", "_special_water", "_special_grass", "_special_electric", "_special_psychic", "_special_ice", "_special_dragon", "_special_dark", "_special_fairy"];
const PATH_PARAMS = ["_path_name", "_path_resource", "_path_rank_1_name", "_path_rank_1_desc", "_path_rank_2_name", "_path_rank_2_desc", "_path_rank_3_name", "_path_rank_3_desc", "_path_rank_4_name", "_path_rank_4_desc"];
// poke5e's current update_trainer is a FULL-ROW upsert (it mirrors the whole get_trainer row, the same
// call poke5e's own site makes). We echo every column from the cached row and override only what we
// change (HP or money). Omitting a column would 404 — which fails the write safely rather than blanking
// anything. Includes `_money` (the ₽ shown in poke5e's Inventory section) and `_description`.
export const TRAINER_PARAMS = [
  "_name", "_description", "_level",
  "_strength", "_dexterity", "_constitution", "_intelligence", "_wisdom", "_charisma",
  "_ac", "_hp_cur", "_hp_max", "_hit_dice_cur", "_hit_dice_max",
  ...RANK, ...SAVES,
  "_species", "_gender", "_age", "_home_region", "_background", "_money",
  ...SPECIAL, ...PATH_PARAMS,
  "_tags", "_hit_dice_size", "_token_color", "_token_crop_x", "_token_crop_y", "_token_crop_size",
];
export const POKEMON_PARAMS = ["_id", "_species", "_nickname", "_type", "_nature", "_level", "_gender", "_strength", "_dexterity", "_constitution", "_intelligence", "_wisdom", "_charisma", "_ac", "_hp_cur", "_hp_max", "_hit_dice_cur", "_hit_dice_max", ...PROF, ...SAVES, "_ability", "_notes", "_tera_type", "_exp", "_status", "_held_item", "_is_shiny"];

export function buildParams(names: string[], row: any, overrides: Record<string, unknown>): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  for (const n of names) p[n] = n in overrides ? overrides[n] : row[n.slice(1)];
  // poke5e's `_status` column must be a real status id or null — an empty string ("") gets stored
  // verbatim and then CRASHES poke5e's own trainer/party page, which maps the value to a status
  // object and reads `.name` off it (`p("").name` → undefined.name). null and valid ids render
  // fine; "" does not. add_pokemon and some existing rows leave status "", so any full-row Pokémon
  // write (HP, EXP, status, type-repair) would otherwise faithfully re-emit that "". Never send it.
  if ("_status" in p && !p._status) p._status = null;
  return p;
}

// update_trainer may return the updated row (pgrst object) or an affected-count — treat a numeric as a
// count (>0 = success) and any non-null object as success. poke5eRpc already throws on an HTTP error.
const wrote = (r: any): boolean => (typeof r === "number" || typeof r === "bigint" ? Number(r) > 0 : r != null);

/** The trainer's current money (₽) from a get_trainer row. */
export function trainerMoney(row: any): number { return Number(row?.money) || 0; }

/** Re-upsert the whole trainer row with new HP (full-row update, per poke5e's current update_trainer). */
export async function updateTrainerHp(writeKey: string, row: any, curHp: number, maxHp: number): Promise<boolean> {
  const params = { _write_key: writeKey, ...buildParams(TRAINER_PARAMS, row, { _hp_cur: curHp, _hp_max: maxHp }) };
  return wrote(await poke5eRpc("update_trainer", params));
}

/** Set the trainer's money (₽) on poke5e — full-row upsert overriding only `_money`. */
export async function updateTrainerMoney(writeKey: string, row: any, money: number): Promise<boolean> {
  const params = { _write_key: writeKey, ...buildParams(TRAINER_PARAMS, row, { _money: Math.max(0, Math.round(money)) }) };
  return wrote(await poke5eRpc("update_trainer", params));
}

export async function updatePokemonHp(writeKey: string, pk: any, curHp: number, maxHp: number): Promise<boolean> {
  const params = { _write_key: writeKey, ...buildParams(POKEMON_PARAMS, pk, { _hp_cur: curHp, _hp_max: maxHp }) };
  const r = await poke5eRpc("update_pokemon", params);
  return Number(r) > 0;
}

/** Set a Pokémon's status — poke5e's single `_status` column (write-key gated, full-row upsert like
 *  the HP setter). `status` is one of poke5e's status ids (e.g. "Poisoned", "Paralysis") or null to
 *  clear it. Everything else on the row is carried through unchanged. */
export async function updatePokemonStatus(writeKey: string, pk: any, status: string | null): Promise<boolean> {
  const params = { _write_key: writeKey, ...buildParams(POKEMON_PARAMS, pk, { _status: status }) };
  const r = await poke5eRpc("update_pokemon", params);
  return Number(r) > 0;
}

/** Set a Pokémon's experience (poke5e's single `_exp` column; write-key gated, full-row upsert). */
export async function updatePokemonExp(writeKey: string, pk: any, exp: number): Promise<boolean> {
  const params = { _write_key: writeKey, ...buildParams(POKEMON_PARAMS, pk, { _exp: Math.max(0, Math.round(exp)) }) };
  const r = await poke5eRpc("update_pokemon", params);
  return Number(r) > 0;
}

/** Level up a Pokémon: full-row upsert overriding level, HP and hit dice (see level-up.ts). */
export async function levelUpPokemonRow(writeKey: string, pk: any, overrides: Record<string, unknown>): Promise<boolean> {
  const params = { _write_key: writeKey, ...buildParams(POKEMON_PARAMS, pk, overrides) };
  const r = await poke5eRpc("update_pokemon", params);
  return Number(r) > 0;
}

/** Level up the trainer: full-row upsert overriding level, HP, hit dice (and Pokémon Tracker's rank). */
export async function levelUpTrainerRow(writeKey: string, row: any, overrides: Record<string, unknown>): Promise<boolean> {
  const params = { _write_key: writeKey, ...buildParams(TRAINER_PARAMS, row, overrides) };
  return wrote(await poke5eRpc("update_trainer", params));
}

/** Update a learned move's PP (targeted RPC — the one poke5e write that isn't a full-row upsert). */
export async function updateMovePp(writeKey: string, moveRowId: number, moveId: string, ppCur: number, ppMax: number, notes = ""): Promise<boolean> {
  const r = await poke5eRpc("update_move", { _write_key: writeKey, _id: moveRowId, _move_id: moveId, _pp_cur: ppCur, _pp_max: ppMax, _notes: notes });
  return Number(r) > 0;
}

/** Permanently delete a trainer from poke5e (write-key gated). Returns true if a row was removed. */
export async function deleteTrainer(writeKey: string, id: string): Promise<boolean> {
  const r = await poke5eRpc("delete_trainer", { _write_key: writeKey, _id: id });
  return Number(r) > 0;
}

/** Set a bag item's quantity on poke5e (update_inventory_item). Handles standard vs custom items. */
export async function updateInventoryItem(
  writeKey: string,
  item: { rowId: number; itemId?: string | null; name?: string; customName?: string | null; note?: string },
  quantity: number,
): Promise<boolean> {
  const standard = !!item.itemId;
  await poke5eRpc("update_inventory_item", {
    _write_key: writeKey,
    _id: item.rowId,
    _item_id: standard ? item.itemId : null,
    _quantity: quantity,
    _custom_name: standard ? null : (item.customName || item.name || null),
    _description: standard ? null : (item.note || null),
  });
  return true; // poke5eRpc throws on failure; reaching here = written
}

/** Add a NEW standard item to the bag. add_inventory_item creates a fresh row (no _id), so this is
 *  how you re-add an item that was fully removed — the ± controls can only touch rows that exist. */
export async function addInventoryItem(
  writeKey: string,
  itemId: string | null,
  quantity = 1,
  custom?: { name?: string | null; description?: string | null },
): Promise<boolean> {
  await poke5eRpc("add_inventory_item", {
    _write_key: writeKey,
    _item_id: itemId || null,
    _quantity: quantity,
    _custom_name: itemId ? null : (custom?.name || null),
    _description: itemId ? null : (custom?.description || null),
  });
  return true;
}

/** Delete a bag row outright (remove_inventory_item) — what poke5e's own ✕ does. Used when a count
 *  reaches 0, so a used-up item leaves the bag instead of lingering at ×0. */
export async function removeInventoryItem(writeKey: string, rowId: number): Promise<boolean> {
  const r = await poke5eRpc("remove_inventory_item", { _write_key: writeKey, _id: rowId });
  return Number(r) > 0;
}

// ---- Held items: a per-Pokémon item list. Its own table + CRUD RPCs (get_held_items / add_held_item
//      / remove_held_item), the SAME pattern as the trainer bag but keyed by _pokemon_id. A Pokémon
//      can hold several; held items carry no quantity. (The `held_item` column on the pokemon row is
//      vestigial — poke5e always writes it null and stores held items in this table instead.) ----
export interface HeldItemEntry {
  rowId: number;         // held_items row id (used by remove_held_item)
  itemId: string | null; // standard item id, or null for a custom item
  name: string;          // resolved display name
  type: string;          // catalogue type (e.g. "held item") or "custom"
  note: string;          // description / wording
  standard: boolean;     // a catalogue item (vs a custom one)
}

/** Pure: map one get_held_items row to a display entry using the item catalogue. */
export function heldItemFromRow(row: any, items: Record<string, { name: string; type?: string; description?: string }>): HeldItemEntry {
  const standard = !!row?.item_id;
  const it = standard ? items[row.item_id] : null;
  return {
    rowId: Number(row?.id) || 0,
    itemId: standard ? String(row.item_id) : null,
    name: standard ? (it?.name || String(row.item_id)) : (row?.custom_name || "Custom item"),
    type: standard ? (it?.type || "held item") : "custom",
    note: standard ? (it?.description || "") : (row?.description || ""),
    standard,
  };
}

/** A Pokémon's held items (get_held_items by pokémon id), resolved to names. Public read — no key. */
export async function fetchHeldItems(pokemonId: number): Promise<HeldItemEntry[]> {
  const [rows, items] = await Promise.all([
    rpc("get_held_items", { _pokemon_id: pokemonId }).catch(() => []),
    itemsMap(),
  ]);
  return (Array.isArray(rows) ? rows : []).map((r) => heldItemFromRow(r, items)).filter((h) => h.rowId > 0);
}

/** Give a Pokémon a standard held item (add_held_item). `rank` orders the list — append at the end. */
export async function addHeldItem(writeKey: string, pokemonId: number, itemId: string, rank = 0): Promise<boolean> {
  await poke5eRpc("add_held_item", { _write_key: writeKey, _pokemon_id: pokemonId, _item_id: itemId, _custom_name: null, _description: null, _rank: rank });
  return true; // poke5eRpc throws on failure
}

/** Remove a held item from a Pokémon by its held_items row id (remove_held_item). */
export async function removeHeldItem(writeKey: string, rowId: number): Promise<boolean> {
  await poke5eRpc("remove_held_item", { _write_key: writeKey, _id: rowId });
  return true;
}

/** The poke5e standard-item catalogue (id, name, type), name-sorted, for the "add item" picker. */
export async function fetchItemsCatalog(): Promise<{ id: string; name: string; type: string }[]> {
  const map = await itemsMap();
  return Object.entries(map)
    .map(([id, v]) => ({ id, name: v.name, type: v.type || "" }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

// The 18 poke5e skills, in add_pokemon's `_prof_<skill>` param spelling (underscored). poke5e
// renamed these from `_rank_<skill>` (int) to `_prof_<skill>` (bool) — the same `_prof_*` columns
// the update RPCs use — so a stale `_rank_*` param set no longer matches the function (PostgREST 404).
const ADD_SKILLS = ["athletics", "acrobatics", "sleight_of_hand", "stealth", "arcana", "history", "investigation", "nature", "religion", "animal_handling", "insight", "medicine", "perception", "survival", "deception", "intimidation", "performance", "persuasion"];

export interface AddPokemonSpecies {
  id: string; name: string; types: string[]; ac: number; hp: number; hitDice: string; minLevel: number;
  stats: { STR: number; DEX: number; CON: number; INT: number; WIS: number; CHA: number };
  saves: string[]; skillIds: string[]; abilities: { id: string; hidden: boolean }[];
}

/** HP for a species at a given level: base (at min level) + a per-level gain (hit-die average + CON
 *  mod), an estimate the user can adjust on poke5e. */
export function scaledHp(e: AddPokemonSpecies, level: number): number {
  const die = parseInt(String(e.hitDice).replace(/\D/g, ""), 10) || 6;
  const conMod = Math.floor((e.stats.CON - 10) / 2);
  const perLevel = Math.max(1, Math.round(die / 2 + 0.5) + conMod);
  return e.hp + Math.max(0, level - (e.minLevel || 1)) * perLevel;
}

/** Pure builder for the add_pokemon RPC params — kept separate so the mapping is unit-testable
 *  without a live write (which would add a real Pokémon to the trainer). */
export function buildAddPokemonParams(writeKey: string, e: AddPokemonSpecies, level: number): Record<string, unknown> {
  const hp = scaledHp(e, level);
  // Param set MUST match poke5e's live add_pokemon signature exactly (PostgREST resolves the
  // function by argument names). No `_type` (species implies type) and no `_abilities` param — the
  // ability is set on poke5e after the add, like the site's own flow.
  const params: Record<string, unknown> = {
    _write_key: writeKey,
    _nickname: e.name,
    _species: e.id,
    _nature: "Hardy",
    _level: level,
    _gender: "male",
    _strength: e.stats.STR, _dexterity: e.stats.DEX, _constitution: e.stats.CON,
    _intelligence: e.stats.INT, _wisdom: e.stats.WIS, _charisma: e.stats.CHA,
    _ac: e.ac, _hp_cur: hp, _hp_max: hp, _hit_dice_cur: level, _hit_dice_max: level,
    _ability: null,
  };
  const prof = new Set(e.skillIds.map((s) => s.replace(/-/g, "_")));
  for (const s of ADD_SKILLS) params[`_prof_${s}`] = prof.has(s); // boolean `_prof_*` (was int `_rank_*`)
  const saves = new Set(e.saves.map((s) => s.toLowerCase()));
  for (const ab of ["str", "dex", "con", "int", "wis", "cha"]) params[`_save_${ab}`] = saves.has(ab);
  return params;
}

/** Add a caught Pokémon (from its Pokédex entry) to the trainer's team via add_pokemon, then set its
 *  type. add_pokemon does NOT accept a `_type` param — poke5e's own flow sets the type in a follow-up
 *  step — so without this the new Pokémon is left with `type: []`, which poke5e's app can't open. We
 *  find the freshly-created row and set its type via update_pokemon (which does take `_type`). */
export async function addPokemonToTeam(writeKey: string, e: AddPokemonSpecies, level: number, trainerId: string): Promise<boolean> {
  await poke5eRpc("add_pokemon", buildAddPokemonParams(writeKey, e, level));
  if (Array.isArray(e.types) && e.types.length && trainerId) {
    try {
      const rows = await poke5eRpc("get_pokemon", { _trainer_id: trainerId });
      const list: any[] = Array.isArray(rows) ? rows : [];
      // The row we just made: same species, still-empty type, newest id.
      const added = list
        .filter((p) => p.species === e.id && (!Array.isArray(p.type) || p.type.length === 0))
        .sort((a, b) => Number(b.id) - Number(a.id))[0];
      if (added) await poke5eRpc("update_pokemon", { _write_key: writeKey, ...buildParams(POKEMON_PARAMS, added, { _type: e.types }) });
    } catch { /* the Pokémon is added; the type-set is best-effort and can be fixed on poke5e */ }
  }
  return true;
}

/** Evolve a Pokémon IN PLACE: update_pokemon on the same row (same id → the roster keeps one entry,
 *  the creature becomes its evolved form). `overrides` are the changed columns — at minimum the new
 *  `_species`/`_type`, and (matching poke5e's evolve wizard) the re-statted `_ac`/`_hp_*` and the
 *  post-ASI ability scores. Everything not overridden is carried through from the current row. */
export async function evolvePokemon(writeKey: string, pk: any, overrides: Record<string, unknown>): Promise<boolean> {
  const params = { _write_key: writeKey, ...buildParams(POKEMON_PARAMS, pk, overrides) };
  const r = await poke5eRpc("update_pokemon", params);
  return Number(r) > 0;
}

/** Permanently remove one Pokémon from a trainer (poke5e's `remove_pokemon`). Needs the trainer's
 *  write key; `id` is the Pokémon row id. Irreversible on poke5e. */
export async function removePokemon(writeKey: string, id: number): Promise<boolean> {
  await poke5eRpc("remove_pokemon", { _write_key: writeKey, _id: id });
  return true;
}

/** The trainer's feats/abilities (name + description). */
export async function fetchTrainerFeats(readKey: string): Promise<{ name: string; description: string }[]> {
  const rows = await rpc("get_trainer_feats", { _read_key: readKey }).catch(() => []);
  return (Array.isArray(rows) ? rows : []).map((f: any) => ({ name: f.feat_name || "Feat", description: f.description || "" }));
}

// A poke5e specialization is stored on the trainer row as a per-type count (`special_<type>`),
// stackable. This maps the Pokémon type → the specialization's trainer-facing name + its personal
// benefit (the "+1 to that type's Pokémon skill checks" rider is implicit for every one).
const SPECIALIZATIONS: Record<string, { name: string; benefit: string }> = {
  normal: { name: "Poké Fan", benefit: "+1 CHA" },
  fighting: { name: "Black Belt", benefit: "Athletics proficiency (or expertise)" },
  flying: { name: "Bird Keeper", benefit: "Perception proficiency (or expertise)" },
  poison: { name: "Punk", benefit: "Sleight of Hand proficiency (or expertise)" },
  ground: { name: "Camper", benefit: "Survival proficiency (or expertise)" },
  rock: { name: "Hiker", benefit: "+1 CON" },
  bug: { name: "Bug Maniac", benefit: "Nature proficiency (or expertise)" },
  ghost: { name: "Mystic", benefit: "Religion proficiency (or expertise)" },
  steel: { name: "Worker", benefit: "+1 STR" },
  fire: { name: "Kindler", benefit: "Intimidation proficiency (or expertise)" },
  water: { name: "Swimmer", benefit: "+1 DEX" },
  grass: { name: "Gardener", benefit: "Medicine proficiency (or expertise)" },
  electric: { name: "Engineer", benefit: "+1 INT" },
  psychic: { name: "Psychic", benefit: "Arcana proficiency (or expertise)" },
  ice: { name: "Skier", benefit: "Acrobatics proficiency (or expertise)" },
  dragon: { name: "Dragon Tamer", benefit: "+1 WIS" },
  dark: { name: "Delinquent", benefit: "Stealth proficiency (or expertise)" },
  fairy: { name: "Actor", benefit: "Performance proficiency (or expertise)" },
};

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** Read a trainer's PATH and SPECIALIZATION(S) off the raw get_trainer row, as name+description
 *  entries (same shape as feats) so the sheet can list them alongside feats. Path rank features
 *  (Mind/Body/Spirit …) appear only once poke5e fills them in as they unlock. */
export function trainerExtras(row: any): { name: string; description: string }[] {
  const out: { name: string; description: string }[] = [];
  const pathName = (row.path_name || "").trim();
  if (pathName) {
    const ranks: string[] = [];
    for (let i = 1; i <= 4; i++) {
      const rn = (row[`path_rank_${i}_name`] || "").trim();
      const rd = (row[`path_rank_${i}_desc`] || "").trim();
      if (rn || rd) ranks.push(rn && rd ? `${rn}: ${rd}` : rn || rd);
    }
    const resource = Number(row.path_resource) || 0;
    const desc = ranks.length
      ? ranks.join("  •  ")
      : "Rank features (Mind / Body / Spirit …) unlock as you level." + (resource ? ` Path resource: ${resource}.` : "");
    out.push({ name: `Path — ${pathName}`, description: desc });
  }
  for (const [type, spec] of Object.entries(SPECIALIZATIONS)) {
    const count = Number(row[`special_${type}`]) || 0;
    if (count > 0) {
      const stack = count > 1 ? ` ×${count}` : "";
      out.push({
        name: `Specialisation — ${spec.name}${stack}`,
        description: `${spec.benefit}. +${count} to all skill checks made by your ${cap(type)}-type Pokémon.`,
      });
    }
  }
  return out;
}

type ItemRef = { name: string; type?: string; description?: string };

// poke5e items reference (id → name/type), cached — used to name inventory entries and fill the
// "add item" picker. The static /data/items.json holds every regular item; TMs ("tm-1" … "TM 001 -
// Work Up") were added later and only exist in the SRD API, so they're merged in from there.
let itemsCache: Record<string, ItemRef> | null = null;
let tmCache: Record<string, ItemRef> | null = null;
async function itemsMap(): Promise<Record<string, ItemRef>> {
  const [items, tms] = await Promise.all([staticItems(), tmItems()]);
  return Object.keys(tms).length ? { ...tms, ...items } : items;
}

/** TMs from poke5e's SRD items API. Both rules editions list the same TMs; a failure returns {} and
 *  retries next time, so a blip only leaves TMs unnamed until the next load. */
async function tmItems(): Promise<Record<string, ItemRef>> {
  if (tmCache) return tmCache;
  try {
    const r = await fetch("https://poke5e.app/srd/v1/2024/items.json");
    if (!r.ok) return {};
    const j: any = await r.json();
    const arr: any[] = Array.isArray(j.values) ? j.values : Array.isArray(j.items) ? j.items : [];
    const map: Record<string, ItemRef> = {};
    for (const it of arr) {
      if (!it?.id || String(it.type).toUpperCase() !== "TM") continue;
      const description = Array.isArray(it.description) ? it.description.join(" ") : it.description;
      map[it.id] = { name: it.name, type: "TM", description };
    }
    if (!Object.keys(map).length) return {};
    tmCache = map;
  } catch {
    return {};
  }
  return tmCache;
}

/** Test-only: forget the cached catalogue. */
export function resetItemsCacheForTests() { itemsCache = null; tmCache = null; }

async function staticItems(): Promise<Record<string, ItemRef>> {
  if (itemsCache) return itemsCache;
  try {
    // poke5e moved this file under /data/ (the old root /items.json now 404s). Its `data/abilities.json`
    // already lives there; moves.json is still at the root. Structure is unchanged: { items: [...] }.
    const r = await fetch("https://poke5e.app/data/items.json");
    if (!r.ok) return {}; // don't cache a failure — a 404/blip would otherwise turn every item "(unnamed)"
    const j: any = await r.json();
    const arr: any[] = Array.isArray(j.items) ? j.items : Array.isArray(j.values) ? j.values : Array.isArray(j) ? j : [];
    if (!arr.length) return {}; // empty/unexpected payload → let a later call retry rather than caching {}
    const map: Record<string, ItemRef> = {};
    for (const it of arr) {
      if (!it || !it.id) continue;
      const description = Array.isArray(it.description) ? it.description.join(" ") : it.description;
      map[it.id] = { name: it.name, type: it.type, description };
    }
    itemsCache = map;
  } catch {
    return {}; // transient (offline / parse) — don't poison the cache; retry next time
  }
  return itemsCache;
}

const capType = (s?: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "Item");

/** The healing roll in a poke5e item's wording ("…restore 2d4 + 2 HP…" → "2d4+2"), if it has one.
 *  Only "restore(s) <dice> HP" counts, so Big Root's "restore an additional 1d12" stays a note. */
export function itemHealDice(text?: string | null): string | undefined {
  const m = /\brestores?\s+(\d+d\d+(?:\s*[+-]\s*\d+)?)\s*(?:HP|hit points)\b/i.exec(String(text ?? ""));
  return m?.[1] ? m[1].replace(/\s+/g, "") : undefined;
}

/** A fixed heal in a poke5e item's wording — "restores 30 HP" (Sitrus, Lemonade …) or "regains 70 HP"
 *  (Max Potion, Full Restore) → 30 / 70. Dice heals are itemHealDice's; "temp HP" isn't a heal. */
export function itemHealFlat(text?: string | null): number | undefined {
  const m = /\b(?:restores?|regains?)\s+(\d+)\s*(?:HP|hit points)\b/i.exec(String(text ?? ""));
  return m?.[1] ? Number(m[1]) : undefined;
}

// Trainer gear that's used up when used. Everything else in that group (Pokédex, rods, tents, kits,
// Key Stone …) is kept, so it gets no "Use" — only the ± count.
const CONSUMED_GEAR = new Set(["escape-rope", "honey", "camping-ration", "energy-cell", "rebreather-filter"]);

/** Whether a bag item is something you USE up from the bag (gets a Use button). Medicine and berries
 *  are; Poké Balls have Throw instead; held items go on a Pokémon; evolution items are spent by the
 *  evolution itself; TMs teach a move (not a roll). A custom item could be anything, so it's usable. */
export function bagItemUsable(itemId: string | null | undefined, type: string | undefined): boolean {
  if (!itemId) return true;
  switch (String(type || "").toLowerCase()) {
    case "medicine": case "berry": return true;
    case "trainer gear": return CONSUMED_GEAR.has(itemId);
    case "": return true; // not in the catalogue — treat like a custom item
    default: return false;
  }
}

/** The trainer's bag (get_inventory_items), normalized to the app's inventory-entry shape. */
export async function buildInventory(readKey: string): Promise<any[]> {
  const rows = await rpc("get_inventory_items", { _read_key: readKey }).catch(() => []);
  if (!Array.isArray(rows) || !rows.length) return [];
  const items = await itemsMap();
  return rows
    // Skip genuinely-blank rows (no reference item AND no custom name) — these are empty poke5e
    // entries that would otherwise show as a useless "(unnamed item)".
    .filter((r: any) => r.item_id || (r.custom_name && String(r.custom_name).trim()))
    .map((r: any) => {
      const ref = r.item_id ? items[r.item_id] : null;
      const name = (r.custom_name && String(r.custom_name).trim()) || ref?.name || "(unnamed item)";
      const quantity = Number(r.quantity) || 0;
      const note = r.description ? String(r.description) : (ref?.description || "");
      const dice = itemHealDice(note); // Potion, Oran Berry … roll their healing on Use
      return {
        name,
        quantity,
        consumable: true, // bag items get quantity controls (and Use, when `usable`)
        usable: bagItemUsable(r.item_id, ref?.type),
        kind: dice ? "heal" : "item", // "item" → nothing to roll; Use announces it with its effect
        dice,
        healFlat: dice ? undefined : itemHealFlat(note), // Sitrus Berry, Lemonade, Max Potion …
        itemType: ref?.type || "", // raw poke5e type (e.g. "pokeball") — lets the UI theme the "Use"
        typeName: capType(ref?.type),
        magic: false,
        attuned: false,
        note,
        entries: [{ id: r.id, quantity }],
        // write-back fields (update_inventory_item): the row id + whether it's a standard/custom item
        rowId: r.id,
        itemId: r.item_id || null,
        customName: r.custom_name || null,
      };
    });
}

const abilityMod = (score: number) => Math.floor((score - 10) / 2);
const profFor = (level: number) => 2 + Math.floor((Math.max(1, level) - 1) / 4);

const SKILLS: { key: SkillKey; ability: Ability }[] = [
  { key: "acrobatics", ability: "DEX" },
  { key: "animal-handling", ability: "WIS" },
  { key: "arcana", ability: "INT" },
  { key: "athletics", ability: "STR" },
  { key: "deception", ability: "CHA" },
  { key: "history", ability: "INT" },
  { key: "insight", ability: "WIS" },
  { key: "intimidation", ability: "CHA" },
  { key: "investigation", ability: "INT" },
  { key: "medicine", ability: "WIS" },
  { key: "nature", ability: "INT" },
  { key: "perception", ability: "WIS" },
  { key: "performance", ability: "CHA" },
  { key: "persuasion", ability: "CHA" },
  { key: "religion", ability: "INT" },
  { key: "sleight-of-hand", ability: "DEX" },
  { key: "stealth", ability: "DEX" },
  { key: "survival", ability: "WIS" },
];

const ABILITY_COL: Record<Ability, string> = {
  STR: "strength", DEX: "dexterity", CON: "constitution", INT: "intelligence", WIS: "wisdom", CHA: "charisma",
};

/** Truthy-flag lookup tolerant of column-name spelling (prof_animal_handling vs prof_animalhandling). */
function flag(row: any, ...names: string[]): boolean {
  for (const n of names) if (row[n] != null) return !!row[n];
  return false;
}

/** Normalize a trainer row into a RollModel + HP for the sheet/roll pipeline. */
export function trainerToRollModel(row: any): { model: RollModel; hp: { current: number; max: number; temp: number; removed: number } } {
  const level = Number(row.level) || 1;
  const profBonus = profFor(level);

  const abilities = {} as RollModel["abilities"];
  for (const ab of Object.keys(ABILITY_COL) as Ability[]) {
    const score = Number(row[ABILITY_COL[ab]]) || 10;
    abilities[ab] = { score, mod: abilityMod(score) };
  }

  const saves = {} as Record<Ability, SaveValue>;
  for (const ab of Object.keys(ABILITY_COL) as Ability[]) {
    const proficient = flag(row, `save_${ab.toLowerCase()}`);
    saves[ab] = { mod: abilities[ab].mod + (proficient ? profBonus : 0), proficient };
  }

  const skills = {} as Record<SkillKey, SkillValue>;
  for (const s of SKILLS) {
    // poke5e stores a proficiency RANK (0 none / 1 proficient / 2 expertise) alongside the prof_* bool.
    // Prefer the rank so expertise (e.g. from a stacked/type specialization) doubles the bonus.
    const rank = Number(row[`rank_${s.key.replace(/-/g, "_")}`]) || 0;
    const proficient = rank >= 1 || flag(row, `prof_${s.key.replace(/-/g, "_")}`, `prof_${s.key.replace(/-/g, "")}`);
    const expertise = rank >= 2;
    const bonus = expertise ? profBonus * 2 : proficient ? profBonus : 0;
    skills[s.key] = { mod: abilities[s.ability].mod + bonus, ability: s.ability, proficient, expertise };
  }

  const passive = (k: SkillKey) => 10 + skills[k].mod;
  const maxHp = Number(row.hp_max) || 0;
  const curHp = row.hp_cur != null ? Number(row.hp_cur) : maxHp;

  const model: RollModel = {
    name: row.name || "Trainer",
    level,
    profBonus,
    abilities,
    saves,
    skills,
    passives: { perception: passive("perception"), investigation: passive("investigation"), insight: passive("insight") },
    initiative: abilities.DEX.mod,
    speed: Number(row.speed) || 30,
    conditional: [],
  };

  return { model, hp: { current: curHp, max: maxHp, temp: 0, removed: Math.max(0, maxHp - curHp) } };
}
