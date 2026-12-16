// The project's one test file: `npm run check`.
// Covers the logic that would silently produce wrong journalism if it broke — address
// normalisation, source merging, and the policy engine. No framework, no fixtures.

import { strict as assert } from 'node:assert'
import { existsSync, readFileSync } from 'node:fs'
import {
  normBorough, addressKey, addressKeyVariants, unitKey, extractUnit, normBBL, splitBBL,
  normMoney, normZip, normBool, parseDelimited, toCsvRow, hash32, searchTokens, searchHay, matchesSearch,
} from '../src/lib/normalize.mjs'
import { buildRecords, finalise } from '../src/lib/canonical.mjs'
import { POLICY, evaluate, explainFlags, classify, estimateTax, explainTax, onCliff, deadlines, typeFromBuildingClass, aggregateBuildings } from '../src/lib/rules.mjs'

let n = 0
const test = (/** @type {string} */ name, /** @type {() => void} */ fn) => {
  try { fn(); n++ }
  catch (e) { console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : e}`); process.exitCode = 1 }
}

// ------------------------------------------------------------------ normalize

test('borough names normalise from every form the city uses', () => {
  assert.equal(normBorough('BK'), 'Brooklyn')
  assert.equal(normBorough(' the bronx '), 'Bronx')
  assert.equal(normBorough('New York'), 'Manhattan')
  assert.equal(normBorough(3), 'Brooklyn')
  assert.equal(normBorough('Hoboken'), null)
})

test('address keys collapse units and abbreviations, but not boroughs', () => {
  assert.equal(addressKey('740 Park Ave, Apt 12B', 'MN'), addressKey('740 PARK AVENUE #12b', 'Manhattan'))
  assert.equal(addressKey('15 Central Park West Unit 20A'), addressKey('15 Central Park W. Apt 3'))
  assert.equal(addressKey('101 Fifth Avenue'), addressKey('101 5th Ave'))
  assert.notEqual(addressKey('740 Park Ave', 'Manhattan'), addressKey('740 Park Ave', 'Brooklyn'))
})

// The StreetEasy crosswalk joins on address alone, so these two decide whether a property gets the
// right listing, the wrong one, or none. A range that swallowed a Queens house number would point
// thousands of Queens rows at a Manhattan listing.
test('house-number ranges fall back to the low end, Queens addresses do not', () => {
  assert.deepEqual(addressKeyVariants('148-152 Reade Street'), ['148-152 reade street', '148 reade street'])
  assert.deepEqual(addressKeyVariants('141-01 73 Terrace'), ['141-01 73 terrace']) // counts up: a real house number
  assert.deepEqual(addressKeyVariants('26 Cliff Street'), ['26 cliff street'])
  assert.equal(addressKeyVariants('24-26 Warren St')[1], addressKey('24 Warren Street'))
})

test('apartment designators compare across the formats each source uses', () => {
  assert.equal(unitKey('#4-B'), unitKey('Apt 4b'))
  assert.equal(unitKey('4B'), '4B')
  assert.equal(unitKey('PH809'), unitKey('#ph809'))
  assert.equal(unitKey(''), '')
  assert.notEqual(unitKey('4B'), unitKey('4C'))
})

test('unit designators are extracted, not invented', () => {
  assert.equal(extractUnit('740 Park Ave, Apt 12B'), '12B')
  assert.equal(extractUnit('15 CPW #PH2'), 'PH2')
  assert.equal(extractUnit('123 Main Street'), null)
})

// The search box. People type "Fifth Avenue", "E. 63rd St." or "Apt 4-B"; DOF writes "950 5 Avenue",
// "East 63 Street" and unit "4B". A miss reads as "not on the roll", the good news, so these are the
// phrasings that must find the property, and the near misses that must not.
const found = (/** @type {string} */ q, /** @type {Record<string, string>} */ rec) => matchesSearch(searchHay(rec), searchTokens(q))

test('search finds a DOF address however a person types it', () => {
  const fifth = { address: '950 5 Avenue', unit: '10', borough: 'Manhattan', zip: '10028' }
  for (const q of ['fifth avenue', 'FIFTH AVE', '5 avenue', '950 Fifth Avenue', '950 5th Ave.', '950 5 avenue', '950 Fifth Ave Apt 10',
    '950 Fifth Avenue #10', '950 Fifth Avenue, New York, NY 10028'])
    assert.ok(found(q, fifth), q)
  assert.ok(found('fifth avenue', { address: '950 5th Avenue' }), 'DOF sometimes keeps the suffix')
  assert.ok(found('E. 63rd St.', { address: '350 East 63 Street' }))
  assert.ok(found('350 E 63rd St', { address: '350 East 63 Street' }))
  assert.ok(found('fort washington avenue', { address: '120 Ft Washington Avenue' }))
  assert.ok(found('saint nicholas avenue', { address: '400 St Nicholas Avenue' }))
  assert.ok(found('st. nicholas ave', { address: '400 St Nicholas Avenue' }))
  assert.ok(found("St. Mark's Place", { address: '58 St Marks Place' }))
  assert.ok(found('st marks place', { address: '58 Saint Marks Place' }), 'DOF spells Saint out on some rows')
  assert.ok(found('plaza street west', { address: '11 Plaza St West' }), 'St before a direction is Street')
  assert.ok(found('ocean pkwy', { address: '1000 Ocean Parkway' }))
  assert.ok(found('ocean parkway', { address: '1000 Ocean Pkwy' }))
  assert.ok(found('west washington place', { address: '80 West Washington Plce' }))
  assert.ok(found('442 sixth avenue', { address: '442 Avenue Of The Amer' }))
  assert.ok(found('avenue of the americas', { address: '442 Avenue Of The Amer' }))
  assert.ok(found('73rd terrace', { address: '141-01 73 Terrace' }))
  assert.ok(found('1 Main Street Apt 4-B', { address: '1 Main Street', unit: '4B' }))
  assert.ok(found('ph', { address: '1 Main Street', unit: 'PH2' }), 'PH narrows to penthouses')
  assert.ok(found('100 West 57 Street apt e', { address: '100 West 57 Street', unit: 'E' }))
  assert.ok(found('john w smith', { address: '1 Main Street', owner_name: 'SMITH, JOHN W' }), 'an owner initial still matches')
  assert.ok(found('100 New York Avenue', { address: '100 New York Avenue', borough: 'Brooklyn' }))
  assert.ok(found('190 NY Ave', { address: '190 New York Avenue' }))
  // DOF's address sometimes has no direction: dropped, glued on, or a corner co-op filed under its avenue
  assert.ok(found('21 E 61st St', { address: '21 61ST Street', unit: '7A' }))
  assert.ok(found('401 E 84 St', { address: '401EAST 84 Street', unit: '15B' }))
  assert.ok(found('229 E 7th St', { address: '107-109 Avenue C', owner_name: '229 E 7TH ST HDFC CORP' }))
  // an apartment letter typed after a space, as DOF itself writes some
  assert.ok(found('395 Broadway 15 E', { address: '395 Broadway', unit: '15E' }))
  assert.ok(found('24 Leonard St PH E', { address: '24 Leonard St', unit: 'PH E' }))
  assert.ok(found('100 West 57 Street E 5', { address: '100 West 57 Street', unit: 'E5' }))
  // a name is matched as typed: an initial may stand for a spelled-out middle name
  assert.ok(found('Raymond W Keller', { address: '1 Main Street', owner_name: 'KELLER, RAYMOND WALTER III' }))
  // a house number inside DOF's range, on the same side of the street; spelled out on either side
  assert.ok(found('150 Reade St', { address: '148-152 Reade Street' }))
  assert.ok(found('109 Avenue C', { address: '107-109 Avenue C' }))
  assert.ok(found('One Sutton Place', { address: '1 Sutton Place' }))
  assert.ok(found('1 Gracie Terrace', { address: 'One Gracie Terrace' }))
  // the address an owner is named for: One Fifth Avenue is filed as 4 East 8 Street, and a corner
  // co-op under its avenue, its name often without the street type
  assert.ok(found('One Fifth Avenue', { address: '4 East 8 Street', owner_name: 'ONE FIFTH AVE APT CORP' }))
  assert.ok(found('300 E 74 St', { address: '1408 2 Avenue', borough: 'Manhattan', owner_name: '300 E 74 OWNERS CORP' }))
  // a direction word that ends a street's name, before an apartment
  assert.ok(found('200 Central Park South 15 N', { address: '200 Central Park South', unit: '15N' }))
  // a typed direction where DOF wrote none
  assert.ok(found('21 East 61st Street', { address: '21 61ST Street', unit: '7A' }))
  // Harlem's boulevards: DOF's cut-off names, and the avenues they continue
  const harlem = (/** @type {string} */ address) => ({ address, borough: 'Manhattan' })
  assert.ok(found('2040 Frederick Douglass Blvd', harlem('2040 Frederick Douglass B')))
  assert.ok(found('2235 8th Ave', harlem('2235 Fredrick Douglass Bl')))
  assert.ok(found('1851 Adam Clayton Powell Jr Blvd', harlem('1851 Adam C Powell Blvd')))
  assert.ok(found('1851 7th Avenue', harlem('1851 Adam C Powell Blvd')))
  assert.ok(found('malcolm x blvd', harlem('181 Lenox Avenue')))
  // names DOF splits in two
  assert.ok(found('MacDougal Street', { address: '44 Mac Dougal Street' }))
  assert.ok(found('LaGuardia Place', { address: '526 La Guardia Place' }))
  // a pasted Queens address carries its neighbourhood as the city, which DOF's record lacks
  assert.ok(found('68-12 110th St, Forest Hills, NY 11375', { address: '68-12 110 Street', borough: 'Queens', zip: '11375' }))
  assert.ok(found('1 Main St, The Bronx, NY 10451', { address: '1 Main Street', borough: 'Bronx', zip: '10451' }))
  assert.ok(found('68-12 110th St Forest Hills NY 11375', { address: '68-12 110 Street', borough: 'Queens', zip: '11375' }))
  assert.ok(found('950 Fifth Avenue, New York, NY 10028, US', fifth))
  // the apartment typed first, as a number or a letter, bare or with "#" or "Apt"
  for (const q of ['#2 42 Downing St', '2 42 Downing Street', '#2, 42 Downing Street', 'Apt 2, 42 Downing St'])
    assert.ok(found(q, { address: '42 Downing Street', unit: '2' }), q)
  assert.ok(found('#E 12 White St', { address: '12 White Street', unit: 'E' }))
  assert.ok(found('Apt 4, 26 Avenue B', { address: '26 Avenue B', unit: '4' }))
  assert.ok(found('Brooklyn, 212 St Johns Pl', { address: '212 St Johns Place', borough: 'Brooklyn' }))
  assert.ok(found('17 St Lukes Place', { address: '17 St Lukes Place' }), 'St before a name is Saint')
  // DOF's way of writing a street, with a borough, ZIP or direction after it
  assert.ok(found('5 Avenue 10028', fifth))
  assert.ok(found('8 Avenue Manhattan', { address: '48 8 Avenue', borough: 'Manhattan' }))
  assert.ok(found('7 Avenue South', { address: '54 7 Avenue South' }))
  assert.ok(found('141 5 Avenue, PH-WE', { address: '141 5 Avenue', unit: 'PH-WE' }))
  assert.ok(found('1110 Park Avenue Apt A', { address: '1110 Park Avenue', unit: 'A' }), 'an apartment letter, not Avenue A')
  assert.ok(found('950 Fifth Avenue A', { ...fifth, unit: 'A' }))
  // a street named by a type word, and a cardinal word that names the street
  assert.ok(found('143 Court', { address: '143 Court Street', borough: 'Brooklyn' }))
  assert.ok(found('14 Boulevard', { address: '14 Boulevard', borough: 'Queens' }))
  assert.ok(found('Four Corners Road', { address: '300 Four Corners Road' }))
  // floors DOF names by their ordinal, typed as written or as a floor
  assert.ok(found('132 East 72nd Street Apt 10TH', { address: '132 East 72 Street', unit: '10TH' }))
  assert.ok(found('210 Bowery 2nd Floor', { address: '210 Bowery', unit: '2ND F' }))
  assert.ok(found('1020 5 Avenue #03RD', { address: '1020 5 Avenue', unit: '03RD' }))
  // house numbers DOF writes its own way: glued, Queens's without the hyphen, a typed range, "321A"
  assert.ok(found('132 West 83rd Street', { address: '132134 West 83RD Street' }))
  assert.ok(found('6812 110th St', { address: '68-12 110 Street', borough: 'Queens' }))
  assert.ok(found('39-25-39-65 51 Street', { address: '39-25-39-65 51 Street', borough: 'Queens' }))
  assert.ok(found('103-105 West 105th Street', { address: '103 West 105 Street' }))
  assert.ok(found('321-A Greenwich St', { address: '321A Greenwich Street' }))
  assert.ok(found('1-00075-0043', { address: '26 Cliff Street', bbl: '1000750043' }), 'a BBL written with dashes')
  // a corner co-op pasted with its city and ZIP
  assert.ok(found('229 E 7th St, New York, NY 10009', { address: '107-109 Avenue C', borough: 'Manhattan', zip: '10009', owner_name: '229 E 7TH ST HDFC CORP' }))
  // an owner's name typed as DOF writes it, numbers and all
  assert.ok(found('315 321 Apt Corp', { address: '321 East 12 Street', owner_name: '315 321 APT CORP' }))
  assert.ok(found('22ND AND 11TH ASSOCIATES, L.L.C.', { address: '505 West 22 Street', owner_name: '22ND AND 11TH ASSOCIATES, L.L.C.' }))
  assert.ok(found('2021 revocable trust', { address: '26 Bank Street', owner_name: 'JANE DOE 2021 REVOCABLE TRUST' }))
  assert.ok(found('343 West 47th Street LLC', { address: '353 East 19 Street', owner_name: '343 WEST 47TH STREET LLC' }))
  // a borough after a street with no type word, and a penthouse written in two words
  assert.ok(found('15 Central Park West Manhattan', { address: '15 Central Park West', borough: 'Manhattan', unit: '9G' }))
  assert.ok(found('132 E 72nd Manhattan', { address: '132 East 72 Street', borough: 'Manhattan' }))
  assert.ok(found('1 Central Park West PH 48A', { address: '1 Central Park West', unit: 'PH48A' }))
  // a lettered avenue with its ZIP, and Saint with a ZIP: not a postal city
  assert.ok(found('113 Avenue C 10009', { address: '113 Avenue C', zip: '10009' }))
  assert.ok(found('69 St Marks 10003', { address: '69 St Marks Place', zip: '10003' }))
  // USPS "Hts", and names DOF writes as one word typed as two
  assert.ok(found('148 Columbia Hts', { address: '148 Columbia Heights', borough: 'Brooklyn' }))
  assert.ok(found('40 Le Roy St', { address: '40 Leroy Street' }))
  // lettered and glued houses before a bare apartment, a slash range, DOF's numbered avenue and a letter
  assert.ok(found('292A Sackett Street 2 Brooklyn', { address: '292A Sackett Street', unit: '2', borough: 'Brooklyn' }))
  assert.ok(found('775 Park Avenue 10D', { address: '765/775 Park Avenue', unit: '10D' }))
  assert.ok(found('54 7 Ave S', { address: '54 7 Avenue South' }))
  assert.ok(found('4620 12 Avenue A', { address: '4620 12 Avenue', unit: 'A', borough: 'Brooklyn' }))
  assert.ok(found('317-19 East 3 Street', { address: '317-319 East 3 Street' }), 'an abbreviated range')
  // pasted and sloppy input: ZIP+4, a dash from a listing, "#" and "Apt" glued on, a BBL as block/lot
  assert.ok(found('950 Fifth Avenue, New York, NY 10028-1234', fifth))
  assert.ok(found('68–12 110th St', { address: '68-12 110 Street', borough: 'Queens' }))
  assert.ok(found('42 Downing St#2', { address: '42 Downing Street', unit: '2' }))
  assert.ok(found('42 Downing St Apt2', { address: '42 Downing Street', unit: '2' }))
  assert.ok(found('1/75/43', { address: '26 Cliff Street', bbl: '1000750043' }))
  assert.ok(found('217-02 Hillside Ave, Queens Village, NY 11427', { address: '217-02 Hillside Avenue', borough: 'Queens', zip: '11427' }))
  assert.ok(!found('1 Main St, Brooklyn, NY', { address: '1 Main Street', borough: 'Queens' }), 'a borough is not a postal city to drop')
  // owners as people type them: no periods or apostrophes, "and" for "&", words in any order
  assert.ok(found("daniel o'brien", { address: '1 Main Street', owner_name: "O'BRIEN, DANIEL" }))
  assert.ok(found('obrien', { address: '1 Main Street', owner_name: "O'BRIEN, DANIEL" }))
  assert.ok(found('smith and jones', { address: '1 Main Street', owner_name: 'SMITH & JONES' }))
  assert.ok(found('29 Chelsea Square North LP', { address: '465 West 21 Street', owner_name: '29 CHELSEA SQUARE NORTH, L.P.' }))
  assert.ok(found('2022 trust', { address: '1 Main Street', owner_name: 'SMITH FAMILY TRUST 2022' }))
  // the word still being typed: the record stays listed all the way through
  for (const q of ['165 E 6', '165 E 62', '165 E 62n', '950 F', '950 Fif', '128 Manh'])
    assert.ok(found(q, q.startsWith('165') ? { address: '165 East 62 Street' } : q.startsWith('950') ? fifth : { address: '128 Manhattan Avenue', borough: 'Manhattan' }), q)
})

test('search never offers a different property for a typed address', () => {
  // an ordinal is a street name, never a house number or part of one
  assert.ok(!found('fifth avenue', { address: '5 Park Avenue' }))
  assert.ok(!found('fifth avenue', { address: '1050 Park Avenue' }))
  assert.ok(!found('east 63rd street', { address: '63 East 9 Street' }))
  // a lone direction is that direction, not the same number on the other side of Fifth Avenue
  assert.ok(!found('118 W 10th St', { address: '118 East 10 Street', borough: 'Manhattan', zip: '10003' }))
  assert.ok(!found('144 N 8th St', { address: '144 South 8 Street', borough: 'Brooklyn' }))
  assert.ok(!found('318 W 30th St', { address: '318 East 30 Street', owner_name: 'LEVINE, MARK W' }), 'an owner initial is not a direction')
  // Saint is not Street
  assert.ok(!found('193 john street', { address: '193 St Johns Place', borough: 'Brooklyn' }))
  assert.ok(!found('saint', { address: '1 Main Street' }))
  // a whole apartment, not part of one; "PH" filters rather than being ignored
  assert.ok(!found('4-b', { address: '1 Main Street', unit: '14B' }))
  assert.ok(!found('ph', { address: '1 Main Street', unit: '4B' }))
  assert.ok(!found('100 New York Avenue', { address: '100 Main Avenue' }))
  assert.ok(!found('190 NY Ave', { address: '190 Underhill Avenue' }))
  assert.ok(!found('58 E 87th St', { address: '58 West 87 Street', unit: 'E' }), 'a direction, not apartment E')
  // the words search adds to an address never match the middle of a typed name
  assert.ok(!found('erica', { address: '442 Avenue Of The Amer' }))
  assert.ok(!found('nyc apt llc', { address: '1 Main Street', owner_name: 'MAIN LLC' }), 'a name keeps every word')
  // a house number is DOF's house number, whole: not part of another, an apartment, or the street
  assert.ok(!found('15 East 63rd St', { address: '150 East 63 Street' }))
  assert.ok(!found('15 East 63rd St', { address: '115 East 63 Street' }))
  assert.ok(!found('15 East 63rd St', { address: '200 East 63 Street', unit: '15' }))
  assert.ok(!found('15 East 63 St', { address: '63 East 15 Street' }))
  assert.ok(!found('149 Reade St', { address: '148-152 Reade Street' }), 'the other side of the street')
  // a street number is the street's: not the house number, part of 163, or an owner's house number
  assert.ok(!found('5 avenue', { address: '5 Park Avenue' }))
  assert.ok(!found('east 63 street', { address: '63 East 9 Street' }))
  assert.ok(!found('east 63rd street', { address: '200 East 163RD Street' }))
  assert.ok(!found('east 63 street', { address: '63 Cranberry Street', owner_name: '63 CRANBERRY ST LLC' }))
  assert.ok(!found('15 Main St', { address: '100 Main Street', owner_name: '15 BROAD ST LLC' }))
  // Brooklyn's Malcolm X Boulevard is not Lenox Avenue
  assert.ok(!found('lenox avenue', { address: '67 Malcolm X Boulevard', borough: 'Brooklyn' }))
  // a direction is never an avenue, or another borough's numbered street that has none
  assert.ok(!found('w 4th st', { address: '102 4 Avenue', borough: 'Manhattan' }))
  assert.ok(!found('W 4th Street', { address: '405 4 Street', borough: 'Brooklyn' }))
  // an owner's name is an address only if it reads as one, and never puts a building across the avenue
  assert.ok(!found('335 E 11th St', { address: '335 West 11 Street', borough: 'Manhattan', owner_name: '335 EAST 11TH ST OWNERS CORP' }))
  assert.ok(!found('e 180th st', { address: '180 East 88TH Street', owner_name: 'STREET 180 EAST LLC' }))
  assert.ok(!found('7th avenue', { address: '264 East 7 Street', owner_name: '264 EAST 7TH OWNERS CORP' }))
  assert.ok(!found('107 Avenue C', { address: '107 East 38 Street', owner_name: '107 38 OWNERS CORP' }), 'C is not Corp')
  assert.ok(!found('69 7 Avenue', { address: '1867-1869 Adam C Powell Blvd', borough: 'Manhattan', owner_name: '1867-69 7 AVE HOUSING' }), 'an owner\'s 1867-69 is 1867-1869')
  assert.ok(!found('10 West 10 Street', { address: '5-13 West 65 Street', owner_name: '10 WEST 66TH STREET CORPORATION' }), 'an owner\'s name in order')
  assert.ok(!found('8693 Bay Pkwy', { address: '90 Wadsworth Avenue', borough: 'Manhattan', owner_name: '8693 BAY PARKWAY LLC' }), 'an LLC is not a corner co-op')
  assert.ok(!found('272 3rd Street', { address: '272 3 Avenue', borough: 'Brooklyn', owner_name: '272 3RD OWNERS CORP' }), 'an owner named for the record itself')
  // a glued direction, and East or West spelled out, are directions too
  assert.ok(!found('401 W 84 St', { address: '401EAST 84 Street', borough: 'Manhattan' }))
  assert.ok(!found('118 West 10th St', { address: '118 East 10 Street', owner_name: 'WEST VILLAGE LLC' }))
  // the street's name is in the address, not the borough or the owner's name
  assert.ok(!found('128 Manhattan Avenue', { address: '120-130 4 Avenue', borough: 'Manhattan' }))
  assert.ok(!found('155 Warren Street', { address: '147-157 West 20 Street', owner_name: 'WARREN EQUITIES LLC' }))
  assert.ok(!found('13 Avenue A', { address: '9-21 5 Avenue' }), 'Avenue A, not any A')
  // ranges: not Queens's block-house numbers, not a span over 40, and never the other side
  assert.ok(!found('26 38th Street', { address: '24-75 38 Street', borough: 'Queens' }))
  assert.ok(!found('52 United Nations Plaza', { address: '50-825 United Nations Plaza' }))
  assert.ok(!found('47 Plaza St West', { address: '44-53 West 62 Street', owner_name: 'LINCOLN PLAZA TENANTS CORP' }))
  // an apartment typed after a comma is the apartment, not a postal city
  assert.ok(!found('270 Broadway, PHAT', { address: '270 Broadway', unit: 'PHBT' }))
  // two numbers first are an apartment and the house, not a range: "315 321" is not 315 Main
  assert.ok(!found('315 321 Apt Corp', { address: '315 West End Avenue', owner_name: '315 APARTMENTS CORP' }))
  // the same word twice in a query is two words of the owner's name
  assert.ok(!found('10 West 10 Street', { address: '1 Main Street', owner_name: '10 WEST 66TH STREET CORPORATION' }))
  // a borough named in the street ("Manhattan Avenue") is the street's, also for an owner's address
  assert.ok(!found('128 Manhattan Avenue', { address: '200 East 64 Street', borough: 'Manhattan', owner_name: '128 PARK AVENUE OWNERS CORP' }))
  // a designator's number is the apartment: "Unit 1" is not every record with a 1 in it
  assert.ok(!found('Unit 1', { address: '1 Main Street', unit: '4B' }))
  // an owner's two leading numbers are its house ("62 64" is 62-64), not a house and a street
  assert.ok(!found('62 E 64th St', { address: '64 East 3 Street', owner_name: '62 64 EAST 3RD STREET CORP' }))
  // a street's last word is not a postal city: Sutton Place South is not Sutton Place
  assert.ok(!found('1 Sutton Place South, NY', { address: '1 Sutton Place', borough: 'Manhattan' }))
})

test('a pathological search stays cheap', () => {
  assert.ok(searchTokens('-'.repeat(50000) + 'a').every((t) => t.raw.length <= 256))
})

test('BBL round-trips from parts and back', () => {
  assert.equal(normBBL(1, 1376, 1101), '1013761101')
  assert.equal(normBBL('1013761101'), '1013761101')
  assert.equal(normBBL('nonsense'), null)
  assert.deepEqual(splitBBL('1013761101'), { borough: 'Manhattan', block: '1376', lot: '1101' })
})

test('money parses the formats city files actually ship', () => {
  assert.equal(normMoney('$1,250,000.00'), 1250000)
  assert.equal(normMoney('1.25M'), 1250000)
  assert.equal(normMoney(999), 999)
  assert.equal(normMoney('n/a'), null)
  assert.equal(normMoney(''), null)
})

test('zip / bool / hash primitives', () => {
  assert.equal(normZip('Brooklyn, NY 11215-1234'), '11215')
  assert.equal(normBool('YES'), true)
  assert.equal(normBool('0'), false)
  assert.equal(normBool('maybe'), null)
  assert.equal(hash32('abc'), hash32('abc'))
})

test('CSV parser handles quotes, embedded commas, CRLF and tabs', () => {
  const csv = parseDelimited('a,b,c\r\n1,"two, with comma",3\n4,"say ""hi""",6\n')
  assert.deepEqual(csv.headers, ['a', 'b', 'c'])
  assert.deepEqual(csv.rows, [['1', 'two, with comma', '3'], ['4', 'say "hi"', '6']])
  assert.deepEqual(parseDelimited('a\tb\n1\t2\n').headers, ['a', 'b'])
  assert.equal(toCsvRow(['plain', 'has,comma', null]), 'plain,"has,comma",')
})

// ------------------------------------------------------------------ pipeline

const listFile = {
  file: 'list.csv',
  headers: ['BBL', 'BOROUGH', 'ADDRESS', 'BLDG CLASS', 'EST MARKET VALUE', 'ON PUBLISHED LIST'],
  rows: [['1013760001', 'MANHATTAN', '740 Park Ave, Apt 12B', 'R4', '$4,200,000', 'Y']],
}
const pvadFile = {
  file: 'pvad.csv',
  headers: ['bble', 'boro_code', 'house_number', 'street_name', 'apt_no', 'bldgcl', 'fullval', 'latitude', 'longitude', 'owner_state'],
  rows: [['1013760001', '1', '740', 'Park Avenue', '12B', 'R4', '4200000', '40.7712', '-73.9647', 'FL']],
}

test('two differently-shaped files merge into one record with both provenances', () => {
  const { records, stats } = buildRecords([listFile, pvadFile])
  assert.equal(records.length, 1)
  assert.equal(stats.dupes, 1)
  const r = records[0]
  assert.equal(r.address, '740 Park Ave') // display form from the first file read
  assert.equal(r.unit, '12B')
  assert.equal(r.borough, 'Manhattan')
  assert.equal(r.market_value, 4_200_000)
  assert.equal(r.listed_by_source, true)
  assert.equal(r.owner_mailing_state, 'FL', 'the second file must fill fields the first lacked')
  assert.equal(r.geocode_source, 'point')
  assert.equal(r.sources.length, 2)
  assert.ok(r.raw['list.csv'] && r.raw['pvad.csv'], 'raw columns from both files must be preserved')
})

test('borough is derived from the BBL when no borough column exists', () => {
  const r = buildRecords([{ file: 'x.csv', headers: ['bbl', 'address', 'fullval'], rows: [['3012340056', '100 Court Street', '900000']] }]).records[0]
  assert.equal(r.borough, 'Brooklyn')
  assert.ok(r.notes.some((/** @type {string} */ s) => s.includes('borough derived')))
})

test('coordinates outside NYC are rejected, not mapped into the ocean', () => {
  const r = buildRecords([{ file: 'y.csv', headers: ['address', 'borough', 'lat', 'lon'], rows: [['1 Main St', 'Queens', '0', '0']] }]).records[0]
  assert.equal(r.lat, null)
  assert.ok(r.notes.some((/** @type {string} */ s) => s.includes('rejected')))
})

test('rows with neither address nor BBL are dropped, not half-imported', () => {
  assert.equal(buildRecords([{ file: 'z.csv', headers: ['fullval'], rows: [['500000']] }]).stats.skipped, 1)
})

test('units in one building share a key and a count', () => {
  const b = finalise(buildRecords([{
    file: 'b.csv',
    headers: ['bbl', 'address', 'apt'],
    rows: [['1013761001', '15 CPW', '2A'], ['1013761002', '15 CPW', '2B'], ['4055500012', '9 Other Rd', '']],
  }]).records, '2026-07-28T00:00:00Z')
  assert.equal(b[0].building_key, b[1].building_key)
  assert.equal(b[0].units_in_building, 2)
  assert.equal(b[2].units_in_building, 1)
})

// -------------------------------------------------------------------- rules

const condo = evaluate({ building_class: 'R4', market_value: 1_400_000 })
const coop = evaluate({ building_class: 'D4', market_value: 950_000 })

test('a condo over the reported $1M initial-phase threshold is flagged by inference', () => {
  assert.equal(condo.affected, true)
  assert.equal(condo.status, 'inferred')
  assert.equal(condo.rule_id, 'condo_coop_initial')
  assert.equal(condo.value_field, 'market_value')
})

test('the headline asymmetry: a $2M house is clear while a $1.1M condo is not', () => {
  assert.equal(evaluate({ building_class: 'A1', market_value: 2_000_000 }).affected, false)
  assert.equal(evaluate({ building_class: 'R4', market_value: 1_100_000 }).affected, true)
})

test('the house threshold is $5M or more (Tax Law § 1350)', () => {
  assert.equal(evaluate({ building_class: 'B2', market_value: 4_999_999 }).affected, false)
  assert.equal(evaluate({ building_class: 'B2', market_value: 5_000_000 }).affected, true)
})

test('records within 10% of a threshold are marked near the cutoff', () => {
  assert.equal(coop.affected, false)
  assert.equal(coop.bucket, 'below_threshold')
  assert.equal(coop.near_cutoff, true)
})

test('on the city list but under every threshold is surfaced, not swallowed', () => {
  const odd = evaluate({ building_class: 'R4', market_value: 600_000, listed_by_source: 'Y' })
  assert.equal(odd.status, 'listed')
  assert.equal(odd.confidence, 'direct')
  assert.ok(odd.review.includes('listed_but_below'))
})

test('missing occupancy evidence stays unknown — it is never upgraded to non-primary', () => {
  assert.equal(evaluate({ building_class: 'R4', market_value: 1_400_000, owner_mailing_state: 'FL' }).occupancy, 'non_primary_signal')
  assert.equal(condo.occupancy, 'unknown')
  assert.ok(condo.review.includes('no_occupancy_evidence'))
})

test('an entity owner is a non-primary signal — a company has no home', () => {
  for (const owner of ['740 PARK AVENUE LLC', 'THE MILLER FAMILY TRUST', 'BLEECKER PROPERTIES INC', 'RIVERSIDE PARTNERS LP']) {
    const f = explainFlags({ building_class: 'R4', market_value: 2_000_000, owner_name: owner })
    assert.equal(f.occupancy, 'non_primary_signal', `${owner} should read as an entity`)
    assert.match(f.explain, /entity/)
  }
  assert.equal(evaluate({ building_class: 'R4', market_value: 2_000_000, owner_name: 'SMITH, JOHN' }).occupancy, 'unknown')
})

test('the entity rule is NOT applied to co-ops, where the corporation owns every unit', () => {
  const coopEntity = evaluate({ building_class: 'D4', market_value: 2_000_000, owner_name: '150 WEST END OWNERS CORP' })
  assert.equal(coopEntity.occupancy, 'unknown', 'flagging every co-op shareholder as non-primary would be a citywide false positive')
  // the identical owner shape on a condo does signal
  assert.equal(evaluate({ building_class: 'R4', market_value: 2_000_000, owner_name: '150 WEST END OWNERS CORP' }).occupancy, 'non_primary_signal')
})

test('an unclassifiable property is tested against every threshold and stays ambiguous', () => {
  const un = evaluate({ market_value: 2_000_000 })
  assert.equal(un.affected, true)
  assert.equal(un.confidence, 'ambiguous')
  assert.ok(un.review.includes('unknown_type'))
})

test('no valuation means "cannot test", never a silent pass', () => {
  const nov = explainFlags({ building_class: 'R4' })
  assert.equal(nov.affected, false)
  assert.ok(nov.review.includes('missing_value'))
  assert.equal(nov.checks.find((/** @type {any} */ c) => c.id === 'valuation')?.passed, null)
})

test('the valuation field comes from policy.json, not from code', () => {
  const rec = { building_class: 'R4', market_value: 1_200_000, assessed_value: 500_000 }
  assert.equal(evaluate(rec).value_field, 'market_value')
  const alt = { ...POLICY, value_field_priority: ['assessed_value', 'market_value'] }
  assert.equal(evaluate(rec, alt).affected, false, 'reordering the value priority must change the outcome')
})

test('building classes map to types, and tax class alone is never treated as certain', () => {
  assert.equal(typeFromBuildingClass('R4'), 'condo')
  assert.equal(typeFromBuildingClass('C6'), 'coop')
  assert.equal(typeFromBuildingClass('A5'), 'home_1_3')
  assert.equal(typeFromBuildingClass('Z9'), null)
  assert.equal(classify({ tax_class: '1' }).certain, false)
})

test('every rule check is self-describing', () => {
  for (const c of explainFlags({ building_class: 'R4', market_value: 1_400_000 }).checks)
    assert.ok(c.label && c.detail, `check ${c.id} must carry a label and detail`)
})

test('building aggregation counts units and averages', () => {
  const agg = aggregateBuildings([
    { building_key: 'k', address: '1 A St', borough: 'Manhattan', bbl: null, property_type: 'condo', flags: condo },
    { building_key: 'k', address: '1 A St', borough: 'Manhattan', bbl: null, property_type: 'condo', flags: condo },
    { building_key: 'j', address: '2 B St', borough: 'Queens', bbl: null, property_type: 'coop', flags: coop },
  ])
  const k = agg.find((b) => b.building_key === 'k')
  assert.equal(k.units, 2)
  assert.equal(k.avg_value, 1_400_000)
  assert.equal(k.dominant_type, 'condo')
})

// ---------------------------------------------------------------- tax model
// DOF's published schedule is a FLAT rate on the full market value for the band it falls in,
// not a marginal rate on the excess. Crossing a band edge re-rates the whole value.

const tax = (/** @type {Record<string, any>} */ rec) => explainTax(rec, evaluate(rec))

test('condo bands are a flat rate on the FULL DOF market value', () => {
  const a = tax({ building_class: 'R4', tax_class: '2', market_value: 1_500_000, listed_by_source: 'Y' })
  assert.equal(a.rate, 0.04)
  assert.equal(Math.round(a.surcharge), 60_000, '4% of the whole $1.5M, not of the amount over $1M')

  const b = tax({ building_class: 'R4', tax_class: '2', market_value: 4_000_000, listed_by_source: 'Y' })
  assert.equal(b.rate, 0.0525)
  assert.equal(Math.round(b.surcharge), 210_000)

  const c = tax({ building_class: 'R4', tax_class: '2', market_value: 8_000_000, listed_by_source: 'Y' })
  assert.equal(c.rate, 0.065)
  assert.equal(Math.round(c.surcharge), 520_000)
})

test('home bands use the 1-3 family schedule', () => {
  const a = tax({ building_class: 'A1', tax_class: '1', market_value: 6_000_000, listed_by_source: 'Y' })
  assert.equal(a.rate, 0.008)
  assert.equal(Math.round(a.surcharge), 48_000)
  assert.equal(tax({ building_class: 'A1', tax_class: '1', market_value: 20_000_000, listed_by_source: 'Y' }).rate, 0.0105)
  assert.equal(tax({ building_class: 'A1', tax_class: '1', market_value: 30_000_000, listed_by_source: 'Y' }).rate, 0.013)
})

test('the band edge is a cliff, and the size of it is reported', () => {
  const under = tax({ building_class: 'R4', tax_class: '2', market_value: 2_999_999, listed_by_source: 'Y' })
  const over = tax({ building_class: 'R4', tax_class: '2', market_value: 3_000_001, listed_by_source: 'Y' })
  assert.equal(under.rate, 0.04)
  assert.equal(over.rate, 0.0525)
  assert.ok(over.surcharge - under.surcharge > 37_000, 'one dollar of value should cost tens of thousands')
  assert.equal(under.next_edge, 3_000_000)
  assert.ok(under.cliff > 37_000)
  assert.match(under.surcharge_formula, /would cross into/)
})

test('a property near a band edge is surfaced for review', () => {
  assert.ok(evaluate({ building_class: 'R4', tax_class: '2', market_value: 2_900_000, listed_by_source: 'Y' }).review.includes('near_cutoff'))
})

test('below every threshold there is no surcharge, even if DOF listed it', () => {
  const t = tax({ building_class: 'R4', tax_class: '2', market_value: 400_000, listed_by_source: 'Y' })
  assert.equal(t.surcharge, null)
  assert.equal(t.band, null)
  assert.match(t.surcharge_formula, /beyond those subject to the surcharge/)
})

test('the existing-tax figure is separate and labelled by where assessed value came from', () => {
  const t = tax({ building_class: 'R4', tax_class: '2', market_value: 2_000_000, assessed_value: 230_000, listed_by_source: 'Y' })
  assert.equal(t.assessed_source, 'source')
  assert.equal(Math.round(t.current), Math.round(230_000 * POLICY.tax_model.existing.class_tax_rates['2']))
  assert.equal(Math.round(t.total), Math.round(t.current + t.surcharge))
  const est = tax({ building_class: 'A1', tax_class: '1', market_value: 6_000_000, listed_by_source: 'Y' })
  assert.equal(est.assessed_source, 'estimated')
  assert.ok(est.caveats.some((/** @type {string} */ c) => c.includes('assessment caps')))
})

test('no market value means no surcharge computed, not a zero', () => {
  const t = tax({ building_class: 'R4', tax_class: '2', listed_by_source: 'Y' })
  assert.equal(t.surcharge, null)
  assert.match(t.surcharge_formula, /cannot be computed/)
})

test('building rollup totals the surcharge across a co-op', () => {
  const rec = { building_class: 'R4', tax_class: '2', market_value: 1_500_000, assessed_value: 200_000, listed_by_source: 'Y' }
  const row = { building_key: 'k', address: '1 A St', borough: 'Manhattan', bbl: null, property_type: 'condo', flags: evaluate(rec), tax: tax(rec) }
  const b = aggregateBuildings([row, row])[0]
  assert.equal(Math.round(b.total_surcharge), 120_000)
  assert.equal(Math.round(b.total_current_tax), Math.round(2 * 200_000 * POLICY.tax_model.existing.class_tax_rates['2']))
})

test('DOF thresholds: $1M or more for units, $5M or more for homes', () => {
  assert.equal(evaluate({ building_class: 'R4', market_value: 1_000_000 }).affected, true)
  assert.equal(evaluate({ building_class: 'R4', market_value: 999_999 }).affected, false)
  // Tax Law § 1350: homes "equal to or greater than five million dollars".
  assert.equal(evaluate({ building_class: 'A1', market_value: 4_999_999 }).affected, false)
  assert.equal(evaluate({ building_class: 'A1', market_value: 5_000_000 }).affected, true)
})

// ------------------------------------------------------------ co-ops

/**
 * DOF lists every co-op building (RECTYPE 1) and, separately, each apartment that may be subject
 * (RECTYPE U). The building row is never charged, whatever value it carries. Before December 2026
 * charging it billed 989 whole buildings as single apartments, 334 R9 lots as single condos and 486
 * buildings on an average apartment (290 of them twice, alongside DOF's own apartment rows).
 */
test('a co-op building row is never charged, however valuable', () => {
  // A boutique loft co-op: $60M across 8 apartments, every one of them itemised by DOF over $1M.
  const parent = {
    building_class: 'D4', tax_class: '2', listed_by_source: 'Y', coop_parent: 'Y', rectype: '1', property_type: 'coop',
    market_value: 7_500_000, building_market_value: 60_000_000, apartments: 8, dof_units_listed: 8, dof_units_over: 8,
  }
  const flags = evaluate(parent)
  assert.equal(estimateTax(parent, flags).surcharge, null, 'its apartments carry the charge, not the building')
  assert.equal(flags.bucket, 'below_threshold')
  assert.ok(flags.review.includes('coop_building'))
  assert.ok(!flags.near_cutoff, 'an average is not a value DOF tests, so it cannot be near a line')
  assert.ok(explainFlags(parent).checks.some((c) => c.id === 'threshold:coop_parcel'))
  // 55 Park Avenue's single RECTYPE 1 row carries APTNO "3W": $9.99M across 32 apartments, none
  // itemised. Read as an apartment it was a $649,350 bill; as the parcel it is nothing.
  const park = { building_class: 'D4', tax_class: '2', listed_by_source: 'Y', coop_parent: 'Y', rectype: '1', market_value: 9_990_000, parcel_aptno: '3W', dof_units_listed: 0, dof_units_over: 0 }
  assert.equal(estimateTax(park, evaluate(park)).surcharge, null)
})

test('a class-one condominium is taxed under the class-one line and rates (Tax Law § 1351)', () => {
  // Tax class 1C/1A condos (three stories or fewer) are class one property: the $5M line and
  // 0.8/1.05/1.3%, not the $1M line and 4-6.5% that apply to class two condo units.
  const small = { building_class: 'R6', tax_class: '1C', market_value: 6_000_000, listed_by_source: 'Y' }
  const t = estimateTax(small, evaluate(small))
  assert.equal(classify(small).type, 'condo', 'still shown as a condominium')
  assert.equal(t.rate, 0.008)
  assert.equal(Math.round(t.surcharge ?? 0), 48_000)
  const under = { ...small, market_value: 3_000_000 }
  assert.equal(estimateTax(under, evaluate(under)).surcharge, null, 'under the $5M class-one line, so not charged')
  const classTwo = { building_class: 'R4', tax_class: '2', market_value: 3_000_000, listed_by_source: 'Y' }
  assert.equal(estimateTax(classTwo, evaluate(classTwo)).rate, 0.0525, 'a class-two condo keeps the condo schedule')
})

test('a DOF-itemised co-op apartment is charged on its own value', () => {
  // 137-141 Prince St style: DOF values one loft apartment at $6.34M -> top band, 6.5% of the whole value.
  const unit = { building_class: 'D4', tax_class: '2', listed_by_source: 'Y', rectype: 'U', property_type: 'coop', unit: '3', market_value: 6_340_000 }
  const t = estimateTax(unit, evaluate(unit))
  assert.equal(t.rate, 0.065)
  assert.equal(Math.round(t.surcharge), Math.round(6_340_000 * 0.065))
  // ...and one under the line in the same building owes nothing.
  const small = { ...unit, unit: '1', market_value: 640_000 }
  assert.equal(estimateTax(small, evaluate(small)).surcharge, null)
})

test('a big moderate-income co-op is never caught, by its building row or anything else', () => {
  // Co-op City style: a $606M parcel across 10,914 apartments, ~$56k each, none itemised by DOF.
  const parcel = { building_class: 'D4', tax_class: '2', listed_by_source: 'Y', coop_parent: 'Y', rectype: '1', market_value: Math.round(606_304_000 / 10_914), building_market_value: 606_304_000, apartments: 10_914, dof_units_listed: 0, dof_units_over: 0 }
  assert.equal(estimateTax(parcel, evaluate(parcel)).surcharge, null)
  // An R9 lot (a co-op inside a condominium) is a co-op parcel too: 300 E 40 St, $185.6M, 586 apartments.
  const r9 = { building_class: 'R9', tax_class: '2', listed_by_source: 'Y', coop_parent: 'Y', rectype: '1', property_type: 'coop', market_value: 316_685, building_market_value: 185_577_596, apartments: 586, dof_units_listed: 0, dof_units_over: 0 }
  assert.equal(classify(r9).type, 'coop')
  assert.equal(estimateTax(r9, evaluate(r9)).surcharge, null, 'it used to read as one $185.6M condo owing $12.06M a year')
})

test('the fast path builds no prose — that is what keeps a 31.5k-record load viable', () => {
  const fast = evaluate({ building_class: 'R4', market_value: 1_400_000, listed_by_source: 'Y' })
  assert.equal(fast.checks.length, 0)
  assert.equal(fast.explain, '')
  assert.equal(estimateTax({ building_class: 'R4', market_value: 1_400_000 }, fast).surcharge_formula, '')
  // ...and the verbose path still says everything
  const full = explainFlags({ building_class: 'R4', market_value: 1_400_000, listed_by_source: 'Y' })
  assert.ok(full.checks.length >= 4)
  assert.ok(full.explain.length > 80)
  assert.equal(fast.affected, full.affected, 'the two paths must never disagree on the verdict')
  assert.equal(fast.status, full.status)
  assert.deepEqual(fast.review, full.review)
})

test('the band edge below a property is worth money, and the arithmetic is exact', () => {
  // A condo at $1,000,204 is $205 over the $1M line. Falling below it removes the whole 4% charge.
  const rec = { building_class: 'R4', tax_class: '2', market_value: 1_000_204, listed_by_source: 'Y' }
  const t = estimateTax(rec, evaluate(rec))
  assert.equal(t.floor_edge, 1_000_000)
  assert.equal(t.appeal_drop, 205)
  assert.equal(Math.round(t.appeal_saving), Math.round(t.surcharge), 'below the threshold there is no surcharge at all')
  assert.equal(onCliff(t, 1_000_204), true)

  // Crossing an interior edge drops one band, not the whole charge.
  const mid = { building_class: 'R4', tax_class: '2', market_value: 3_010_000, listed_by_source: 'Y' }
  const mt = estimateTax(mid, evaluate(mid))
  assert.equal(mt.floor_edge, 3_000_000)
  assert.equal(mt.appeal_drop, 10_001)
  assert.equal(Math.round(mt.appeal_saving), Math.round(3_010_000 * 0.0525 - 2_999_999 * 0.04))
  assert.ok(mt.appeal_saving > 38_000)

  // Mid-band properties are not on a cliff — a 10% haircut would not change the band.
  const flat = { building_class: 'R4', tax_class: '2', market_value: 2_500_000, listed_by_source: 'Y' }
  assert.equal(onCliff(estimateTax(flat, evaluate(flat)), 2_500_000), false)
})

/**
 * The tool outlives the exemption deadline: the Tax Commission window runs to March 2027, and the
 * dates differ by tax class. Getting the phase wrong would either shout an expired deadline at
 * people or hide a live one, so the boundaries are pinned with an injected clock.
 */
test('deadline phase switches from exemption to appeal, with the right date per tax class', () => {
  const condo = { building_class: 'R4', tax_class: '2', market_value: 2_000_000, listed_by_source: 'Y' }
  const home = { building_class: 'A1', tax_class: '1', market_value: 9_000_000, listed_by_source: 'Y' }
  const at = (/** @type {string} */ d) => new Date(d + 'T12:00:00').getTime()

  // Class 2 files by 1 March 2027; Class 1 by 15 March 2027.
  assert.equal(deadlines(condo, at('2026-07-29')).appeal.date, '2027-03-01')
  assert.equal(deadlines(home, at('2026-07-29')).appeal.date, '2027-03-15')

  // Before the exemption deadline, that is what leads. DOF moved it three times; the dates are read
  // from policy.deadlines, so this pins the boundary around whatever the policy currently says.
  const coop = { building_class: 'D4', tax_class: '2', market_value: 1_500_000, apartments: 4, listed_by_source: 'Y' }
  for (const rec of [condo, coop]) {
    const due = deadlines(rec, at('2026-07-29')).exemption.date
    const dayBefore = new Date(new Date(due + 'T12:00:00').getTime() - 86_400_000).toISOString().slice(0, 10)
    const dayAfter = new Date(new Date(due + 'T12:00:00').getTime() + 86_400_000).toISOString().slice(0, 10)
    assert.equal(deadlines(rec, at(dayBefore)).phase, 'exemption', `still open the day before ${due}`)
    assert.equal(deadlines(rec, at(dayAfter)).phase, 'appeal', `appeal phase the day after ${due}`)
  }
  // The final 2026-27 deadline was 13 October 2026 for every property type (DOF, nyc.gov/npsurcharge).
  assert.equal(deadlines(condo, at('2026-07-29')).exemption.date, '2026-10-13')
  assert.equal(deadlines(coop, at('2026-07-29')).exemption.date, '2026-10-13')

  // Between the windows the appeal is the live route; after March both are shut.
  assert.equal(deadlines(condo, at('2027-02-01')).phase, 'appeal')
  assert.equal(deadlines(condo, at('2027-03-05')).phase, 'closed', 'Class 2 shuts 1 March')
  assert.equal(deadlines(home, at('2027-03-05')).phase, 'appeal', 'Class 1 still has until 15 March')
  assert.equal(deadlines(home, at('2027-04-01')).phase, 'closed')
})

/**
 * The threshold test and the rate table must never disagree. The boundary is where they can: a value
 * on the line has to be charged by both or neither, never billed by one while the other calls it
 * below-threshold.
 */
test('a property under its own threshold is never charged, whatever the band table says', () => {
  // The home line is "equal to or greater than five million dollars" (Tax Law § 1350), the same edge
  // the first band starts at, so exactly $5M is charged at 0.8% and one dollar less is not.
  const at5m = { building_class: 'A1', tax_class: '1', market_value: 5_000_000, listed_by_source: 'Y' }
  assert.equal(Math.round(estimateTax(at5m, evaluate(at5m)).surcharge ?? 0), 40_000)
  const under = { ...at5m, market_value: 4_999_999 }
  const f = evaluate(under)
  const t = estimateTax(under, f)
  assert.equal(f.bucket, 'below_threshold')
  assert.equal(t.surcharge, null, 'nothing may be charged under the line')
  assert.equal(t.band, null)

  // The condo edge is inclusive (`gte`) and must still charge exactly at the line.
  const condo = { building_class: 'R4', tax_class: '2', market_value: 1_000_000, listed_by_source: 'Y' }
  assert.ok(estimateTax(condo, evaluate(condo)).surcharge > 0, '"$1,000,000 or more" includes exactly $1M')
})

/**
 * The existing-tax figure must come from DOF's published taxable value, not the statutory ratio.
 * Estimating from the ratio overstated 1-3 family homes by a median 2.6x because it ignores the
 * Class 1 assessment caps — one Upper East Side house read $547,754 against an actual $111,530.
 */
test('a supplied assessed value is used verbatim and stamped as source', () => {
  const withAv = { building_class: 'A7', tax_class: '1', market_value: 27_437_000, assessed_value: 555_000, listed_by_source: 'Y' }
  const t = explainTax(withAv, evaluate(withAv))
  assert.equal(t.assessed, 555_000, 'DOF’s taxable value must not be re-derived')
  assert.equal(t.assessed_source, 'source')
  assert.match(t.current_formula, /from source/)

  // Without one it still falls back, and says so — a missing join must degrade, not silently lie.
  const noAv = { ...withAv, assessed_value: null }
  const e = explainTax(noAv, evaluate(noAv))
  assert.equal(e.assessed_source, 'estimated')
  assert.ok(e.assessed > t.assessed, 'the ratio overstates a capped Class 1 home, which is the point')
})

/**
 * A co-op building on the roll but under the per-apartment line owes nothing, and every signal
 * has to agree. `flags.affected` is `listed || overAny`, so it is TRUE here — which is why the UI
 * must gate urgency on a computed surcharge instead. Most of the roll's co-op buildings are in
 * this position, and telling them a deadline is running is the failure this pins.
 */
test('a listed co-op under the per-apartment line owes nothing, and says so', () => {
  // 400 apartments, $180M parcel -> $450k each: on the roll, nowhere near the $1M line.
  const rec = {
    building_class: 'D4', tax_class: '2', listed_by_source: 'Y',
    market_value: 450_000, building_market_value: 180_000_000, apartments: 400,
  }
  const flags = evaluate(rec)
  const tax = estimateTax(rec, flags)

  assert.equal(flags.status, 'listed', 'DOF published it, so it is listed')
  assert.equal(flags.bucket, 'below_threshold')
  assert.ok(flags.review.includes('listed_but_below'))
  assert.ok(!tax.surcharge, 'nothing is owed under the published rules')
  assert.equal(flags.affected, true,
    'affected is listed||overAny — this is exactly why the UI must not gate urgency on it')

  // The same record, tested the wrong way round, is the bug that keeps coming back.
  const asParcel = { ...rec, market_value: 180_000_000, apartments: null }
  assert.ok(estimateTax(asParcel, evaluate(asParcel)).surcharge > 0,
    'testing the parcel total instead of the apartment would charge this building')
  // ...which is why a co-op parcel row is marked, and a marked one is never charged at any value.
  assert.equal(estimateTax({ ...asParcel, coop_parent: 'Y' }, evaluate({ ...asParcel, coop_parent: 'Y' })).surcharge, null)
})

/**
 * The sales join, against the built dataset. Two things can silently break it: DOF files an
 * apartment sale against the building's BASE lot while the roll carries the condo UNIT lot (a
 * BBL-only join matched 12 condos out of 12,375), and a recorded sale must never become a
 * valuation input — the surcharge is charged on DOF's figure and nothing else.
 */
test('last-sale context joins widely and never reaches the valuation', () => {
  assert.ok(!POLICY.value_field_priority.includes('last_sale_price'),
    'a recorded sale must never be a source for the value the surcharge is charged on')

  const file = new URL('../dist/properties.json', import.meta.url)
  if (!existsSync(file)) return
  const { records } = JSON.parse(readFileSync(file, 'utf8'))
  const withSale = records.filter((/** @type {any} */ r) => r.last_sale_price != null)
  assert.ok(withSale.length > records.length * 0.5,
    `only ${withSale.length} of ${records.length} matched a sale — the building fallback is probably broken`)

  // Condos are the population the BBL-only join missed entirely, so they get their own floor.
  const condos = records.filter((/** @type {any} */ r) => classify(r).type === 'condo')
  const condoHits = condos.filter((/** @type {any} */ r) => r.last_sale_price != null)
  assert.ok(condoHits.length > condos.length * 0.5,
    `only ${condoHits.length} of ${condos.length} condos matched — check the address index`)

  // A house is valued toward sale value; a condo/co-op is valued from rental income. If those two
  // medians ever converge, the join has started matching the wrong things to each other.
  const median = (/** @type {string} */ type) => {
    const a = records
      .filter((/** @type {any} */ r) => classify(r).type === type && r.last_sale_price != null)
      .map((/** @type {any} */ r) => r.last_sale_price / evaluate(r).value_used)
      .filter((/** @type {number} */ x) => Number.isFinite(x) && x > 0)
      .sort((/** @type {number} */ a, /** @type {number} */ b) => a - b)
    return a[Math.floor(a.length / 2)]
  }
  assert.ok(median('home_1_3') < 1.5, 'houses should sell near DOF value')
  assert.ok(median('condo') > 1.8, 'condos should sell well above DOF’s rental-income value')
})

/**
 * The money model's sanity band, and the bug it exists to catch: a co-op BUILDING row must never be
 * charged. Charging them read $2.90B; charging only DOF's itemised apartments gives ~$1.70B, within 2% of
 * an independent count (piedaterretax.nyc, 2026-07-29: 24,222 records, ~$1.735B before any
 * exemption). DOF's actual first bills (~$0.56-0.58B after ~8,900 exemptions) must sit below it.
 */
test('the gross charges DOF-listed apartments, never a co-op building row', () => {
  const file = new URL('../dist/properties.json', import.meta.url)
  if (!existsSync(file)) return // no built dataset in a fresh clone — nothing to check
  const { records } = JSON.parse(readFileSync(file, 'utf8'))
  let gross = 0, parentsCharged = 0, unitsCharged = 0
  for (const r of records) {
    const s = estimateTax(r, evaluate(r)).surcharge ?? 0
    if (r.coop_parent && s > 0) parentsCharged++
    if (r.rectype === 'U' && s > 0) unitsCharged++
    gross += s
  }
  assert.equal(parentsCharged, 0, 'a co-op building row was charged')
  assert.ok(gross > 1.5e9 && gross < 2.0e9, `gross ${(gross / 1e9).toFixed(2)}B is outside the sane band`)
  const billed = POLICY.tax_model.billed?.amount
  if (billed) assert.ok(gross > billed, 'the gross before exemptions must exceed what DOF actually billed')
  // DOF itemised 5,586 co-op apartments at or over $1M on the 2026-27 roll; each is its own record.
  assert.ok(unitsCharged > 5_000 && unitsCharged < 6_500, `${unitsCharged} charged co-op apartments`)
  const park = records.find((/** @type {any} */ r) => r.bbl === '1008930002')
  if (park) assert.ok(park.coop_parent && !park.unit, '55 Park Avenue is a co-op parcel, not apartment 3W')
})

/**
 * The macro view's denominator. Its whole claim is that numerator and denominator are the same kind
 * of thing — rows on the two DOF files, where a co-op building counts once on both sides — so the
 * failure worth catching is a denominator that has quietly stopped being comparable: counted from a
 * different source, a stale year, or a filtered file. Any of those move the share off ~3%, which is
 * the one number a reader will quote from that page.
 */
test('the citywide denominator stays comparable with the roll it divides', () => {
  const file = new URL('../dist/properties.json', import.meta.url)
  if (!existsSync(file)) return
  const { meta, records } = JSON.parse(readFileSync(file, 'utf8'))
  if (!meta.universe) return // never built — the macro view hides the column rather than guessing

  const { total, by_borough } = meta.universe
  assert.ok(total > records.length, `denominator ${total} is not larger than the roll it contains`)
  const share = records.length / total
  assert.ok(share > 0.01 && share < 0.1,
    `roll is ${(share * 100).toFixed(2)}% of the city — outside the band, so the two are probably not counting the same unit`)

  // Every borough on the roll needs a denominator, or its row silently reads "—" on the page.
  const onRoll = new Set(records.map((/** @type {any} */ r) => r.borough).filter(Boolean))
  for (const b of onRoll) assert.ok(by_borough[b]?.total > 0, `no citywide count for ${b}`)
  assert.equal(
    Object.values(by_borough).reduce((/** @type {number} */ a, /** @type {any} */ v) => a + v.total, 0),
    total,
    'borough counts do not sum to the citywide total',
  )

  // Manhattan is the whole story of this roll; if it ever stops being the densest borough on it,
  // either the join broke or the policy changed, and both are worth failing a build over.
  const rollBy = /** @type {Record<string, number>} */ ({})
  for (const r of records) if (r.borough) rollBy[r.borough] = (rollBy[r.borough] ?? 0) + 1
  const densest = Object.entries(rollBy).sort((a, b) => b[1] / by_borough[b[0]].total - a[1] / by_borough[a[0]].total)[0]
  assert.equal(densest[0], 'Manhattan', `${densest[0]} is now the densest borough on the roll`)
})

// On the built roll. Every record must be found by its own address however it is typed, with its
// apartment, pasted from a map with its city and ZIP, and by its owner's name as DOF writes it: a miss
// reads as "not on the roll". One owner is named for an address across the avenue from its record
// ("258-260 NORTH 10TH ST" owns 100 Central Park South #7A), and that one is not.
test('search finds every record on the roll by its own address, apartment and owner', () => {
  const file = new URL('../dist/properties.json', import.meta.url)
  if (!existsSync(file)) return
  const { records } = JSON.parse(readFileSync(file, 'utf8'))
  /** @type {Record<string, (r: any) => string | undefined>} */
  const phrasings = {
    'its address': (r) => r.address,
    'address Apt unit': (r) => r.unit && `${r.address} Apt ${r.unit}`,
    'address #unit': (r) => r.unit && `${r.address} #${r.unit}`,
    'Apt unit, address': (r) => r.unit && `Apt ${r.unit}, ${r.address}`,
    'pasted': (r) => r.zip && `${r.address}${r.unit ? ' Apt ' + r.unit : ''}, ${r.borough === 'Manhattan' ? 'New York' : r.borough}, NY ${r.zip}`,
    'address Borough': (r) => r.borough && `${r.address} ${r.unit ?? ''} ${r.borough}`,
    'address ZIP': (r) => r.zip && `${r.address} ${r.zip}`,
    'address, NY ZIP+4': (r) => r.zip && `${r.address}, NY ${r.zip}-0001`,
    'owner': (r) => r.owner_name,
  }
  for (const [name, phrase] of Object.entries(phrasings)) {
    const missed = records.filter((/** @type {any} */ r) => { const q = phrase(r); return q && !matchesSearch(searchHay(r), searchTokens(q)) })
    assert.ok(missed.length <= (name === 'owner' ? 1 : 0), `${missed.length} records not found by ${name}: ${missed.slice(0, 5).map((/** @type {any} */ r) => phrase(r)).join(' | ')}`)
  }
})

