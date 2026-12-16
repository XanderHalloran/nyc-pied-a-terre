// Downloads THE LIST — the NYC Department of Finance supplemental market value roll published
// 2026-07-24 for the Non-Primary Residence Property Surcharge — and prepares it for the pipeline.
//
//   npm run fetch                use the cached download if present
//   npm run fetch -- --refresh   re-download from nyc.gov
//
// Sources:
//   nyc.gov/npsurcharge                                    the surcharge rules, rates and exemption process
//   .../pdf/rolling_sales/supplemental_roll_TC1_2027.zip   tax class 1 (one- to three-family homes)
//   .../tar/supplemental_roll_tc2_2027.zip                 tax class 2 (condominium and cooperative)
//   64uk-42ks (PLUTO)                                      coordinates, floors, units, historic district
//
// DOF has re-issued both files since 24 July without changing a single value. The class 1 file at
// the original tar/ address was replaced on 2026-07-31 by a 6-column Excel round-trip with no FMV
// or TAX_CLASS; the complete file has been at the pdf/rolling_sales address DOF's Property
// Assessments page links since 2026-08-09 (identical apart from one owner name redacted to
// "UNAVAILABLE OWNER"). Class 2 was re-exported on 2026-12-08 with a different CSV writer: same
// values, but APTNO is never quoted, so "7B,E" spills into the next column. Both are why readRoll
// refuses a file without the columns it needs and repairs or rejects a row of the wrong width.
// nyc.gov paths are case-sensitive.
//
// The rolls contain EVERY class 1 and class 2 property, not just the affected ones — DOF's page
// says the roll "includes, but is not limited to, those properties that may be subject to the
// surcharge". This script keeps the rows that meet the published value criteria.

import { writeFileSync, mkdirSync, existsSync, createReadStream, statSync, readdirSync, rmSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { execFileSync } from 'node:child_process'

const argv = process.argv.slice(2)
const DL = 'data/raw/_dl'
const YEAR = '2027'
const ROLLS = [
  { label: 'tc1', url: `https://www.nyc.gov/assets/finance/downloads/pdf/rolling_sales/supplemental_roll_TC1_${YEAR}.zip` },
  { label: 'tc2', url: `https://www.nyc.gov/assets/finance/downloads/tar/supplemental_roll_tc2_${YEAR}.zip` },
]
const UA = 'Mozilla/5.0 (compatible; the-list/1.0; +https://thelist.traqqit.com)'
// What readRoll needs. A file without these is a different file, whatever it is called.
const REQUIRED = ['PARID', 'BORO', 'BLOCK', 'LOT', 'RECTYPE', 'TAX_CLASS', 'BLDG_CLASS', 'OWNER', 'APTNO', 'FMV']

// Published criteria — nyc.gov/npsurcharge, tax years 2026-27 and 2027-28.
const HOME_MIN = 5_000_000   // Tax Law § 1350: "equal to or greater than five million dollars"
const UNIT_MIN = 1_000_000   // "$1 million or more"

mkdirSync(DL, { recursive: true })

async function download(/** @type {string} */ url, /** @type {string} */ name) {
  const path = `${DL}/${name}`
  if (existsSync(path) && !argv.includes('--refresh')) {
    console.log(`  ${name} — cached (${(statSync(path).size / 1e6).toFixed(1)} MB)`)
    return path
  }
  console.log(`  ${name} — downloading ${url}`)
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(600_000) })
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`)
  writeFileSync(path, Buffer.from(await res.arrayBuffer()))
  console.log(`    ${(statSync(path).size / 1e6).toFixed(1)} MB, Last-Modified ${res.headers.get('last-modified') ?? 'unknown'}`)
  return path
}

/** The roll CSV for a tax class, matched case-insensitively: DOF renamed the TC2 entry to upper case. */
const rollCsvs = (/** @type {string} */ label) =>
  readdirSync(DL).filter((f) => f.toLowerCase() === `supplemental_roll_${label}_${YEAR}.csv`)

/** ponytail: shell out to the platform's unzip rather than hand-roll a ZIP reader. */
function unzip(/** @type {string} */ zip, /** @type {string} */ label) {
  // Clear the old CSV first, so a renamed entry can never leave a stale copy to be read instead.
  for (const f of rollCsvs(label)) rmSync(`${DL}/${f}`)
  if (process.platform === 'win32')
    execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${DL}' -Force`], { stdio: 'ignore' })
  else execFileSync('unzip', ['-o', '-q', zip, '-d', DL], { stdio: 'ignore' })
}

