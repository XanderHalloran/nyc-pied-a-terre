// Address / borough / value normalisation shared by the Node ingest pipeline and the browser app.
// Plain JS + JSDoc so `node scripts/ingest.mjs` and Vite both consume it with no build step,
// while `tsc --noEmit` still type-checks it (checkJs) and every .tsx caller.
// Checks live in scripts/check.mjs — `npm run check`.

/** @typedef {'condo'|'coop'|'home_1_3'|'unknown'} PropertyType */

const BOROUGHS = /** @type {const} */ ([
  'Manhattan',
  'Bronx',
  'Brooklyn',
  'Queens',
  'Staten Island',
])

/** DOF borough code -> name. Also the BBL first digit. */
export const BOROUGH_BY_CODE = { 1: 'Manhattan', 2: 'Bronx', 3: 'Brooklyn', 4: 'Queens', 5: 'Staten Island' }

const BOROUGH_ALIASES = new Map(
  Object.entries({
    manhattan: 'Manhattan', mn: 'Manhattan', ny: 'Manhattan', 'new york': 'Manhattan', 1: 'Manhattan',
    bronx: 'Bronx', bx: 'Bronx', 'the bronx': 'Bronx', 2: 'Bronx',
    brooklyn: 'Brooklyn', bk: 'Brooklyn', kings: 'Brooklyn', 3: 'Brooklyn',
    queens: 'Queens', qn: 'Queens', qns: 'Queens', 4: 'Queens',
    'staten island': 'Staten Island', si: 'Staten Island', richmond: 'Staten Island', 5: 'Staten Island',
  }),
)

/**
 * @param {unknown} v
 * @returns {string|null} canonical borough name, or null if unrecognisable
 */
export function normBorough(v) {
  if (v == null) return null
  const k = String(v).trim().toLowerCase().replace(/\s+/g, ' ')
  if (!k) return null
  return BOROUGH_ALIASES.get(k) ?? (BOROUGHS.includes(/** @type {any} */ (k)) ? k : null)
}

// Lookup tables with no prototype: a word such as "constructor" in an address or an owner's name
// must not find Object's own properties.
const table = (/** @type {Record<string, string>} */ o) => /** @type {Record<string, string>} */ (Object.assign(Object.create(null), o))

// Street-type and directional abbreviations, expanded so "5th Ave" and "FIFTH AVENUE" collide.
const STREET_WORDS = table({
  st: 'street', str: 'street', ave: 'avenue', av: 'avenue', blvd: 'boulevard', rd: 'road',
  dr: 'drive', ln: 'lane', ct: 'court', pl: 'place', plz: 'plaza', pkwy: 'parkway', pky: 'parkway',
  ter: 'terrace', trl: 'trail', cir: 'circle', hwy: 'highway', sq: 'square', bldg: 'building',
  n: 'north', s: 'south', e: 'east', w: 'west', ne: 'northeast', nw: 'northwest', se: 'southeast', sw: 'southwest',
})
const ORDINALS = table({
  first: '1', second: '2', third: '3', fourth: '4', fifth: '5', sixth: '6', seventh: '7',
  eighth: '8', ninth: '9', tenth: '10', eleventh: '11', twelfth: '12',
})

/**
 * Display form of a street address: trimmed, single-spaced, title-cased, unit stripped off.
 * @param {unknown} v
 * @returns {string}
 */
export function cleanAddress(v) {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim()
  if (!s) return ''
  return s
    .split(' ')
    .map((w) => (/^[0-9]+(st|nd|rd|th)$/i.test(w) || /^[0-9]/.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()))
    .join(' ')
}

/**
 * Aggressive key for deduplication and building grouping. Lossy on purpose:
 * strips unit designators so every unit in a tower collapses to one building key.
 * @param {unknown} address
 * @param {unknown} [borough]
 * @returns {string}
 */
export function addressKey(address, borough) {
  let s = String(address ?? '').toLowerCase()
  // drop unit designators before punctuation is stripped: "apt 4b", "unit 12", "#3", "ph2", "fl 9"
  // ponytail: a leading "#5 Tudor City Place" would lose its house number - vanishingly rare in DOF data.
  s = s.replace(/#\s*[\w-]+/g, ' ')
  s = s.replace(/\b(apt|apartment|unit|ste|suite|fl|floor|rm|room|ph|penthouse)\b\.?[\s-]*[\w-]*/g, ' ')
  s = s.replace(/[.,]/g, ' ')
  s = s
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => ORDINALS[/** @type {keyof typeof ORDINALS} */ (w)] ?? w)
    .map((w) => w.replace(/^([0-9]+)(st|nd|rd|th)$/, '$1'))
    .map((w) => STREET_WORDS[/** @type {keyof typeof STREET_WORDS} */ (w)] ?? w)
    .join(' ')
    .trim()
  const b = normBorough(borough)
  return b ? `${s}|${b.toLowerCase()}` : s
}

/**
 * Address keys to try, most exact first. The roll carries house-number RANGES ("148-152 Reade
 * Street") where a listing site carries the single number the building answers to, so the low end
 * of the range is tried as a fallback. Queens addresses are hyphenated too ("141-01 73 Terrace")
 * but count UP from the block, never down, so requiring the second number to be the larger one
 * leaves them alone.
 * @param {unknown} address
 * @param {unknown} [borough]
 * @returns {string[]}
 */
export function addressKeyVariants(address, borough) {
  const keys = [addressKey(address, borough)]
  const m = String(address ?? '').match(/^\s*(\d+)\s*-\s*(\d+)\b(.*)$/)
  if (m && Number(m[2]) > Number(m[1])) keys.push(addressKey(m[1] + m[3], borough))
  return keys.filter(Boolean)
}

