import { useMemo, useState } from 'react'
import type { Row } from '../../types'
import { coopLeaderboard, money, moneyFull, download, stamp, type CoopRank } from '../../lib/data'
import { toCsvRow } from '../../lib/normalize.mjs'

type Key = 'buildingSurcharge' | 'unitsCharged' | 'avgSurcharge' | 'topSurcharge' | 'value'

const COLS: { k: Key; label: string; title?: string }[] = [
  { k: 'buildingSurcharge', label: 'Building / yr', title: 'Summed over the apartments DOF itemised at or over $1M: what DOF would bill the co-op corporation if nobody were exempt' },
  { k: 'unitsCharged', label: 'Apartments charged', title: 'Itemised apartments at or over $1M, of all the apartments DOF itemised in the building' },
  { k: 'avgSurcharge', label: 'Per charged apartment', title: 'The building figure divided by the apartments charged' },
  { k: 'topSurcharge', label: 'Highest apartment' },
  { k: 'value', label: 'DOF value (building)' },
]

const val = (c: CoopRank, k: Key) => (k === 'value' ? c.buildingValue ?? 0 : c[k])

export default function CoopLeaderboard({ rows, all, onOpen }: { rows: Row[]; all: Row[]; onOpen: (id: string) => void }) {
  const [sort, setSort] = useState<{ k: Key; dir: 1 | -1 }>({ k: 'buildingSurcharge', dir: -1 })
  const [maxApts, setMaxApts] = useState<number | null>(null)

  const { ranked } = useMemo(() => coopLeaderboard(rows, all), [rows, all])
  const list = useMemo(() => {
    const l = maxApts ? ranked.filter((c) => c.apartments != null && c.apartments <= maxApts) : ranked
    return [...l].sort((a, b) => (val(a, sort.k) - val(b, sort.k)) * sort.dir)
  }, [ranked, sort, maxApts])

  const totals = useMemo(() => {
    const units = ranked.reduce((a, c) => a + c.unitsCharged, 0)
    const sur = ranked.reduce((a, c) => a + c.buildingSurcharge, 0)
    return { buildings: ranked.length, units, sur, avg: units ? sur / units : 0 }
  }, [ranked])

  function exportCsv() {
    const cols = ['rank', 'address', 'borough', 'bbl', 'apartments_in_building', 'apartments_itemised_by_dof', 'apartments_charged', 'dof_building_value', 'building_surcharge', 'surcharge_per_charged_apartment', 'highest_apartment_surcharge']
    const lines = list.map((c, i) =>
      toCsvRow([
        i + 1, c.row.address, c.row.borough, c.row.bbl, c.apartments, c.unitsListed, c.unitsCharged,
        c.buildingValue, Math.round(c.buildingSurcharge), Math.round(c.avgSurcharge), Math.round(c.topSurcharge),
      ]),
    )
    download(`nyc-coop-buildings-surcharge-${stamp()}.csv`, [toCsvRow(cols), ...lines].join('\n'))
  }

  if (!ranked.length)
    return (
      <div className="loading">
        <div style={{ maxWidth: 460, textAlign: 'center' }} className="muted">
          No co-op building with an itemised apartment at or over $1M matches the current filters.
        </div>
      </div>
    )

  return (
    <>
      <div className="row wrap" style={{ padding: '7px 8px', gap: 10, borderBottom: '1px solid var(--line)' }}>
        <span className="mono small muted">
          <strong>{totals.buildings.toLocaleString()}</strong> co-op buildings · {totals.units.toLocaleString()} apartments charged ·{' '}
          {money(totals.sur)}/yr if nobody is exempt · {moneyFull(totals.avg)} per charged apartment
        </span>
        <div className="grow" />
        <label className="row small" style={{ gap: 5 }}>
          <span className="dim">Small buildings only</span>
          <select
            value={maxApts ?? ''}
            onChange={(e) => setMaxApts(e.target.value ? Number(e.target.value) : null)}
            style={{ width: 'auto' }}
          >
            <option value="">any size</option>
            <option value="10">≤ 10 apartments</option>
            <option value="25">≤ 25 apartments</option>
            <option value="60">≤ 60 apartments</option>
          </select>
        </label>
        <button className="small" onClick={exportCsv}>Export CSV</button>
      </div>

      <div className="small muted" style={{ padding: '6px 9px', borderBottom: '1px solid var(--line)', lineHeight: 1.5 }}>
        Co-op buildings are on DOF’s roll as one row each, but the surcharge applies per apartment, and DOF lists separately each
        apartment that may be subject. This board adds up the listed apartments valued at $1M or more in each co-op tax lot. DOF
        bills the surcharge to the <strong>co-op corporation</strong> for the whole development, and the law requires the
        corporation to collect each apartment’s surcharge from that apartment’s shareholder (Tax Law § 1354(c)). A building with no
        listed apartment over the line owes nothing and is not shown here. Under a filter, a building’s figures cover only the
        apartments in view.
      </div>

      <table className="grid">
        <thead>
          <tr>
            <th className="num" style={{ width: 40 }}>#</th>
            <th>Building</th>
            <th>Borough</th>
            {COLS.map((c) => (
              <th
                key={c.k}
                className="num"
                title={c.title}
                onClick={() => setSort((s) => ({ k: c.k, dir: s.k === c.k ? (-s.dir as 1 | -1) : -1 }))}
                aria-sort={sort.k === c.k ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
              >
                {c.label}
                {sort.k === c.k ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {list.slice(0, 500).map((c, i) => (
            <tr key={c.row.id} tabIndex={0} onClick={() => onOpen(c.row.id)} onKeyDown={(e) => e.key === 'Enter' && onOpen(c.row.id)}>
              <td className="num dim mono">{i + 1}</td>
              <td className="truncate" style={{ maxWidth: 300 }}>
                {c.row.address}
                {c.row.public?.year_built ? <span className="dim small"> · {c.row.public.year_built}</span> : null}
              </td>
              <td className="muted">{c.row.borough ?? '—'}</td>
              <td className="num" style={{ color: 'var(--danger)', fontWeight: 600 }}>{money(c.buildingSurcharge)}</td>
              <td className="num">
                {c.unitsCharged.toLocaleString()}
                <span className="dim small"> of {c.unitsListed.toLocaleString()}</span>
              </td>
              <td className="num muted">{moneyFull(c.avgSurcharge)}</td>
              <td className="num muted">{moneyFull(c.topSurcharge)}</td>
              <td className="num muted">{money(c.buildingValue)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.length > 500 && (
        <div className="pager small muted">Showing the top 500 by current sort. Export the CSV for all {list.length.toLocaleString()}.</div>
      )}
    </>
  )
}
