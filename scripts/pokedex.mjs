// Builds data/pokedex.json for the Pokémon page. Called at the end of fetch-events.mjs.
// Sources:
//  - PvPoke (open source): base stats, types, move pools, moves, PvP rankings
//  - PokeMiners game master: raid/gym (PvE) numbers for each move
const PVPOKE = 'https://raw.githubusercontent.com/pvpoke/pvpoke/master/src/data/';
const GAME_MASTER = 'https://raw.githubusercontent.com/PokeMiners/game_masters/master/latest/latest.json';
const HEADERS = { 'User-Agent': 'pogo-event-radar/1.2 (personal GitHub Pages tracker)' };
const LEAGUES = [['g', 1500], ['u', 2500], ['m', 10000]];

async function getJSON(url) {
  const r = await fetch(url, { headers: HEADERS });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return r.json();
}
// VINE_WHIP_FAST, VINE_WHIP, FUTURE_SIGHT, FUTURESIGHT → same key
const moveKey = id => String(id || '').toUpperCase().replace(/_FAST$/, '').replace(/[^A-Z0-9]/g, '');
const slug = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/♀/g, '_female').replace(/♂/g, '_male').replace(/['’.:]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

// "Shadow Tornadus (Incarnate)" → tornadus_incarnate_shadow, "Mega Charizard Y" → charizard_mega_y,
// "Alolan Diglett" → diglett_alolan, "Sun Crown Pikachu" → pikachu
function matchId(name, ids) {
  let n = String(name || '').replace(/\s+/g, ' ').trim(), shadow = false, mega = '', region = '', form = '', m;
  n = n.replace(/\s+wearing\b.*$/i, '');
  if (/^shadow\s+/i.test(n)) { shadow = true; n = n.replace(/^shadow\s+/i, ''); }
  if ((m = n.match(/^(mega|primal)\s+(.+?)(?:\s+([xy]))?$/i))) {
    mega = m[1].toLowerCase() === 'primal' ? 'primal' : 'mega' + (m[3] ? '_' + m[3].toLowerCase() : '');
    n = m[2];
  }
  if ((m = n.match(/^(alolan|galarian|hisuian|paldean)\s+(.+)$/i))) { region = m[1].toLowerCase(); n = m[2]; }
  if ((m = n.match(/^(.+?)\s*\(([^)]+)\)\s*$/))) { n = m[1]; form = /^normal$/i.test(m[2]) ? '' : slug(m[2]); }
  const words = slug(n).split('_').filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const base = words.slice(i).join('_');
    const cores = [...new Set([[base, region, form], [base, region], [base]].map(a => a.filter(Boolean).join('_')))];
    for (const core of cores) {
      const tries = [[core, mega, shadow ? 'shadow' : ''], [core, mega], [core]].map(a => a.filter(Boolean).join('_'));
      for (const id of tries) if (ids.has(id)) return id;
    }
  }
  return null;
}

// Rough raid numbers, only used if the official game master can't be read
function estimate(m, fast) {
  if (fast) {
    const turns = Math.max(1, Math.round((m.cooldown || 500) / 500));
    return { p: Math.round((m.power || 0) * 1.5 + 2), d: turns * 500 + 500, e: Math.max(4, Math.round((m.energyGain || 0) * 1.4)) };
  }
  const e = (m.energy || 0) >= 65 ? 100 : (m.energy || 0) >= 50 ? 50 : 33;
  return { p: Math.round((m.power || 0) * 1.05), d: e === 100 ? 3500 : e === 50 ? 2800 : 2200, e };
}

