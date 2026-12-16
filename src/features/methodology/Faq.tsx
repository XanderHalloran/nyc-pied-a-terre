import type { Row } from '../../types'
import { POLICY, money, homesOnRow } from '../../lib/data'

/**
 * Questions people have actually asked, in the words they asked them.
 *
 * Not a rewrite of the methodology — that document answers "how was this computed", which is a
 * different question from "why is my building on here" and "where is my name". Every answer that
 * quotes a number computes it from the loaded rows, so the FAQ cannot drift from the dataset the
 * way hand-written copy does.
 */
export default function Faq({ rows }: { rows: Row[] }) {
  const coopParents = rows.filter((r) => r.coop_parent)
  const coopParentsClear = coopParents.filter((r) => !(r.dof_units_over ?? 0)).length
  const coopUnitsCharged = rows.filter((r) => r.rectype === 'U' && (r.tax.surcharge ?? 0) > 0)
  const coopBuildingsCharged = new Set(coopUnitsCharged.map((r) => r.bbl)).size
  const charged = rows.filter((r) => (r.tax.surcharge ?? 0) > 0)
  const chargedHomes = charged.reduce((a, r) => a + homesOnRow(r), 0)
  const withOwner = rows.filter((r) => r.owner_name).length
  const withListing = rows.filter((r) => r.listing_id).length
  const day = (iso: string) => new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
  const billed = POLICY.tax_model.billed
  const exemptionClosed = day(POLICY.deadlines[0].date)
  const appealBy = (cls: string) => day(POLICY.appeals.deadlines.find((d) => d.tax_class === cls)!.date)

  const QA: { q: string; a: React.ReactNode }[] = [
    {
      q: 'I found my property. Do I owe this?',
      a: <>
        Not necessarily, and most likely not if you live there. Being over the value line means the surcharge could
        apply, not that it was billed: DOF wrote to about {billed.noticed.toLocaleString()} owners, said in mid-November it
        had granted at least {billed.exempted.toLocaleString()} exemptions, and billed roughly{' '}
        {(Math.round(billed.properties / 100) * 100).toLocaleString()} properties. DOF’s exemption window for 2026-27 closed on {exemptionClosed}. If a property owes the
        surcharge, it is on the bill due <strong>{day(POLICY.bills.due)}</strong>, and DOF says to pay by then even while
        challenging it. If an exemption was denied or the window was missed, the NYC Tax Commission can still review
        residency together with the value (form {POLICY.appeals.form}, by {appealBy('2')} for condos and co-ops,{' '}
        {appealBy('1')} for houses).
        {new Date(POLICY.corrected_bill_window.date + 'T23:59:59').getTime() > Date.now() &&
          <> And if DOF wrote to you on 1 December about a corrected bill, you can still apply for an exemption until{' '}
          {day(POLICY.corrected_bill_window.date)}.</>}
      </>,
    },
    {
      q: 'I heard the tax was challenged in court. Is it still happening?',
      a: <>
        Yes. DOF extended the exemption deadline three times, finally to {exemptionClosed}, and that window has
        closed. A Staten Island judge ordered the city to redo the rollout in September, but the order was stayed
        on appeal, and on 4 November 2026 the Appellate Division reversed it and dismissed the case because the
        homeowners lacked standing. That ruling did not decide whether the tax itself is valid. Two constitutional
        challenges against New York State (<em>Ross</em> and <em>Friedman</em>) were argued in Suffolk County on
        1 December, where the challengers asked the judge to block the tax; no ruling had been reported by mid-December,
        and the U.S. Justice Department filed a statement backing the challengers. Bills are still due{' '}
        {day(POLICY.bills.due)}. Check{' '}
        <a href="https://www.nyc.gov/site/finance/property/non-primary-residence-surcharge.page" target="_blank" rel="noreferrer">
          nyc.gov/npsurcharge
        </a>{' '}
        for anything newer.
      </>,
    },
    {
      q: 'Is this permanent? What happens after 2027-28?',
      a: <>
        Not in this form. The $1M line for condos and co-ops and the current rates cover tax years 2026-27 and
        2027-28. {POLICY.phases_note} For 2027-28 itself: {POLICY.next_tax_year.note}
      </>,
    },
    {
      q: 'I see my address but not my name. Does the city’s version show my name?',
      a: <>
        Yes, for most properties, and so does this one — it is folded away rather than missing. Open the
        property, expand <em>“Show the full record”</em>, and <strong>Owner</strong> is the last line under
        “Exemption &amp; contestability”. (Turning on <em>Full data</em> shows it without the extra click, and
        you can type your name straight into the search box.) It is DOF's own owner column, copied verbatim:{' '}
        {withOwner.toLocaleString()} of {rows.length.toLocaleString()} records carry one. If yours is blank you are
        probably a co-op shareholder: DOF lists your apartment’s value but never a shareholder’s name, and the
        building’s own row names the cooperative corporation.
      </>,
    },
    {
      q: 'Why is my co-op building on the list when my apartment is nowhere near $1M?',
      a: <>
        Because DOF lists every co-op building on the roll, as one row for the whole parcel: a large number that is
        the building, not your apartment. The threshold and the rate apply <strong>per apartment</strong>, and DOF
        separately lists, one by one, each apartment that may be subject, with its own value. So a building row is
        never charged here. Of the {coopParents.length.toLocaleString()} co-op buildings here worth $1M or more as a
        whole, {coopParentsClear.toLocaleString()} have no apartment DOF valued at $1M or more; the{' '}
        {coopUnitsCharged.length.toLocaleString()} apartments that are over the line sit in{' '}
        {coopBuildingsCharged.toLocaleString()} co-op tax lots. DOF bills the surcharge to the co-op corporation, and the
        law requires the corporation to collect each apartment’s surcharge from that apartment’s shareholder. A listed
        building is not a billed shareholder.
      </>,
    },
    {
      q: 'The “pays now” figure doesn’t match my actual tax bill.',
      a: <>
        It is DOF's own billable taxable value for your lot × the class tax rate, not an estimate — but two
        things move it. The class rates are {POLICY.tax_model.existing.fiscal_year} and the City Council resets them every year, and any
        exemption or abatement granted after the FY2027 roll is not in it. For a co-op building row, the
        building's tax is divided by its apartment count to show an average apartment, which will not match
        one shareholder's maintenance statement. If it is off by a large multiple rather than a
        little, that is worth telling us about.
      </>,
    },
    {
      q: 'How can one dollar of value cost $50,000?',
      a: <>
        Because the published rate is a flat percentage of the <strong>full</strong> market value for the band
        the property lands in, not a marginal rate on the amount above a line. A condo valued at $2,999,999
        pays 4% of the whole value; at $3,000,001 it pays 5.25% of the whole value. Every band edge is a cliff,
        and this site flags the properties sitting just above one, because that is where a value appeal is
        worth the most.
      </>,
    },
    {
      q: 'The StreetEasy link shows a rental, or a different apartment.',
      a: <>
        Both happen, and both are worth reading rather than dismissing. {withListing.toLocaleString()} records
        link to a real listing page via StreetEasy's own address index; the rest fall back to a search. Where
        only the street address matched, the link is the most recent listing at that address, which in a condo
        is a neighbour — useful as a comparable, not as your asking price. The wording under each link says
        which kind of match it is. And if the listing is a <em>rental</em>, that is not a problem with the
        link: a tenant using the property as their primary residence is one of the{' '}
        {POLICY.exemptions.length} exemption routes.
      </>,
    },
    {
      q: 'Is the value DOF put on my property even right? It looks low.',
      a: <>
        For a condo or co-op it will look low against what your neighbours sell for, and that is the law
        working as written rather than a mistake: state law makes DOF value them from comparable{' '}
        <em>rental</em> income, not sale prices. The gap is real but it is not evidence of an error — 1–3
        family homes, which are valued toward sale value, sit near 1× on the same comparison. Where the value
        genuinely looks wrong, the value is appealable separately from the residency question, and the
        property page links both routes.
      </>,
    },
    {
      q: 'Where do these numbers come from, and who made this?',
      a: <>
        Every property here is from DOF's published supplemental market value roll, and every rate is from
        DOF's published table. Nothing is scraped and nothing is inferred about who lives anywhere — where a
        fact is missing it says unknown. The whole citywide picture, including what the roll would raise if
        nobody were exempt ({money(charged.reduce((a, r) => a + (r.tax.surcharge ?? 0) * homesOnRow(r), 0))} a
        year across {chargedHomes.toLocaleString()} homes, against about {money(billed.amount)} DOF actually billed)
        is in the end-to-end view, with its assumptions listed. This is not a city site and not legal advice.
      </>,
    },
  ]

  return (
    <>
      <h3 id="faq">Questions people keep asking</h3>
      <div className="faq">
        {QA.map((x) => (
          // A native disclosure: no state, no library, keyboard and find-in-page work by default.
          <details key={x.q}>
            <summary>{x.q}</summary>
            <div className="prose small">{x.a}</div>
          </details>
        ))}
      </div>
      <p className="small dim" style={{ marginTop: 2 }}>
        {coopParents.length.toLocaleString()} rows on this roll are whole co-op buildings rather than single homes,
        which is behind more of the confusion above than anything else.
      </p>
    </>
  )
}