/** RFC4180-aware line splitter — OWNER contains commas inside quotes. */
function splitCsv(/** @type {string} */ line) {
  const out = []
  let cur = '', q = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++ } else q = !q }
    else if (c === ',' && !q) { out.push(cur); cur = '' }
    else cur += c
  }
  out.push(cur)
  return out
}

/**
 * DOF's itemised co-op units (RECTYPE U), counted per parcel over the WHOLE roll — including the
 * units under the line, which are filtered out of the property list below.
 * @type {Map<string, {listed: number, over: number}>}
 */
const unitsByParcel = new Map()

/**
 * Homes valued at exactly $5,000,000. The statute says "equal to or greater than", but the first
 * build used DOF's "more than $5 million" sentence and left them out. They are appended after every
 * other row rather than kept in file order, because record ids are positional (file#row) and
 * inserting two rows would move every shared ?sel= link after them.
 * ponytail: append-only; once ids are stable (bbl|unit|address), drop this and filter with >= in place.
 * @type {any[]}
 */
const boundaryHomes = []

/** Stream a roll, keeping rows that meet the published criteria. */
async function readRoll(/** @type {string} */ file, /** @type {string} */ label) {
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity })
  /** @type {string[]} */ let header = []
  /** @type {any[]} */ const kept = []
  let total = 0, repaired = 0, iApt = -1
  for await (const line of rl) {
    if (!header.length) {
      header = splitCsv(line).map((h) => h.trim())
      const missing = REQUIRED.filter((k) => !header.includes(k))
      // The tar/ TC1 that DOF swapped in on 2026-07-31 had no FMV or TAX_CLASS: without this check
      // every home on it failed the value test and vanished without an error.
      if (missing.length) throw new Error(`${label}: ${file} has no ${missing.join(', ')} column. DOF has changed the file; compare it with the layout before using it.`)
      iApt = header.indexOf('APTNO')
      continue
    }
    if (!line.trim()) continue
    total++
    let p = splitCsv(line)
    if (p.length === header.length + 1) {
      // DOF's 2026-12-08 TC2 quotes OWNER and STREET_NAME but never APTNO, so an apartment number
      // with a comma in it ("7B,E") spills one column right and FMV reads as the condo number.
      p = [...p.slice(0, iApt), `${p[iApt]},${p[iApt + 1]}`, ...p.slice(iApt + 2)]
      repaired++
    } else if (p.length !== header.length) {
      throw new Error(`${label}: data row ${total} (PARID ${p[0]}) has ${p.length} fields; the header has ${header.length}`)
    }
    const g = (/** @type {string} */ k) => p[header.indexOf(k)]?.trim() ?? ''
    const fmv = Number(g('FMV') || 0)
    const rectype = g('RECTYPE')
    if (rectype === 'U') {
      const parid = g('PARID').padStart(10, '0')
      const u = unitsByParcel.get(parid) ?? { listed: 0, over: 0 }
      u.listed++
      if (fmv >= UNIT_MIN) u.over++
      unitsByParcel.set(parid, u)
    }
    const taxClass = g('TAX_CLASS')
    const isHome = taxClass.startsWith('1')
    if (!(isHome ? fmv >= HOME_MIN : fmv >= UNIT_MIN)) continue

    const houseLo = g('HOUSENUM_LO'), houseHi = g('HOUSENUM_HI')
    const house = houseHi && houseHi !== houseLo ? `${houseLo}-${houseHi}` : houseLo
    ;(isHome && fmv === HOME_MIN ? boundaryHomes : kept).push({
      bbl: g('PARID').padStart(10, '0'),
      borough: g('BORO'),
      block: g('BLOCK'),
      lot: g('LOT'),
      address: [house, g('STREET_NAME')].filter(Boolean).join(' '),
      unit: g('APTNO') && g('APTNO') !== 'RES' ? g('APTNO') : '',
      zip: g('ZIP_CODE'),
      tax_class: taxClass,
      building_class: g('BLDG_CLASS'),
      owner_name: g('OWNER'),
      market_value: fmv,
      rectype,
      coop_number: g('COOP_NUM'),
      condo_number: g('CONDO_NUMBER'),
      on_published_list: 'Y',
      roll: label,
    })
  }
  console.log(`  ${label}: ${total.toLocaleString()} rows → ${kept.length.toLocaleString()} meet the published criteria` +
    (repaired ? ` (${repaired} row${repaired === 1 ? '' : 's'} with an unquoted comma in APTNO repaired)` : ''))
  if (!kept.length) throw new Error(`${label}: no row meets the published criteria, so this is not the roll it should be`)
  return kept
}