export async function buildPokedex(raids = []) {
  let gm;
  try { gm = await getJSON(PVPOKE + 'gamemaster.min.json'); } catch { gm = await getJSON(PVPOKE + 'gamemaster.json'); }
  if (!gm?.pokemon?.length || !gm?.moves?.length) throw new Error('PvPoke game master looks empty');

  // Raid (PvE) move numbers from the official game master
  const pve = new Map();
  let pveSource = 'PokeMiners game master';
  try {
    const off = await getJSON(GAME_MASTER);
    for (const t of Array.isArray(off) ? off : []) {
      const tid = t?.templateId || '', ms = t?.data?.moveSettings;
      if (!ms || !/^V\d+_MOVE_/.test(tid)) continue;
      const raw = tid.replace(/^V\d+_MOVE_/, '');
      pve.set(moveKey(raw), { fast: /_FAST$/.test(raw), p: Math.round(ms.power || 0), d: ms.durationMs || 0, e: Math.abs(ms.energyDelta || 0) });
    }
    if (pve.size < 100) throw new Error(`only ${pve.size} moves found`);
  } catch (err) {
    console.warn(`Official game master unavailable (${err.message}). Estimating raid move numbers from PvP numbers.`);
    pveSource = 'estimated'; pve.clear();
  }

  const moves = {};
  for (const m of gm.moves) {
    if (!m?.moveId) continue;
    const o = pve.get(moveKey(m.moveId));
    const fast = o ? o.fast : !((m.energy || 0) > 0);
    const v = o || estimate(m, fast);
    const turns = Math.max(1, Math.round((m.cooldown || 500) / 500));
    moves[m.moveId] = {
      n: m.name || m.moveId, t: m.type, f: fast ? 1 : 0, p: v.p, d: v.d, e: v.e,
      pp: m.power || 0, pe: fast ? (m.energyGain || 0) : (m.energy || 0), ...(fast ? { pt: turns } : {}),
      ...(o ? {} : { est: 1 })
    };
  }

  // PvP rankings
  const ranks = {}, total = {};
  for (const [k, cp] of LEAGUES) {
    try {
      const list = await getJSON(`${PVPOKE}rankings/all/overall/rankings-${cp}.json`);
      total[k] = list.length;
      list.forEach((r, i) => {
        if (r?.speciesId) (ranks[r.speciesId] ||= {})[k] = [i + 1, Math.round((r.score ?? r.rating ?? 0) * 10) / 10, r.moveset || []];
      });
    } catch (err) { console.warn(`PvP rankings ${cp} unavailable: ${err.message}`); }
  }

  const mons = [];
  for (const p of gm.pokemon) {
    const id = p?.speciesId, tags = p?.tags || [];
    if (!id || p.released === false || !p.baseStats || tags.includes('duplicate') || /_(xs|xl)$/.test(id)) continue;
    const t = (p.types || []).filter(x => x && x !== 'none');
    const f = (p.fastMoves || []).filter(x => moves[x]), c = (p.chargedMoves || []).filter(x => moves[x]);
    if (!t.length || !f.length) continue;
    const el = [...new Set([...(p.eliteMoves || []), ...(p.legacyMoves || [])])].filter(x => moves[x]);
    mons.push({
      id, n: p.speciesName || id, dex: p.dex || 0, t,
      s: [p.baseStats.atk, p.baseStats.def, p.baseStats.hp], f, c,
      ...(el.length ? { el } : {}),
      ...(tags.includes('shadow') || /_shadow$/.test(id) ? { sh: 1 } : {}),
      ...(tags.includes('mega') || /_(?:mega|primal)(?:_[xy])?$/.test(id) ? { mg: 1 } : {}),
      ...(tags.includes('legendary') || tags.includes('mythical') ? { lg: 1 } : {}),
      ...(ranks[id] ? { r: ranks[id] } : {})
    });
  }

  // Current raid bosses (from ScrapedDuck) matched to Pokémon entries
  const ids = new Set(mons.map(m => m.id)), seen = new Set(), raidsOut = [];
  for (const r of raids || []) {
    if (!r?.name) continue;
    const k = `${r.name}|${r.tier}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const id = matchId(r.name, ids);
    if (!id) console.warn(`Raid boss not matched to a Pokémon: "${r.name}"`);
    raidsOut.push({ name: r.name, tier: r.tier || '', id, shiny: !!r.canBeShiny, image: r.image || '' });
  }

  return {
    updatedAt: new Date().toISOString(),
    sources: { stats: 'PvPoke', pve: pveSource, pvp: Object.keys(total).length ? 'PvPoke' : 'unavailable' },
    total, moves, mons, raids: raidsOut
  };
}