/**
 * Comparable form of an apartment designator: "#4-B", "Apt 4b" and "4B" are one unit.
 * @param {unknown} unit
 * @returns {string}
 */
export function unitKey(unit) {
  return String(unit ?? '').toUpperCase().replace(/\b(APT|APARTMENT|UNIT|STE|SUITE)\b/g, '').replace(/[^A-Z0-9]/g, '')
}

// ------------------------------------------------------------------ search
// The search box compares what people type with what DOF wrote, and the two disagree: DOF writes
// "950 5 Avenue", "East 63 Street", "Ft Washington Avenue" and sometimes "Ocean Pkwy" or "5th".
// Matching raw text alone, "Fifth Avenue" missed most of Fifth Avenue, and the page tells people
// that not finding their address is the good outcome. So both sides also go through addressKey.

// On top of addressKey, applied to both sides: DOF short forms addressKey's table lacks
// ("80 West Washington Plce", "1950 Hutchinson Rvr Py E") and their usual typed forms.
const SEARCH_ALIASES = table({
  ft: 'fort', mt: 'mount', plce: 'place', bl: 'boulevard', py: 'parkway', expwy: 'expressway',
  expy: 'expressway', tpke: 'turnpike', gdns: 'gardens', rvr: 'river',
})
// Manhattan streets DOF writes by one name and people by another, or cuts off at 20 characters
// ("442 Avenue Of The Amer", "2040 Frederick Douglass B"): the address answers to both. Brooklyn has
// its own Malcolm X Boulevard and a Lenox Road.
const ALSO_KNOWN_AS = /** @type {[RegExp, string][]} */ ([
  [/ avenue of the amer/, '6 avenue americas'],
  [/ frede?rick douglass b/, 'frederick fredrick douglass boulevard fdb 8 avenue'],
  [/ adam c(?:layton)? powell/, 'adam clayton powell jr boulevard acp 7 avenue'],
  [/ lenox avenue | malcolm x b/, 'lenox avenue malcolm x boulevard'],
])
// DOF splits names people write as one word: "Mac Dougal Street", "La Guardia Place".
// ponytail: one per address, as in every one DOF has.
const PARTICLE = / (mac|mc|la|de|van) (\p{L}+)/u
// "One Sutton Place". DOF itself writes "One Gracie Terrace" once.
const CARDINALS = table({
  one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  ten: '10', eleven: '11', twelve: '12',
})
// DOF's "St" is Saint before a name ("St Johns Place", "Avenue St John") and Street at the end or
// before a direction ("24 Leonard St", "Plaza St West"). addressKey reads every "St" as Street,
// which made "193 John Street" find 193 St Johns Place.
const SAINT = /\bst\.?(?=\s+(?!(?:east|west|north|south|[ewns])\b)\S)/gi
// Words that say nothing about which property in an address: designators DOF never writes ("950
// Fifth Ave Apt 10"), the postal state and country, and "the" ("The Bronx"). Not "PH": DOF names
// 1,839 apartments "PH…".
const DESIGNATORS = new Set(['apt', 'apartment', 'unit', 'ste', 'suite', 'fl', 'floor', 'rm', 'room', 'penthouse', 'no'])
const NOISE = new Set([...DESIGNATORS, 'ny', 'nyc', 'usa', 'us', 'the'])
const DIRECTIONS = new Set(['east', 'west', 'north', 'south'])
// Words only an owner's name has: "343 WEST 47TH STREET LLC" owns 353 East 19 Street.
const ENTITY = new Set(['llc', 'inc', 'corp', 'corporation', 'co', 'lp', 'llp', 'ltd', 'trust', 'owner', 'owners', 'tenants', 'realty', 'assoc', 'associates', 'hdfc', 'housing', 'company', 'partners', 'holdings', 'fund'])
// A pasted address's borough: the record's, not its street's.
const PLACES = new Set(['manhattan', 'brooklyn', 'bronx', 'queens', 'staten', 'island'])
const STREET_TYPES = new Set(Object.values(STREET_WORDS).filter((w) => !/^(north|south|east|west)/.test(w)))
// The only types DOF numbers: "5 Avenue", "4 Street", "35 Road", "11 Place", "9 Drive".
const NUMBERED = new Set(['street', 'avenue', 'road', 'place', 'drive'])
const EDGE_PUNCT = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu
const streetType = (/** @type {{ s: string, alts: string[] } | undefined} */ t) => !!t && STREET_TYPES.has(t.alts[0] ?? t.s)
const A_DIRECTION = / (east|west|north|south) /
const GLUED = /^ \d+(east|west|north|south|[ewns]) /
const NUMBERED_STREET = / \d+ street /
// Cheap gates for the rare cases, so most of the 31k rows skip the work at load.
const SOME_ALIAS = /amer|douglass|powell|lenox|malcolm/
const OWNER_ADDRESS = new RegExp(`^\\s*(\\d|(${Object.keys(CARDINALS).join('|')}) )`, 'i')
const A_STREET_TYPE = new RegExp(` (${[...STREET_TYPES].join('|')}) `)

