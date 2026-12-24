import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  PnrLookupError,
  TrainApiError,
  fetchLiveStatus,
  fetchPnr,
  fetchSchedule,
  fetchStationBoard,
  fetchTrainSchedule,
  fetchTrainsBetween,
  flattenSchedule,
  isValidPnr,
  isValidTrainNo,
  parseLiveStatus,
  parsePnrResponse,
  parseStationBoardHtml,
  resolveStation,
  searchStations,
  selectRouteStops,
} from '../lib/confirmtkt.js'

const NOW = new Date('2026-12-22T06:00:00Z')

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function pnrResponse(overrides = {}) {
  return {
    data: {
      pnrResponse: {
        pnr: '1234567890',
        trainNo: '14674',
        trainName: 'SHAHEED EXP',
        doj: '24-12-2026',
        chartPrepared: false,
        passengerStatus: [{ number: 1, bookingStatus: 'GNWL 86', currentStatus: 'RAC S1 63' }],
        ...overrides,
      },
    },
  }
}

test('validators accept only proper PNRs and train numbers', () => {
  assert.equal(isValidPnr('1234567890'), true)
  assert.equal(isValidPnr('123456789'), false)
  assert.equal(isValidPnr(1234567890), false)
  assert.equal(isValidTrainNo('12951'), true)
  assert.equal(isValidTrainNo('14674'), true)
  assert.equal(isValidTrainNo(' 12951 '), true)
  assert.equal(isValidTrainNo('129'), false)
  assert.equal(isValidTrainNo('123456'), false)
  assert.equal(isValidTrainNo('12a45'), false)
})

test('parsePnrResponse normalises payloads and maps errors', () => {
  const parsed = parsePnrResponse(pnrResponse({ pnr: ' 1234567890 ', trainNo: 14674 }), '0987654321')
  assert.equal(parsed.pnr, '1234567890')
  assert.equal(parsed.trainNo, '14674')
  assert.equal(parsePnrResponse(pnrResponse({ pnr: '   ' }), '0987654321').pnr, '0987654321')
  assert.throws(
    () => parsePnrResponse(pnrResponse({ trainNo: '' }), '1111111111'),
    (error) => error instanceof PnrLookupError && error.code === 'unreadable',
  )

  assert.throws(() => parsePnrResponse({}, '1234567890'), (error) => {
    assert.ok(error instanceof PnrLookupError)
    assert.equal(error.code, 'no_payload')
    return true
  })
  assert.throws(
    () => parsePnrResponse(pnrResponse({ error: 'PNR flushed from system' }), '1234567890'),
    (error) => error.code === 'flushed',
  )
  assert.throws(
    () => parsePnrResponse(pnrResponse({ error: 'Invalid PNR number' }), '1234567890'),
    (error) => error.code === 'invalid',
  )
  assert.throws(
    () => parsePnrResponse(pnrResponse({ error: 'Some temporary problem' }), '1234567890'),
    (error) => error.code === 'unreadable',
  )
})

test('fetchPnr posts to the endpoint and propagates friendly errors', async () => {
  const requests = []
  const fetchImpl = async (url, init) => {
    requests.push({ url, init })
    return jsonResponse(pnrResponse())
  }
  const payload = await fetchPnr('1234567890', { fetchImpl })
  assert.equal(payload.trainNo, '14674')
  assert.match(requests[0].url, /\/1234567890\?/)
  assert.equal(requests[0].init.method, 'POST')
  assert.match(requests[0].init.body, /CP1/)

  await assert.rejects(() => fetchPnr('123', { fetchImpl }), (error) => error.code === 'invalid')
  await assert.rejects(
    () => fetchPnr('1234567890', { fetchImpl: async () => jsonResponse({}, 429) }),
    (error) => error instanceof PnrLookupError && error.code === 'rate_limited',
  )
  await assert.rejects(
    () => fetchPnr('1234567890', { fetchImpl: async () => jsonResponse({}, 503) }),
    (error) => error instanceof PnrLookupError && error.code === 'upstream',
  )
  await assert.rejects(
    () => fetchPnr('1234567890', { fetchImpl: async () => new Response('oops', { status: 200 }) }),
    (error) => error instanceof PnrLookupError && error.code === 'bad_response',
  )
  await assert.rejects(
    () =>
      fetchPnr('1234567890', {
        fetchImpl: async () => {
          throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
        },
      }),
    (error) => error instanceof PnrLookupError && error.code === 'timeout',
  )
})

