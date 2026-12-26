const circuit = {
  dummy: G => ({ grams: G.pick([G.int(-5, 0), G.int(1, 9000), G.int(1, 9000), G.int(1, 9000), G.int(1, 30000)]), zone: G.pick(['LOCAL', 'NATIONAL', 'REMOTE', 'IT', 'FR', null]), parcels: G.pick([-1, 0, 1, 2, 3, G.int(1, 9), G.int(1, 50000000)]) }),
  flow: [
    { id: 'bad', kind: 'if', title: 'Weight or count invalid?', lines: [13, 13], jsLines: [4, 4], reads: ['grams', 'parcels'], test: s => s.grams <= 0 || s.parcels < 0,
      yes: [{ id: 'reject', kind: 'raise', title: 'Reject the parcel', lines: [14, 14], jsLines: [5, 5], error: (s, T) => T.error('IllegalArgumentException', 'invalid parcel') }] },
    { id: 'per', kind: 'step', title: 'Weight per parcel', info: 'Whole-number division: decimals are dropped.', lines: [16, 16], jsLines: [7, 7], reads: ['grams', 'parcels'], writes: ['perParcel'], run: (s, T) => { s.perParcel = T.idiv(s.grams, s.parcels); } },
    { id: 'zero', kind: 'step', title: 'Start price at 0', lines: [17, 17], jsLines: [8, 8], writes: ['cents'], run: s => { s.cents = 0; } },
    { id: 'zone', kind: 'switch', title: 'Which zone?', lines: [18, 18], jsLines: [9, 10], reads: ['zone'],
      pick: (s, T) => { if (s.zone === null) throw T.error('NullPointerException'); return ['REMOTE', 'NATIONAL', 'LOCAL'].includes(s.zone) ? s.zone : 'other'; },
      cases: {
        NATIONAL: [{ id: 'nat', kind: 'step', title: 'Add national fee', lines: [22, 24], jsLines: [14, 16], reads: ['cents'], writes: ['cents'], run: (s, T) => { s.cents = T.i32(s.cents + 250); } }],
        REMOTE: [
          { id: 'rem', kind: 'step', title: 'Add remote fee', lines: [19, 21], jsLines: [11, 13], reads: ['cents'], writes: ['cents'], run: (s, T) => { s.cents = T.i32(s.cents + 500); } },
          { id: 'rem2', kind: 'step', title: 'Add national fee too', info: 'There is no break, so REMOTE continues into NATIONAL.', lines: [22, 24], jsLines: [14, 16], reads: ['cents'], writes: ['cents'], run: (s, T) => { s.cents = T.i32(s.cents + 250); } }],
        LOCAL: [{ id: 'loc', kind: 'step', title: 'Add local fee', lines: [25, 27], jsLines: [17, 19], reads: ['cents'], writes: ['cents'], run: (s, T) => { s.cents = T.i32(s.cents + 100); } }],
        other: [{ id: 'rate', kind: 'call', title: 'Look up the country fee', lines: [28, 29], jsLines: [20, 21], target: 'rates.lookup', reads: ['zone', 'cents'], writes: ['cents'], args: s => [s.zone], dummy: () => 900, assign: (s, v, T) => { s.cents = T.i32(s.cents + v); } }],
      } },
    { id: 'left', kind: 'step', title: 'Start with the full weight', lines: [31, 31], jsLines: [23, 23], reads: ['perParcel'], writes: ['left'], run: s => { s.left = s.perParcel; } },
    { id: 'kilos', kind: 'loop', title: 'While weight is left', lines: [31, 31], jsLines: [23, 23], reads: ['left'], while: s => s.left > 0,
      body: [{ id: 'kg', kind: 'step', title: 'Charge one started kilo', lines: [31, 32], jsLines: [23, 24], reads: ['cents', 'left'], writes: ['cents', 'left'], run: (s, T) => { s.cents = T.i32(s.cents + 120); s.left = T.i32(s.left - 1000); } }] },
    { id: 'ret', kind: 'return', title: 'Price for all parcels', lines: [34, 34], jsLines: [26, 26], reads: ['cents', 'parcels'], value: (s, T) => T.imul(s.cents, s.parcels) },
  ],
};