/**
 * @typedef {{ raw: string, s: string, alts: string[], ordinal: boolean, house: string[] | null, dir: string | null, other: string[], joined: string[], unit: string, noise: boolean, street: boolean, partial: boolean }} SearchToken
 * `raw` as typed; `s` without punctuation ("St." → "st", "Mark's" → "marks"); `alts` the forms the
 * normalised address may hold ("fifth" → "5", "pkwy" → "parkway", "st" → street or saint);
 * `ordinal` for a word that can only be part of a street name: an ordinal, or a number where a
 * street's number goes ("E 63", "950 5 Avenue", "4 Street"); `house` the house numbers the address
 * may have ("15", "141-01", "One" → "1"; "2 42 Downing" → "42" or Queens's "2-42"); `dir` the
 * direction an E/W/N/S or East/West… stands for before a street number, `other` the three it rules
 * out, and `joined` the apartments a lone letter and a number could be together ("E 5" → "e5");
 * `unit` the apartment form ("4-B" → "4b"); `noise` a word an address ignores ("Apt", "NY", a postal
 * city), which only an owner's name typed as DOF writes it may hold ("315 321 APT CORP"); `street`
 * a word of the street's name after a house number, which only the address may hold; `partial` the
 * last word while it is being typed, which may be the start of a word ("950 Fif").
 */

/**
 * The search box, parsed.
 * @param {unknown} q
 * @returns {SearchToken[]}
 */