test('flattenSchedule orders mains and intermediates by distance and drops duplicates', () => {
  const flat = flattenSchedule([
    {
      StationCode: 'A',
      StationName: 'Alpha',
      Distance: 0,
      intermediateStations: [
        { StationCode: 'X', StationName: 'Mid One', Distance: '50' },
        { StationCode: 'A', StationName: 'Duplicate', Distance: '0' },
      ],
    },
    { StationCode: '', Distance: 10 },
    {
      StationCode: 'B',
      StationName: 'Beta',
      Distance: '100',
      intermediateStations: [{ StationCode: 'Y', StationName: 'Mid Two', Distance: '150' }],
    },
  ])
  assert.deepEqual(
    flat.map((stop) => [stop.StationCode, stop.main, stop.distance]),
    [
      ['A', true, 0],
      ['X', false, 50],
      ['B', true, 100],
      ['Y', false, 150],
    ],
  )

  const leg = selectRouteStops({ boardingPoint: 'A', to: 'B' }, flat)
  assert.equal(leg.betweenEndpoints, true)
  assert.deepEqual(leg.stops.map((stop) => stop.StationCode), ['A', 'B'])

  const fallback = selectRouteStops({ boardingPoint: 'Z', to: 'Q' }, flat)
  assert.equal(fallback.betweenEndpoints, false)
  assert.deepEqual(fallback.stops.map((stop) => stop.StationCode), ['A', 'B'])

  assert.deepEqual(selectRouteStops({}, []), { stops: [], betweenEndpoints: false })
})

test('fetchTrainSchedule normalises schedule and date; fetchSchedule returns stops only', async () => {
  const requests = []
  const fetchImpl = async (url) => {
    requests.push(url)
    return jsonResponse({
      TrainNo: '12951',
      TrainName: 'MUMBAI RAJDHANI',
      Source: 'MUMBAI CENTRAL',
      SourceCode: 'MMCT',
      Destination: 'NEW DELHI',
      DestinationCode: 'NDLS',
      DaysOfRun: { Mon: true, Tue: false, Wed: true },
      Classes: ['SL', '3A'],
      TotalDuration: '15:35',
      HasPantry: true,
      Schedule: [
        {
          StationCode: 'MMCT',
          StationName: 'MUMBAI CENTRAL',
          Distance: 0,
          ArrivalTime: '--',
          DepartureTime: '17:00',
          intermediateStations: [
            { StationCode: 'BVI', StationName: 'BORIVALI', Distance: 30 },
          ],
        },
        {
          StationCode: 'NDLS',
          StationName: 'NEW DELHI',
          Distance: 1384,
          ArrivalTime: '08:35',
          DepartureTime: '--',
        },
      ],
    })
  }
  const info = await fetchTrainSchedule('12951', '24-12-2026', { fetchImpl, now: NOW })
  assert.match(requests[0], /trainNo=12951/)
  assert.match(requests[0], /date=2026-12-24/)
  assert.equal(info.train.trainNo, '12951')
  assert.equal(info.train.sourceCode, 'MMCT')
  assert.equal(info.train.destinationCode, 'NDLS')
  assert.deepEqual(info.train.classes, ['SL', '3A'])
  assert.equal(info.train.hasPantry, true)
  assert.equal(info.stops.length, 3)
  assert.equal(info.date.iso, '2026-12-24')
  assert.equal(info.date.indian, '24-12-2026')

  const defaulted = await fetchTrainSchedule('12951', undefined, { fetchImpl, now: NOW })
  assert.match(requests[1], /date=2026-12-22/)
  assert.equal(defaulted.date.iso, '2026-12-22')

  const stops = await fetchSchedule('12951', '24-12-2026', { fetchImpl, now: NOW })
  assert.equal(stops.length, 3)

  await assert.rejects(() => fetchTrainSchedule('12', undefined, { fetchImpl, now: NOW }), (error) => {
    assert.ok(error instanceof TrainApiError)
    assert.equal(error.code, 'invalid_train')
    return true
  })
  await assert.rejects(
    () => fetchTrainSchedule('12951', 'not-a-date', { fetchImpl, now: NOW }),
    (error) => error.code === 'invalid_date',
  )
  await assert.rejects(
    () => fetchTrainSchedule('12951', undefined, { fetchImpl: async () => jsonResponse({ ErrorMsg: 'No train' }), now: NOW }),
    (error) => error.code === 'not_found',
  )
  await assert.rejects(
    () => fetchSchedule('12951', undefined, { fetchImpl: async () => jsonResponse({ ErrorMsg: 'No train' }), now: NOW }),
    (error) => error instanceof PnrLookupError && error.code === 'schedule_unavailable',
  )
})