// ------------------------------------------------------------------ 1. the roll
console.log(`DOF supplemental market value roll FY${YEAR} — nyc.gov/npsurcharge`)
for (const { label, url } of ROLLS) {
  const path = await download(url, `supplemental_roll_${label}_${YEAR}.zip`)
  if (!rollCsvs(label).length || argv.includes('--refresh')) unzip(path, label)
}
/** @param {string} label */
const csvFor = (label) => {
  const found = rollCsvs(label)
  if (found.length !== 1) throw new Error(`${label}: expected one roll CSV in ${DL}, found ${found.length}`)
  return `${DL}/${found[0]}`
}

const records = [
  ...(await readRoll(csvFor('tc1'), 'tc1')),
  ...(await readRoll(csvFor('tc2'), 'tc2')),
  ...boundaryHomes,
]
if (boundaryHomes.length) console.log(`  + ${boundaryHomes.length} homes at exactly $5,000,000, appended so existing ids keep their rows`)
console.log(`  ${records.length.toLocaleString()} properties on the list`)

// ------------------------------------------------------- 2. coordinates + context
// PLUTO is keyed by tax lot. Condo UNIT lots (…1001+) are not in PLUTO — it carries the condo
// BILLING lot instead — so index by borough+block too. Every unit of a condo sits in a building
// on its block, so a block-level point is the honest position for it.
console.log('PLUTO coordinates and building facts (64uk-42ks)…')
const boros = [...new Set(records.map((r) => r.borough))].sort()
/** @type {Map<string, any>} */ const byBbl = new Map()
/** @type {Map<string, any>} */ const byBlock = new Map()
const num = (/** @type {any} */ v) => { const x = Number(v); return Number.isFinite(x) ? x : 0 }

for (const b of boros) {
  for (let offset = 0; ; offset += 50_000) {
    const qs = new URLSearchParams({
      $select: 'bbl,block,latitude,longitude,yearbuilt,numfloors,unitsres,histdist,zonedist1,council',
      $where: `borocode='${b}' AND latitude IS NOT NULL`,
      $order: 'bbl', $limit: '50000', $offset: String(offset),
    })
    const res = await fetch(`https://data.cityofnewyork.us/resource/64uk-42ks.json?${qs}`, { signal: AbortSignal.timeout(180_000) })
    if (!res.ok) throw new Error(`PLUTO HTTP ${res.status}`)
    /** @type {any[]} */ const rows = await res.json()
    for (const p of rows) {
      byBbl.set(String(Math.round(Number(p.bbl))).padStart(10, '0'), p)
      const bk = `${b}:${num(p.block)}`
      const cur = byBlock.get(bk)
      // the block's largest residential building is the best stand-in for an unmapped unit lot
      if (!cur || num(p.unitsres) > num(cur.unitsres)) byBlock.set(bk, p)
    }
    if (rows.length < 50_000) break
  }
  console.log(`  boro ${b}: ${byBbl.size.toLocaleString()} lots indexed`)
}

// DOF building classes for co-op buildings: C6/C8 walk-up, D0/D4 elevator, and the under-11-unit
// classes CC (walk-up) and DC (elevator). Missing CC/DC once charged two whole co-ops as one condo each.
const COOP_CLASSES = new Set(['C6', 'C8', 'D0', 'D4', 'CC', 'DC'])