export function searchTokens(q) {
  // ponytail: capped at 256 characters, more than any address; keeps a pathological ?q= link cheap.
  const text = String(q ?? '').slice(0, 256).toLowerCase()
    .replace(/[‐-―−]/g, '-') // a dash pasted from a listing: "68–12"
    .replace(/(\S)#/g, '$1 #').replace(/\b(apt|unit|ste|suite)(?=\d)/g, '$1 ') // "St#2", "Apt2"
    .replace(/&/g, ' and ') // as searchHay spells it: "S&C PROPERTY TRUST"
  const parsed = text.split(',').flatMap((part, seg) => part.split(/\s+/).filter(Boolean).map((raw) => {
    const s = raw.replace(EDGE_PUNCT, '').replace(/['’ʼ.]/g, '')
      .replace(/^(\d{5})-\d{4}$/, '$1') // ZIP+4
      .replace(/^([1-5])[-/](\d{1,5})[-/](\d{1,4})$/, (_, b, block, lot) => b + block.padStart(5, '0') + lot.padStart(4, '0')) // a BBL "1-00075-0043", "1/75/43"
    const o = ORDINALS[s] ?? s.replace(/^([0-9]+)(st|nd|rd|th)$/, '$1')
    const w = SEARCH_ALIASES[o] ?? STREET_WORDS[o] ?? o
    return {
      raw, s, seg, ordinal: o !== s,
      alts: s === 'st' ? ['street', 'saint'] : w !== s ? [w] : [],
      house: /** @type {string[] | null} */ (null),
      dir: /** @type {string | null} */ (null), other: /** @type {string[]} */ ([]), joined: /** @type {string[]} */ ([]),
      unit: s.replace(/[^\p{L}\p{N}]/gu, ''),
      noise: false, street: false, partial: false,
    }
  }))
  // The last word, while it is being typed, may be the start of one: "950 Fif", "350 E 63r".
  const last = parsed[parsed.length - 1]
  if (last && !/[\s,]$/.test(text)) {
    last.partial = true
    const ord = /^(\d+)[snrt]$/.exec(last.s)?.[1] ?? '' // "63r" on the way to "63rd"
    const words = /^\p{L}+$/u.test(last.s) && !last.ordinal ? Object.keys(ORDINALS).filter((k) => k.startsWith(last.s) && k !== last.s) : []
    if (ord) { last.ordinal = true; last.alts = [ord] }
    else if (words.length) last.alts = words.map((k) => ORDINALS[k]) // "fif" on the way to "fifth"
  }
  /** An apartment, not a house: "#2", "Apt 4" (the designator is the word before it, before any comma). */
  const apartment = (/** @type {typeof parsed[number]} */ t) => {
    const before = parsed[parsed.indexOf(t) - 1]
    return t.raw.startsWith('#') || (!!before && before.seg === t.seg && DESIGNATORS.has(before.s))
  }
  // Only an address gets the address rules: a number first, an ordinal, a street type, or a house
  // number beside a designator ("Apt 2, 22 Gramercy Park South"). A name is matched as typed, as
  // before: "NYC APT LLC", "UNIT 1 LLC", "Unit 1" and "Raymond W Keller" are owners or apartments.
  const address = /^\d/.test(parsed[0]?.s ?? '') || parsed.some((t) => t.ordinal || streetType(t))
    || (parsed.some((t) => /^\d/.test(t.s) && !apartment(t)) && parsed.some((t) => NOISE.has(t.s) || t.raw.startsWith('#'))
      && !parsed.some((t) => ENTITY.has(t.s)))
  if (address) {
    // "321-A Greenwich St" is DOF's "321A"; alone, "4-B" is an apartment and stays whole
    if (parsed.length > 1 && /^\d+-[a-z]$/.test(parsed[0].s)) parsed[0].s = parsed[0].s.replace('-', '')
    parsed.forEach((t, i) => {
      const next = parsed[i + 1]
      if (!t.s || NOISE.has(t.s)) t.noise = true
      // "190 NY Ave" is New York Avenue, not the state.
      if (t.s === 'ny' && streetType(next)) { t.noise = false; t.alts = ['new'] }
      // "…, New York, NY 10003": the postal city is Manhattan's, not part of the address, unless a
      // street type follows ("100 New York Avenue" is in Brooklyn).
      if (t.s === 'new' && next?.s === 'york' && !streetType(parsed[i + 2])) {
        t.noise = next.noise = true
        if (parsed[i + 2]?.s === 'city') parsed[i + 2].noise = true
      }
      if (t.s === 'united' && next?.s === 'states') t.noise = next.noise = true
    })
    // "…, Flushing, NY 11354", "… 110th St Forest Hills NY": a postal city, which DOF's record lacks
    // (in Queens it is the neighbourhood). The words before the state or ZIP back to a comma or the
    // street type: not a borough ("Brooklyn", but "Queens Village" is a city), not a lone letter
    // ("113 Avenue C 10009") or a street's last word ("Sutton Place South, NY"), and not "100 Broadway
    // NY" or "69 St Marks 10003" (Saint).
    const firstNumber = parsed.findIndex((t) => /^\d/.test(t.s))
    parsed.forEach((t, i) => {
      if (!((t.s === 'ny' && t.noise) || /^\d{5}$/.test(t.s))) return
      const city = []
      let j = i - 1
      for (; j >= 0; j--) {
        const c = parsed[j]
        if (c.noise || !/^\p{L}{2,}$/u.test(c.s) || streetType(c)) break
        if (DIRECTIONS.has(c.s) && streetType(parsed[j - 1]) && parsed[j - 1].seg === c.seg) break // "Sutton Place South, NY"
        city.unshift(c)
        if (j > 0 && parsed[j - 1].seg !== c.seg) { j = -2; break } // a comma before it
      }
      const type = j >= 0 && streetType(parsed[j]) && !(parsed[j].s === 'st' && j === firstNumber + 1)
      if (city.length && (j === -2 || type) && !normBorough(city.map((c) => c.s).join(' '))) for (const c of city) c.noise = true
    })
    // The house number is the first number that is not an apartment and has a street's name after
    // it, and must be DOF's house number, whole ("15 East 63rd St" is not 150 or 115). Two numbers
    // before the name are an apartment and the house ("2 42 Downing St") or a Queens house typed with
    // a space ("68 12 110th St"). A number heading a numbered type with nothing of a name after it is
    // the street itself, DOF's way ("5 Avenue", "8 Avenue Manhattan", "7 Avenue South"); "26 Avenue
    // B", "143 Court" and "14 Boulevard" have a house.
    const kept = parsed.filter((t) => !t.noise)
    // a house number: "15", "141-01", "148-152", DOF's "765/775" (but "1/2" is half of "12 1/2")
    const numeric = (/** @type {typeof parsed[number] | undefined} */ t) => !!t && /^(\d{1,4}|\d+(-\d+)+|\d{2,}\/\d{2,})$/.test(t.s)
    const street = (/** @type {number} */ k) => {
      const type = kept[k + 1], after = kept[k + 2], ty = type && (type.alts[0] ?? type.s)
      if (!ty || !NUMBERED.has(ty)) return false
      // A name after the type, right after it: only Avenue takes one ("Avenue B", "Avenue of the
      // Americas", "Avenue St John"), and "St" before a name is Saint ("17 St Lukes Place").
      const named = !!after && parsed[parsed.indexOf(after) - 1] === type && !apartment(after)
        && (ty === 'avenue' ? /^[a-z]$/.test(after.s) || ['of', 'st', 'saint'].includes(after.s)
          : type.s === 'st' && /^\p{L}+$/u.test(after.s) && !DIRECTIONS.has(after.s) && !PLACES.has(after.s))
      return !named
    }
    // A lettered house ("292A Sackett Street") is one when no number follows it ("4B 200 East 63rd St"
    // is an apartment), and so is a range DOF glued together ("132134 West 83RD Street").
    const house = (/** @type {typeof parsed[number]} */ t, /** @type {number} */ i) => numeric(t) || t.s in CARDINALS
      || (/^\d{1,4}[a-z]$/.test(t.s) && !numeric(kept[i + 1])) || !!unglue(t.s)
    const k = kept.findIndex((t, i) => house(t, i) && !apartment(t) && kept.slice(i + 1).some((x) => /\p{L}/u.test(x.s)))
    // ...but a number and a word of three letters at most, alone, is an apartment as DOF writes some
    // ("2 RES", "4 B"), matched as typed
    const unitOnly = kept.length === 2 && k === 0 && /^\p{L}{1,3}$/u.test(kept[1].s) && !streetType(kept[1])
    if (k >= 0 && !unitOnly) {
      const t = kept[k], next = kept[k + 1], n = CARDINALS[t.s] ?? t.s
      if (/^\d{1,3}$/.test(n) && street(k)) { t.ordinal = true; t.alts = [n] }
      // (or, before a numbered avenue and a letter, the first is the house after all: "54 7 Ave S" is
      // DOF's 54 7 Avenue South, not Avenue S)
      else if (numeric(next) && !street(k + 1)) {
        const type = kept[k + 2]
        next.house = [...houseForms(next.s), `${t.s}${next.s}`, ...(numeric(t) && type && NUMBERED.has(type.alts[0] ?? type.s) ? [t.s] : [])]
      }
      else t.house = houseForms(n)
    }
    // E/W/N/S or East/West… first or right after the house number, before a street number, is a
    // direction ("118 W 10th St"). Anywhere else a lone letter is part of an apartment ("21 E", "PH N",
    // "#E", "8B W") and a word ends a street's name ("200 Central Park South 15"): both match as typed.
    kept.forEach((t, i) => {
      const prev = kept[i - 1], next = kept[i + 1]
      const d = t.s.length === 1 ? STREET_WORDS[t.s] : t.s
      if (d && DIRECTIONS.has(d) && !apartment(t) && next && (next.ordinal || /^\d{1,3}$/.test(next.s)) && (!prev || prev.house)) {
        t.dir = d
        t.other = [...DIRECTIONS].filter((x) => x !== d)
        if (t.s.length === 1) t.joined = [prev ? prev.unit + t.unit : '', t.unit + next.unit].filter(Boolean)
      }
      // A letter right after Avenue, itself first or after the house, is its name, whole: "Avenue C"
      // is not any row with a C in it (and addressKey reads Brooklyn's "Avenue N" as North). After a
      // named avenue it is the apartment: "950 Fifth Avenue A", "1110 Park Avenue A".
      // After two numbers it may be either ("4620 12 Avenue A" is 4620 12 Avenue, apartment A).
      if (prev && /^[a-z]$/.test(t.s) && !t.dir && !apartment(t) && (prev.alts[0] ?? prev.s) === 'avenue'
        && parsed[parsed.indexOf(t) - 1] === prev && (!kept[i - 2] || (kept[i - 2].house && !numeric(kept[i - 3])))) {
        t.ordinal = true
        t.alts = [t.s, STREET_WORDS[t.s] ?? t.s]
      }
      // A number after the direction, or after the house before a numbered type, is the street's ("E
      // 63", "950 5 Avenue"). After a lone letter it may be an apartment too: some rows' "E 5" is E5.
      if (prev && !t.house && /^\d{1,3}$/.test(t.s) && (prev.dir || (prev.house && street(i)))) {
        t.ordinal = true
        t.alts = [t.s]
        if (prev.dir && prev.s.length === 1) t.joined = [prev.unit + t.unit]
      }
    })
    // The words of the street's name after the house number, through its type, must be in the address:
    // "128 Manhattan Avenue" is not 120-130 4 Avenue in Manhattan, nor "155 Warren Street" a building
    // whose owner is a Warren. The name ends at a comma, the apartment ("210 Bowery 2nd F", "1 Central
    // Park West PH 48A"), or a borough that is not the street's own ("15 Central Park West Manhattan").
    const h0 = kept.findIndex((t) => t.house)
    let named = false
    if (h0 >= 0) for (const [i, t] of kept.entries()) {
      if (i <= h0) continue
      if (t.seg !== kept[h0].seg || apartment(t) || t.s === 'ph' || (named && /^\d/.test(t.s))) break
      if (PLACES.has(t.s) && !streetType(kept[i + 1])) break
      if (t.dir || /^\d/.test(t.s)) continue // the direction and number of a numbered street
      t.street = named = true
      if (streetType(t)) break
    }
  }
  return parsed.map(({ seg, ...t }) => t)
}

/** An address's normalised form, padded with spaces so a word can be matched whole. */
const searchKey = (/** @type {string} */ v) => ` ${addressKey(v).split(' ').filter(Boolean)
  .map((w) => SEARCH_ALIASES[w] ?? w).join(' ')} `
/**
 * The directions a normalised address answers to beyond its own words: DOF glues one on now and
 * then ("401EAST 84 Street"), and drops a Manhattan street's at times ("21 61ST Street", East).
 */
const sides = (/** @type {string} */ key, /** @type {boolean} */ manhattan) => {
  const glued = GLUED.exec(key)
  if (glued) return `${STREET_WORDS[glued[1]] ?? glued[1]} `
  return manhattan && key.endsWith(' street ') && NUMBERED_STREET.test(key) && !A_DIRECTION.test(key) ? 'east west ' : ''
}
/**
 * The house number a normalised address starts with: "148-152", "401east", "1" for "One", and a
 * range DOF glued together ("132134" is 132-134); else "". An owner's name is held to digits and a
 * glued direction ("512E 83RD ST"), so "26BROOMES LLC" names no house.
 */
const houseOf = (/** @type {string} */ key, strict = false) => {
  const w = key.slice(1, key.indexOf(' ', 1))
  if (CARDINALS[w]) return CARDINALS[w]
  if (strict) {
    const n = /^(\d+(?:-\d+)*)(?:east|west|north|south|[ewns])?$/.exec(w)?.[1] ?? ''
    // an owner's "1867-69 7 AVE HOUSING" is 1867-1869, not house 69
    const [a, b] = n.split('-'), full = b && b.length < a.length ? a.slice(0, a.length - b.length) + b : ''
    return full && +full > +a ? `${a}-${full}` : n
  }
  return unglue(w) ?? (/^\d/.test(w) ? w : '')
}
/** A range DOF glued together, as a range: "132134" is 132-134; else null. */
const unglue = (/** @type {string} */ w) => {
  if (/^\d{5,6}$/.test(w)) for (let i = 2; i < w.length - 1; i++) {
    const a = +w.slice(0, i), b = +w.slice(i)
    if (w[i] !== '0' && b > a && b - a <= 10 && (b - a) % 2 === 0) return `${a}-${b}`
  }
  return null
}

/**
 * A record's search haystacks: its text lowercased (address, unit, borough, ZIP, BBL, owner…), its
 * address normalised (plus the other names its street goes by), its unit key, its house number, its
 * owner's name normalised the same way when it reads as an address, and its owner's name as written.
 * @param {{ address?: unknown, unit?: unknown, borough?: unknown, zip?: unknown, neighborhood?: unknown, bbl?: unknown, bin?: unknown, building_class?: unknown, owner_name?: unknown }} r
 * @returns {SearchHay}
 */
export function searchHay(r) {
  const manhattan = !r.borough || r.borough === 'Manhattan'
  const key = searchKey(String(r.address ?? '').replace(SAINT, 'saint'))
  let hayKey = key + sides(key, manhattan)
  if (manhattan && SOME_ALIAS.test(key)) for (const [re, also] of ALSO_KNOWN_AS) if (re.test(key)) hayKey += `${also} `
  const split = PARTICLE.exec(key)
  if (split) hayKey += `${split[1]}${split[2]} `
  if (/ (east|west|north|south) \d+ $/.test(key)) hayKey += 'street ' // DOF left the type off: "500 West 25TH"
  // Queens numbers houses block-house ("68-12" is house 12 on block 68), never a range: kept whole,
  // without the hyphen, as people type it both ways. "39-25-39-65" spans two.
  let house = houseOf(key)
  if (r.borough === 'Queens' && house.includes('-')) house = (house.match(/\d+-\d+/g) ?? []).map((p) => p.replace('-', '')).join(' ')
  // The address an owner is named for, as co-op corporations are ("229 E 7TH ST HDFC CORP" owns
  // 107-109 Avenue C): a name that starts with a house number other than the record's own ("289
  // CLINTON LLC" is 289 Clinton Street itself). An owner's "St" is Street. ponytail: corporations
  // only; an LLC named for an address mostly owns some other property ("8693 BAY PARKWAY LLC" owns a
  // unit on Wadsworth Avenue), and its name typed in full still finds it.
  const name = String(r.owner_name ?? '')
  let owner = '', ownerHouse = ''
  if (OWNER_ADDRESS.test(name) && !/\bl\.?\s?l\.?\s?c\b/i.test(name)) {
    // its leading numbers are its house ("62 64 EAST 3RD ST CORP", Queens's "64 11 99 ST"), unless the
    // second heads a numbered street ("300 8 AVENUE OWNERS")
    const k = searchKey(name).replace(/^ (\d+(?:-\d+)*) (\d+(?:-\d+)*)(?= (\S+))/, (all, a, b, next) => (NUMBERED.has(next) ? all : ` ${a}-${b}`))
    ownerHouse = houseOf(k, true)
    if (ownerHouse && !houseForms(ownerHouse).some((n) => houseAt(house, n))) owner = k + sides(k, manhattan)
  }
  // Text as typed, with DOF's periods and apostrophes gone and "&" spelled out, as people type them
  // ("O'BRIEN", "L.L.C.", "SMITH & JONES").
  const plain = (/** @type {string} */ v) => v.toLowerCase().replace(/[.'’ʼ]/g, '').replace(/&/g, ' and ')
  return {
    hay: plain([r.address, r.unit, r.borough, r.zip, r.neighborhood, r.bbl, r.bin, r.building_class, r.owner_name].filter(Boolean).join(' ')),
    hayKey,
    hayUnit: unitKey(r.unit).toLowerCase(),
    hayHouse: house,
    hayOwner: owner,
    hayOwnerHouse: owner && ownerHouse,
    hayName: plain(name),
  }
}

const digit = (/** @type {string | undefined} */ c) => c !== undefined && c >= '0' && c <= '9'
/** `n` as a whole number in `s`: "15" is in "15-17" and "15east", not in "150" or "115". */
const numIn = (/** @type {string} */ s, /** @type {string} */ n) => {
  for (let i = s.indexOf(n); i >= 0; i = s.indexOf(n, i + 1)) if (!digit(s[i - 1]) && !digit(s[i + n.length])) return true
  return false
}
/**
 * The house numbers a typed one may be: itself, a Queens house without its hyphen ("68-12" is
 * DOF's 6812 here), and a range's ends ("103-105" for DOF's 103, "317-19" for 317-319; not
 * Queens's "24-75", block 24).
 */
const houseForms = (/** @type {string} */ n) => {
  const forms = [n, ...(n.match(/\d+-\d+/g) ?? []).map((p) => p.replace('-', '')), ...[unglue(n) ?? []].flat()]
  const r = /^(\d+)-(\d+)$/.exec(n)
  if (r) {
    const b = r[2].length < r[1].length ? r[1].slice(0, r[1].length - r[2].length) + r[2] : r[2], span = +b - +r[1]
    if (span > 0 && span <= 20 && span % 2 === 0) forms.push(r[1], b)
  }
  return forms
}
/**
 * DOF's house number is `n`: whole ("15" is not 150 or 115, "12" not Queens's 68-12), or inside
 * DOF's range on the same side of the street ("150" in "148-152"; a span over 40 is not a range:
 * "50-825 United Nations Plaza").
 */
const houseAt = (/** @type {string} */ house, /** @type {string} */ n, ranges = true) => {
  if (numIn(house, n)) return true
  const r = ranges && house.includes('-') && /^\d+$/.test(n) && /^(\d+)-(\d+)$/.exec(house)
  if (!r) return false
  const a = +r[1], b = +r[2], x = +n
  return b - a > 0 && b - a <= 40 && x > a && x < b && (x - a) % 2 === 0
}

/**
 * @typedef {{ hay: string, hayKey: string, hayUnit: string, hayHouse: string, hayOwner: string, hayOwnerHouse: string, hayName: string }} SearchHay
 */

/** What a query allows beyond the address, worked out once per query rather than once per record. */
const FACTS = /** @type {WeakMap<SearchToken[], { numbered: boolean, held: boolean, name: boolean, sides: { own: string, other: string[] }[], words: { s: string, raw: string, part: RegExp | null }[] }>} */ (new WeakMap())
const factsOf = (/** @type {SearchToken[]} */ tokens) => {
  let f = FACTS.get(tokens)
  if (!f) {
    const numbered = tokens.some((t) => t.house || (t.ordinal && /^\d/.test(t.s)))
    f = {
      numbered,
      // only for an address the rules held back; a name was matched as typed already
      held: numbered || tokens.some((t) => t.noise || t.dir || t.street || (t.ordinal && t.s.length === 1)),
      name: tokens.some((t) => ENTITY.has(t.s)),
      sides: tokens.filter((t) => t.dir).map((t) => ({ own: ` ${t.dir} `, other: t.other.map((d) => ` ${d} `) })),
      // an owner's name: a number whole, a word of one or two letters whole, longer words as typed
      words: tokens.filter((t) => t.s).map((t) => ({ s: t.s, raw: t.raw !== t.s ? t.raw : '', part: /^\d/.test(t.s) ? /\d/ : t.s.length <= 2 ? /[\p{L}\p{N}]/u : null })),
    }
    FACTS.set(tokens, f)
  }
  return f
}

/**
 * Every query word must match. As typed, anywhere in the record's text: the original rule. In
 * normalised form, a word must be the start of a word of the address, an ordinal a whole word of
 * the street name and never the house number: "Fifth Avenue" finds "950 5 Avenue" but not "5 Park
 * Avenue" or "1050 Park Avenue". Or it may be the whole apartment ("4-B" is "4B").
 *
 * Numbers in an address are held to their place, which loses rows the original rule found by
 * accident: a house number must be DOF's house number ("15 East 63rd St" is not 150 East 63), and
 * a street number with digits a whole word of the street name ("East 63 Street" is not 63 East 9
 * Street or East 163 Street). A direction before a street number ("118 W 10th St") rules out a row
 * whose address does not name it: the other side of the avenue, an avenue, or another borough's
 * numbered street; a Manhattan street DOF wrote without one ("21 61ST Street") answers to either.
 * A record that fails may still be the address its owner is named for, or its owner's name typed as
 * DOF writes it; never across the avenue.
 * @param {SearchHay} h
 * @param {SearchToken[]} tokens
 */
export function matchesSearch(h, tokens) {
  if (matchesAddress(h, tokens)) return true
  const f = factsOf(tokens)
  if (!f.held) return false
  // never across the avenue, unless it is an owner's name ("343 WEST 47TH STREET LLC")
  if (!f.name && f.sides.some((d) => !h.hayKey.includes(d.own) && d.other.some((o) => h.hayKey.includes(o)))) return false
  return (f.numbered && !f.name && !!h.hayOwner && matchesOwnerAddress(h, tokens)) || matchesOwnerName(h, f.words)
}

/**
 * The address the owner is named for (see searchHay), word by word. A pasted address's borough and
 * ZIP are the record's, and when a house and a street number were typed, the street type co-op names
 * often leave off may be missing ("40 E 88 OWNERS INC").
 * @param {SearchHay} h
 * @param {SearchToken[]} tokens
 */
function matchesOwnerAddress(h, tokens) {
  const place = (/** @type {SearchToken} */ t) => !t.noise && !t.street && (PLACES.has(t.s) || /^\d{5}$/.test(t.s))
  if (!tokens.every((t) => !place(t) || h.hay.includes(t.s))) return false
  let rest = tokens.filter((t) => !place(t))
  if (rest.some((t) => t.house) && rest.some((t) => t.ordinal && /^\d/.test(t.s)) && !A_STREET_TYPE.test(h.hayOwner)) {
    const last = rest.map(streetType).lastIndexOf(true)
    rest = rest.filter((_, i) => i !== last)
  }
  return matchesAddress({ hay: '', hayKey: h.hayOwner, hayUnit: h.hayUnit, hayHouse: h.hayOwnerHouse, hayOwner: '', hayOwnerHouse: '', hayName: '' }, rest, true)
}

/**
 * An owner's name typed as DOF writes it ("315 321 APT CORP", "22ND AND 11TH ASSOCIATES, L.L.C."):
 * every word somewhere in it, a number whole, a word of one or two letters whole ("St" is not
 * "Trust"), and no two words in the same place, so "10 West 10 Street" is not "10 WEST 66TH STREET
 * CORPORATION" while "2022 trust" is still "SMITH FAMILY TRUST 2022".
 * @param {SearchHay} h
 * @param {{ s: string, raw: string, part: RegExp | null }[]} words
 */
function matchesOwnerName(h, words) {
  if (!h.hayName || !words.length || (!h.hayName.includes(words[0].s) && !(words[0].raw && h.hayName.includes(words[0].raw)))) return false
  /** @type {[number, number][]} */
  const taken = []
  for (const t of words) {
    const at = spot(h.hayName, t.s, t.part, taken) ?? (t.raw ? spot(h.hayName, t.raw, null, taken) : null)
    if (!at) return false
    taken.push(at)
  }
  return true
}
/** Where `w` is in `s`, with none of `part` either side of it and clear of the places `taken`; else null. */
const spot = (/** @type {string} */ s, /** @type {string} */ w, /** @type {RegExp | null} */ part, /** @type {[number, number][]} */ taken) => {
  for (let i = s.indexOf(w); i >= 0; i = s.indexOf(w, i + 1)) {
    const end = i + w.length
    if (part && (part.test(s[i - 1] ?? '') || part.test(s[end] ?? ''))) continue
    if (!taken.some(([a, b]) => i < b && end > a)) return /** @type {[number, number]} */ ([i, end])
  }
  return null
}

/**
 * @param {SearchHay} h
 * @param {SearchToken[]} tokens
 * @param {boolean} [owner] matching an owner's name: whole words ("C" is not "Corp") and no ranges
 */
function matchesAddress(h, tokens, owner = false) {
  for (const t of tokens) {
    if (t.noise) continue
    if (t.dir) {
      if (h.hayKey.includes(` ${t.dir} `) || t.joined.includes(h.hayUnit ?? '')) continue
      return false // the other side of the avenue, an avenue, or another borough's numbered street
    }
    if (t.house) {
      if (t.house.some((n) => houseAt(h.hayHouse, n, !owner))) continue
      if (/^\p{L}/u.test(t.s) && h.hayKey.includes(` ${t.s} `)) continue // a cardinal that names the street: "Four Corners Road"
      return false
    }
    // "63rd", "63" after East, "C" after Avenue: a word of the street's name, not a house number,
    // a ZIP, an apartment or part of 163
    const exact = t.ordinal && (/^\d/.test(t.s) || t.s.length === 1)
    if (!exact && !t.street && (h.hay.includes(t.raw) || h.hay.includes(t.s))) continue
    if (!t.alts.length || (t.partial && !exact)) {
      // a word typed in full where DOF abbreviated ("parkway", "fort"); a word of the street's name
      // anywhere in DOF's ("Le Roy" in "Leroy", "Aven" on the way to Avenue); an owner's name word by word
      if (h.hayKey.includes(owner ? ` ${t.s} ` : t.street ? t.s : ` ${t.s}`)) continue
    }
    if (t.alts.length) {
      const street = t.ordinal && /^ \d/.test(h.hayKey) ? h.hayKey.slice(h.hayKey.indexOf(' ', 1)) : h.hayKey // drop the house number
      const end = t.partial && /^\d+$/.test(t.s) ? '' : ' ' // "350 E 6" on the way to 63
      if (t.alts.some((w) => street.includes(` ${w}${end}`))) continue
    }
    // the whole apartment ("4-B" is "4B"), or a floor DOF names by its ordinal ("10TH", "2ND F", "03RD")
    if (h.hayUnit && (t.joined.includes(h.hayUnit) || (exact ? /^\d.*\D$/.test(t.s) && h.hayUnit.replace(/^0+/, '').startsWith(t.unit.replace(/^0+/, '')) : h.hayUnit === t.unit))) continue
    return false
  }
  return true
}

/**
 * Pull a unit designator out of a raw address string, if one is there.
 * @param {unknown} address
 * @returns {string|null}
 */
export function extractUnit(address) {
  const s = String(address ?? '')
  const m =
    s.match(/\b(?:apt|apartment|unit|ste|suite|rm|room|fl|floor)\b\.?\s*#?\s*([\w-]+)/i) ??
    s.match(/#\s*([\w-]+)/) ??
    s.match(/\b(ph\s?-?\d+\w*|penthouse\s?\w*)/i)
  return m ? m[1].toUpperCase().replace(/\s+/g, '') : null
}

/**
 * Borough(1) + block(5) + lot(4) = 10-digit BBL. Accepts an already-formed BBL too.
 * @param {unknown} bblOrBoro
 * @param {unknown} [block]
 * @param {unknown} [lot]
 * @returns {string|null}
 */
export function normBBL(bblOrBoro, block, lot) {
  if (block != null || lot != null) {
    const b = String(bblOrBoro ?? '').replace(/\D/g, '')
    const bl = String(block ?? '').replace(/\D/g, '')
    const lt = String(lot ?? '').replace(/\D/g, '')
    if (!b || !bl || !lt) return null
    return b.slice(0, 1) + bl.padStart(5, '0') + lt.padStart(4, '0')
  }
  const d = String(bblOrBoro ?? '').replace(/\D/g, '')
  return d.length === 10 ? d : null
}

/** @param {string|null|undefined} bbl */
export function splitBBL(bbl) {
  if (!bbl || bbl.length !== 10) return null
  return {
    borough: BOROUGH_BY_CODE[/** @type {keyof typeof BOROUGH_BY_CODE} */ (Number(bbl[0]))] ?? null,
    block: String(Number(bbl.slice(1, 6))),
    lot: String(Number(bbl.slice(6))),
  }
}

/**
 * Money that arrives as "$1,250,000.00", "1.25M", 1250000, or junk.
 * @param {unknown} v
 * @returns {number|null}
 */
export function normMoney(v) {
  if (v == null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v).trim().replace(/[$,\s]/g, '')
  const m = s.match(/^(-?[0-9]*\.?[0-9]+)\s*([kmb])?$/i)
  if (!m) return null
  const n = Number(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2]?.toLowerCase() ?? ''] ?? 1)
  return Number.isFinite(n) ? n : null
}

/** @param {unknown} v @returns {string|null} 5-digit ZIP */
export function normZip(v) {
  const m = String(v ?? '').match(/\b(\d{5})\b/)
  return m ? m[1] : null
}

/** @param {unknown} v @returns {boolean|null} tri-state: true / false / unknown */
export function normBool(v) {
  if (v == null || v === '') return null
  const s = String(v).trim().toLowerCase()
  if (['y', 'yes', 't', 'true', '1'].includes(s)) return true
  if (['n', 'no', 'f', 'false', '0'].includes(s)) return false
  return null
}

/**
 * Deterministic 32-bit hash - used for stable ids and for reproducible jitter
 * when a record can only be placed at a centroid.
 * @param {string} s
 */
export function hash32(s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * RFC4180-ish CSV/TSV parser. Handles quotes, embedded commas/newlines, CRLF, BOM.
 * ponytail: hand-rolled instead of a csv dep - 30 lines, and the pipeline is the only caller.
 * @param {string} text
 * @param {string} [delimiter] inferred from the header row when omitted
 * @returns {{headers: string[], rows: string[][]}}
 */
export function parseDelimited(text, delimiter) {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const head = src.split('\n', 1)[0]
  const d = delimiter ?? (head.split('\t').length > head.split(',').length ? '\t' : ',')
  /** @type {string[][]} */ const rows = []
  /** @type {string[]} */ let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++ } else quoted = false
      } else field += c
    } else if (c === '"') quoted = true
    else if (c === d) { row.push(field); field = '' }
    else if (c === '\n') { row.push(field); field = ''; rows.push(row); row = [] }
    else if (c !== '\r') field += c
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row) }
  const headers = (rows.shift() ?? []).map((h) => h.trim())
  return { headers, rows: rows.filter((r) => r.some((v) => v !== '')) }
}

/**
 * @param {(string|number|null|undefined)[]} values
 * @returns {string} one CSV line, quoted where needed
 */
export function toCsvRow(values) {
  return values
    .map((v) => {
      const s = v == null ? '' : String(v)
      return /["\n,]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    })
    .join(',')
}