test('parseLiveStatus reads the running snapshot and validates availability', () => {
  const live = parseLiveStatus({
    trainDataFound: 'trainRunningDataFound',
    trainNo: '12951',
    trainName: 'MUMBAI RAJDHANI',
    departed: true,
    terminated: false,
    curStn: 'drl',
    curStnName: 'Derol',
    totalLateMins: '22',
    cncldFrmStn: 'mmct',
    cncldToStn: '',
    lastUpdated: '22-12-2026 10:00, (Disclaimer: sample)',
    stations: [
      {
        stnCode: 'mmct',
        stnCodeName: 'Mumbai Central',
        schArrTime: '17:00',
        schDepTime: '17:00',
        actArr: '17:10',
        actDep: '17:10',
        delayArr: '10',
        delayDep: '10',
        ExpectedPlatformNo: '4',
        dayCnt: '1',
        distance: '0',
        travelled: true,
      },
      {
        stnCode: 'DRL',
        stnCodeName: 'Derol',
        schArrTime: '23:04',
        schDepTime: '23:06',
        actArr: '23:26',
        actDep: '23:26',
        delayArr: 22,
        delayDep: 22,
        ExpectedPlatformNo: '-',
        dayCnt: 1,
        distance: 500,
        travelled: false,
      },
      { stnCode: '', stnCodeName: 'Ignored' },
    ],
  })
  assert.equal(live.trainNo, '12951')
  assert.equal(live.trainName, 'Mumbai Rajdhani')
  assert.equal(live.found, true)
  assert.equal(live.departed, true)
  assert.equal(live.currentCode, 'DRL')
  assert.equal(live.currentName, 'Derol')
  assert.equal(live.delayMins, 22)
  assert.equal(live.cancelledFrom, 'MMCT')
  assert.equal(live.lastUpdated, '22-12-2026 10:00')
  assert.equal(live.stations.length, 2)
  assert.equal(live.stations[0].code, 'MMCT')
  assert.equal(live.stations[0].delayDep, 10)
  assert.equal(live.stations[0].travelled, true)
  assert.equal(live.stations[1].platform, '-')

  // Payload wrapped under `data` is unwrapped when there is no top-level trainNo.
  const wrapped = parseLiveStatus({
    data: {
      trainDataFound: 'trainRunningDataFound',
      trainNo: '12345',
      stations: [{ stnCode: 'AAA' }],
    },
  })
  assert.equal(wrapped.trainNo, '12345')

  assert.throws(
    () => parseLiveStatus({ trainDataFound: 'notFound' }),
    (error) => error instanceof TrainApiError && error.code === 'no_data',
  )
})

test('fetchLiveStatus builds the request and maps errors', async () => {
  const requests = []
  const fetchImpl = async (url) => {
    requests.push(url)
    return jsonResponse({
      trainDataFound: 'trainRunningDataFound',
      trainNo: '12951',
      curStn: 'DRL',
      curStnName: 'Derol',
      stations: [{ stnCode: 'DRL' }],
    })
  }
  const live = await fetchLiveStatus('12951', '24-12-2026', { fetchImpl, now: NOW })
  assert.match(requests[0], /trainno=12951/)
  assert.match(requests[0], /doj=24-12-2026/)
  assert.match(requests[0], /session=[0-9a-f]{32}/)
  assert.equal(live.date.iso, '2026-12-24')
  assert.equal(live.currentCode, 'DRL')

  await assert.rejects(() => fetchLiveStatus('12', undefined, { fetchImpl, now: NOW }), (error) => error.code === 'invalid_train')
  await assert.rejects(() => fetchLiveStatus('12951', 'bad', { fetchImpl, now: NOW }), (error) => error.code === 'invalid_date')
})