// Before 2026-12-16, typing "950 Fifth Avenue" found 1 of that building's 9 rows; later the old
// substring rule listed 26 rows for it, among them 950 Park Avenue and 1020 Fifth.
test('search on the real roll finds a building typed with an ordinal, and only it', () => {
  const file = new URL('../dist/properties.json', import.meta.url)
  if (!existsSync(file)) return
  const { records } = JSON.parse(readFileSync(file, 'utf8'))
  const rows = records.map((/** @type {any} */ r) => ({ id: r.id, address: r.address, h: searchHay(r) }))
  const now = (/** @type {string} */ q) => {
    const t = searchTokens(q)
    return new Set(rows.filter((/** @type {any} */ x) => matchesSearch(x.h, t)).map((/** @type {any} */ x) => x.id))
  }
  // a search of plain words still finds every row the old substring rule found
  for (const q of ['park avenue', '10021', 'llc', 'st johns place', 'brooklyn', 'r4', '1013']) {
    const words = q.split(/\s+/)
    const n = now(q)
    for (const x of rows) if (words.every((w) => x.h.hay.includes(w))) assert.ok(n.has(x.id), `"${q}" no longer finds ${x.id}`)
  }
  const building = rows.filter((/** @type {any} */ x) => x.address === '950 5 Avenue')
  assert.ok(building.length > 1, '950 5 Avenue should be a co-op building row plus its apartments')
  const hits = now('950 Fifth Avenue')
  for (const x of building) assert.ok(hits.has(x.id), `"950 Fifth Avenue" misses ${x.id}`)
  assert.equal(hits.size, building.length, '"950 Fifth Avenue" lists other buildings')
})

console.log(process.exitCode ? `\n${n} passed, some FAILED` : `${n} checks passed`)
