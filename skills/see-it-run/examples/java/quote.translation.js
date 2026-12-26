const CENTS_PER_KG = 120;

function quote(grams, zone, parcels) {
  if (grams <= 0 || parcels < 0) {
    throw T.error('IllegalArgumentException', 'invalid parcel');
  }
  const perParcel = T.idiv(grams, parcels);
  let cents = 0;
  if (zone === null) throw T.error('NullPointerException');
  switch (zone) {
    case 'REMOTE':
      cents = T.i32(cents + 500);
      // falls through: remote also pays the national fee
    case 'NATIONAL':
      cents = T.i32(cents + 250);
      break;
    case 'LOCAL':
      cents = T.i32(cents + 100);
      break;
    default:
      cents = T.i32(cents + rates.lookup(zone));
  }
  for (let left = perParcel; left > 0; left = T.i32(left - 1000)) {
    cents = T.i32(cents + CENTS_PER_KG);
  }
  return T.imul(cents, parcels);
}