test('fetchTrainsBetween normalises availability, fare and failures', async () => {
  const requests = []
  const fetchImpl = async (url) => {
    requests.push(url)
    return jsonResponse({
      data: {
        trainList: [
          {
            trainNumber: '12002',
            trainName: 'SHATABDI EXP',
            fromStnCode: 'ndls',
            fromStnName: 'NEW DELHI',
            toStnCode: 'bpl',
            toStnName: 'BHOPAL',
            departureTime: '06:00',
            arrivalTime: '14:00',
            duration: 480,
            distance: 700,
            avlClasses: ['EC', 'CC'],
            availabilityCache: {
              CC: {
                availabilityDisplayName: 'AVL 10',
                predictionPercentage: '95',
                fare: '₹1200',
                quota: 'gn',
                confirmTktStatus: 'AVAILABLE',
              },
              EC: {
                availability: 'WL1',
                predictionPercentage: 40,
                fare: '2200',
              },
            },
          },
          { trainNumber: 'bad' },
        ],
      },
    })
  }
  const result = await fetchTrainsBetween('ndls', 'bpl', '24-12-2026', { fetchImpl, now: NOW })
  assert.match(requests[0], /sourceStationCode=NDLS/)
  assert.match(requests[0], /destinationStationCode=BPL/)
  assert.match(requests[0], /dateOfJourney=24-12-2026/)
  assert.equal(result.date.iso, '2026-12-24')
  assert.equal(result.source.code, 'NDLS')
  assert.equal(result.source.name, 'New Delhi')
  assert.equal(result.destination.code, 'BPL')
  assert.equal(result.destination.name, 'Bhopal')
  assert.equal(result.trains.length, 1)
  const train = result.trains[0]
  assert.equal(train.trainNumber, '12002')
  assert.equal(train.trainName, 'Shatabdi Exp')
  assert.deepEqual(train.classes.map((entry) => entry.code), ['CC', 'EC'])
  assert.deepEqual(train.classes[0], {
    code: 'CC',
    availability: 'AVL 10',
    prediction: '',
    chance: 95,
    status: 'AVAILABLE',
    fare: '1200',
    quota: 'GN',
  })
  assert.equal(train.classes[1].availability, 'WL1')
  assert.equal(train.classes[1].chance, 40)

  await assert.rejects(() => fetchTrainsBetween('N', 'BPL', '24-12-2026', { fetchImpl, now: NOW }), (error) => error.code === 'invalid_station')
  await assert.rejects(() => fetchTrainsBetween('NDLS', 'BPL', 'bad', { fetchImpl, now: NOW }), (error) => error.code === 'invalid_date')
  await assert.rejects(
    () =>
      fetchTrainsBetween('NDLS', 'BPL', '24-12-2026', {
        fetchImpl: async () => jsonResponse({ error: { message: 'Journey date is in the past' } }, 400),
        now: NOW,
      }),
    (error) => error instanceof TrainApiError && error.code === 'date_in_past',
  )
  await assert.rejects(
    () =>
      fetchTrainsBetween('NDLS', 'BPL', '24-12-2026', {
        fetchImpl: async () => jsonResponse({ error: { message: 'Invalid station code' } }, 400),
        now: NOW,
      }),
    (error) => error.code === 'invalid_station',
  )
})