let exact = 0, block = 0, none = 0, coopBuildings = 0, coopNoCount = 0
for (const r of records) {
  const hit = byBbl.get(r.bbl)
  const geo = hit ?? byBlock.get(`${r.borough}:${Number(r.block)}`) ?? null
  if (hit) exact++
  else if (geo) block++
  else none++

  // RECTYPE is DOF's own answer to "building or apartment?": 1 is the parcel, U is one co-op
  // apartment (DOF's layout file). The law makes DOF list every co-op property AND "each individual
  // unit in a co-op property in which at least one unit may be subject to the surcharge" (DOF
  // Property Assessments page, 19 RCNY § 62-07). So a co-op PARCEL row is never itself the thing
  // charged: the threshold and rate band apply per unit, and DOF has already itemised the units that
  // might owe it, as RECTYPE U rows. A co-op parcel with no U rows is one where DOF found no
  // apartment that may be subject.
  //
  // This used to test the building value divided by the apartment count, and to read any APTNO as
  // an apartment. Against DOF's own rows that charged 989 co-op parcels whose row happens to carry
  // an APTNO ("3W", "8") as single apartments worth the whole building, charged 334 class-R9 lots
  // (a co-op inside a condominium) as one condo each, charged 486 more on the average apartment (290
  // of them a second time alongside DOF's own unit rows) and 3 small CC/DC co-ops as condos: 1,812
  // parcel rows, $1.18B of a $2.90B gross.
  // Each PARID has exactly one RECTYPE 1 row, so clearing a parent's APTNO cannot merge two parcels.
  const isCoopParent = r.rectype === '1' && (COOP_CLASSES.has(r.building_class) || r.building_class === 'R9' || unitsByParcel.has(r.bbl))
  if (isCoopParent) {
    const u = unitsByParcel.get(r.bbl)
    r.coop_parent = 'Y'
    r.property_type = 'coop'
    r.dof_units_listed = u?.listed ?? 0
    r.dof_units_over = u?.over ?? 0
    if (r.unit) { r.parcel_aptno = r.unit; r.unit = '' } // an APTNO on a parcel row is not an apartment
    r.building_market_value = r.market_value
    // Exact lot only: a block fallback's unit count belongs to some other building. Ingest replaces
    // this with DOF's own coop_apts where the assessment roll has it.
    const apts = hit ? num(hit.unitsres) : 0
    if (apts > 1) {
      r.apartments = apts
      r.market_value = Math.round(r.market_value / apts) // the average apartment: context, never charged
      coopBuildings++
    } else {
      r.apartments = null
      r.market_value = null
      coopNoCount++
    }
  } else if (r.rectype === 'U') {
    r.property_type = 'coop' // a co-op apartment, including those inside an R9 or CC parcel
  }

  Object.assign(r, {
    lat: geo ? Number(geo.latitude) : null,
    lon: geo ? Number(geo.longitude) : null,
    geo_precision: hit ? 'lot' : geo ? 'block' : null,
    year_built: num(geo?.yearbuilt) || null,
    floors: num(geo?.numfloors) || null,
    residential_units: num(geo?.unitsres) || null,
    historic_district: geo?.histdist || null,
    zoning: geo?.zonedist1 || null,
    council_district: geo?.council || null,
  })
}

const out = `data/raw/nyc-nps-supplemental-roll-fy${YEAR}.json`
writeFileSync(out, JSON.stringify(records))
console.log(`\n${out}`)
console.log(`  ${records.length.toLocaleString()} properties`)
console.log(`  coordinates: ${exact.toLocaleString()} exact lot · ${block.toLocaleString()} block-level · ${none.toLocaleString()} none`)
console.log(`  co-op parcels: ${(coopBuildings + coopNoCount).toLocaleString()} (never charged themselves) · ` +
  `${records.filter((r) => r.rectype === 'U').length.toLocaleString()} DOF-itemised apartments at or over the line · ` +
  `${coopNoCount.toLocaleString()} parcels without a PLUTO apartment count (ingest fills them from DOF)`)
console.log('next: npm run ingest')
