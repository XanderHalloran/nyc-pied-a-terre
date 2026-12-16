import { useMemo, useState } from 'react'
import type { Row } from '../../types'
import { POLICY, money, taxTotals } from '../../lib/data'
import { BOOKMARKS, type Filters } from '../../state'

/** Days until the earlier of the two exemption deadlines — the only clock that matters here. */
export function nextDeadline() {
  const dl = [...POLICY.deadlines].sort((a, b) => a.date.localeCompare(b.date))[0]
  const due = new Date(dl.date + 'T12:00:00')
  return { dl, due, days: Math.ceil((due.getTime() - Date.now()) / 86_400_000) }
}

// Ordered by what is still open: the exemption window closed on 13 October 2026, so the Tax
// Commission leads and the DOF page is for billing and the narrow corrected-bill window.
const OFFICIAL = [
  {
    href: 'https://www.nyc.gov/site/taxcommission/forms/surcharge-appeal.page',
    label: 'Challenge the value or a denied exemption',
    note: `NYC Tax Commission, form ${POLICY.appeals.form}, by 1 March 2027 (condos, co-ops) or 15 March (houses)`,
  },
  {
    href: 'https://www.nyc.gov/site/finance/property/non-primary-residence-surcharge.page',
    label: 'DOF surcharge page',
    note: 'billing, determinations, and the rules for 2026-27',
  },
  {
    href: 'https://www.nyc.gov/site/finance/property/property-surcharge-eligiblity-tool.page',
    label: 'DOF eligibility guide',
    note: 'who qualifies for an exemption, and with what documents',
  },
]

// Only until the narrow corrected-bill window shuts; after that it would be one more dead link.
if (new Date(POLICY.corrected_bill_window.date + 'T23:59:59').getTime() > Date.now())
  OFFICIAL.push(
    {
      href: POLICY.corrected_bill_window.source_url,
      label: 'Sent a corrected bill on 1 December?',
      note: 'DOF e-filing for homes and condos: apply or reapply for an exemption until 4 January 2027',
    },
    {
      href: POLICY.corrected_bill_window.coop_url,
      label: 'A co-op shareholder with a corrected bill?',
      note: 'DOF’s co-op e-filing: apply or reapply until 4 January 2027',
    },
  )

const day = (iso: string, year = true) =>
  new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(year ? { year: 'numeric' } : {}) })

interface Props {
  rows: Row[]
  onSearch: (q: string) => void
  onPick: (f: Partial<Filters>) => void
  onAbout: () => void
}

/**
 * The front door. A visitor arrives with a question, not a query — so a bare visit gets one
 * search box and two findings, and the 45-control workspace waits until they have asked for it.
 */
export default function Landing({ rows, onSearch, onPick, onAbout }: Props) {
  const [q, setQ] = useState('')
  const t = useMemo(() => taxTotals(rows), [rows])
  const { dl, days } = nextDeadline()
  const entries = BOOKMARKS.filter((b) => b.simple).slice(0, 3)
  // DOF's actual first bills against the roll priced as if nobody were exempt. Until November this
  // compared the gross with the city's ~$500M estimate; real billing now answers the question.
  const billed = POLICY.tax_model.billed
  const ratio = Math.max(2, Math.round(t.surcharge / billed.amount))

  return (
    <main className="landing">
      <div className="landing-in">
        {/* Deliberately not .mono — tabular figures give the thousands comma a full character
            width, and "31 , 541" at 28px reads as a typo. */}
        <h1 className="display">
          {t.charged.toLocaleString()} New York homes are valued over the city’s pied‑à‑terre lines.
        </h1>
        <p className="lede">
          The Department of Finance published its roll on 24 July 2026, with the value each home is charged against.{' '}
          {days > 0
            ? <>Owners have <strong>{days} days</strong> left to claim an exemption ({dl.label.toLowerCase()} close first).</>
            : <>
                Owners had until {day(dl.date)} to show a home is someone’s main residence. About{' '}
                {billed.exempted.toLocaleString()} were exempted and roughly {(Math.round(billed.properties / 100) * 100).toLocaleString()} properties
                were billed, on the bill due <strong>{day(POLICY.bills.due)}</strong>. What remains is a challenge at the NYC Tax
                Commission, by {day(POLICY.appeals.deadlines.find((d) => d.tax_class === '2')!.date, false)} for condos and co-ops or{' '}
                {day(POLICY.appeals.deadlines.find((d) => d.tax_class === '1')!.date)} for houses.
              </>}
        </p>

        <form
          onSubmit={(e) => { e.preventDefault(); onSearch(q) }}
        >
          <input
            type="search"
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search your address, e.g. 205 East 22 Street"
            aria-label="Search the roll by address"
          />
          <button type="submit" className="primary">Check an address</button>
        </form>
        <div className="hint">
          <span>Condominium and co-op apartments are listed individually, and so are co-op buildings. Not finding an address is the good outcome.</span>
          {/* The other half of the audience has no address in mind — give them the door, not a hint. */}
          <button onClick={() => onPick({})}>No address in mind? Explore the map →</button>
        </div>

        <h2>Or start from a finding</h2>
        <div className="entries">
          {entries.map((b) => (
            <button key={b.label} onClick={() => onPick(b.filters)}>
              <b>{b.label}</b>
              <span>{b.note}</span>
            </button>
          ))}
        </div>

        <div className="finding">
          <h3>About {ratio - 1} of every {ratio} dollars on this roll were exempted away</h3>
          <p>
            Priced as though nobody is exempt, the roll is worth <strong className="mono">{money(t.surcharge)}</strong> a
            year. DOF’s bills, as corrected, came to about <span className="mono">{money(billed.amount)}</span> across{' '}
            {billed.properties.toLocaleString()} properties ({billed.status}), close to the city’s own estimate of{' '}
            <span className="mono">{money(POLICY.tax_model.expected_revenue)}</span>. The gap is the exemptions. Public data
            cannot show who lives where, so no one can name which dollars they are.
          </p>
          <button className="link" onClick={onAbout}>How that figure is built →</button>
        </div>

        <div className="finding">
          <h3>{t.cliffN.toLocaleString()} properties sit just above a rate cliff</h3>
          <p>
            The rate is a flat percentage of the <em>full</em> value, not of the amount above a line, so every band edge
            is a cliff. These properties are within 10% of one, with <strong className="mono">{money(t.cliffAtStake)}</strong>{' '}
            a year between them riding on a revaluation. The tightest is over its line by a few hundred dollars.
          </p>
          <button className="link" onClick={() => onPick({ onlyCliff: true })}>
            Show those {t.cliffN.toLocaleString()} properties →
          </button>
        </div>

        <div className="landing-foot">
          <h2>If you already know you are listed</h2>
          <div className="stack" style={{ gap: 6, marginBottom: 18 }}>
            {OFFICIAL.map((l) => (
              <a key={l.href} className="official" href={l.href} target="_blank" rel="noreferrer">
                <b>{l.label} ↗</b>
                <span>{l.note}</span>
              </a>
            ))}
          </div>
          <p className="small muted" style={{ lineHeight: 1.6 }}>
            DOF states the roll “includes, but is not limited to, those properties that may be subject to the surcharge”.
            Liability turns on primary residence, which no public record establishes, so nothing here is a
            determination that a surcharge is owed, and none of it is tax advice.{' '}
            <button className="link" onClick={onAbout}>Methodology, sources and limits</button>
          </p>
        </div>
      </div>
    </main>
  )
}