test('searchStations normalises, dedupes and resolveStation prefers exact codes', async () => {
  const fetchImpl = async (url) => {
    assert.match(url, /searchString=(Delhi|dlI)/)
    return jsonResponse({
      data: {
        stationList: [
          { stationCode: 'DLI', stationName: 'DELHI - ALL STATIONS', city: 'NEW DELHI', state: 'DELHI', majorStn: true },
          { stationCode: 'DLI', stationName: 'OLD DELHI', city: 'NEW DELHI', state: 'DELHI' },
          { stationCode: 'NDLS', stationName: 'NEW DELHI', city: 'NEW DELHI', state: 'DELHI' },
          { stationCode: '', stationName: 'Ignored' },
        ],
      },
    })
  }
  const stations = await searchStations('Delhi', { fetchImpl })
  assert.equal(stations.length, 2)
  assert.deepEqual(stations[0], {
    code: 'DLI',
    name: 'Old Delhi',
    city: 'New Delhi',
    state: 'Delhi',
    major: false,
  })
  assert.equal(stations[1].code, 'NDLS')
  assert.equal(stations[1].name, 'New Delhi')

  assert.deepEqual(await resolveStation('dlI', { fetchImpl }), stations[0])
  const fallback = await resolveStation('Delhi', {
    fetchImpl: async () =>
      jsonResponse({ data: { stationList: [{ stationCode: 'BCT', stationName: 'MUMBAI CENTRAL' }] } }),
  })
  assert.equal(fallback.code, 'BCT')
  assert.equal(await resolveStation('  '), null)
  assert.equal(await resolveStation('Nowhere', { fetchImpl: async () => jsonResponse({ data: { stationList: [] } }) }), null)
  await assert.rejects(() => searchStations('  '), (error) => error.code === 'invalid_query')
})

test('parseStationBoardHtml and fetchStationBoard parse the public board page', async () => {
  const html = `<!doctype html><html><head>
    <title>Trains running from or to New Delhi (NDLS) in the next 4 hours</title></head>
    <body><h1>Live Station New Delhi (NDLS)</h1>
    <table>
      <tr><th>Train No</th><th>Train Name</th><th>Sch Arr</th></tr>
      <tr>
        <td>2802</td><td>PURSHOTTAM SPL</td><td>SRC</td><td>22:40</td>
        <td>SRC</td><td>23:00</td><td>00:20</td><td>3</td>
      </tr>
      <tr>
        <td>2582</td><td>BSBS &amp; FESTVL</td><td>--</td><td>22:50</td>
        <td>--</td><td>22:50</td><td>00:00</td><td>-</td>
      </tr>
      <tr><td>bad</td><td>Not a train</td><td>a</td><td>b</td><td>c</td><td>d</td><td>e</td><td>f</td></tr>
    </table></body></html>`

  const board = parseStationBoardHtml(html, { hours: 2, fallbackCode: 'OLD' })
  assert.equal(board.stationCode, 'NDLS')
  assert.equal(board.stationName, 'New Delhi')
  assert.equal(board.hours, 2)
  assert.equal(board.trains.length, 2)
  assert.deepEqual(board.trains[0], {
    trainNo: '2802',
    trainName: 'Purshottam Spl',
    schArr: 'SRC',
    schDep: '22:40',
    expArr: 'SRC',
    expDep: '23:00',
    delay: '00:20',
    platform: '3',
  })
  assert.equal(board.trains[1].trainName, 'Bsbs & Festvl')
  assert.equal(board.trains[1].platform, '-')

  const fallbackBoard = parseStationBoardHtml('<h1>Board</h1>', { hours: 9, fallbackCode: 'ndls' })
  assert.equal(fallbackBoard.stationCode, 'NDLS')
  assert.equal(fallbackBoard.hours, 4)
  assert.equal(fallbackBoard.trains.length, 0)

  const requests = []
  const fetched = await fetchStationBoard('ndls', {
    hours: 2,
    fetchImpl: async (url) => {
      requests.push(url)
      return new Response(html, { status: 200 })
    },
  })
  assert.match(requests[0], /sourcestation=NDLS/)
  assert.match(requests[0], /hours=2/)
  assert.equal(fetched.trains.length, 2)

  await assert.rejects(() => fetchStationBoard('bad code'), (error) => error.code === 'invalid_station')
  await assert.rejects(
    () => fetchStationBoard('NDLS', { fetchImpl: async () => new Response('', { status: 500 }) }),
    (error) => error.code === 'unavailable',
  )
  await assert.rejects(
    () => fetchStationBoard('NDLS', { fetchImpl: async () => new Response('<html>empty</html>', { status: 200 }) }),
    (error) => error.code === 'unavailable',
  )
})
