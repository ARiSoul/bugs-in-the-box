/**
 * Glicko-2 (Mark Glickman, "Example of the Glicko-2 system", 2013): a player's rating, how sure the system is of it (its
 * deviation, RD) and how much it is taken to move (its volatility). Pure: a rating after a set of games, and how its
 * deviation grows over periods without any. Ratings on the usual scale (1500); worked on Glicko-2's own inside.
 */
export interface Rating {
  readonly rating: number;
  readonly rd: number;
  readonly vol: number;
}

/** A game against one opponent: their rating and deviation, and the score (1 won, 0.5 even, 0 lost). */
export interface Game {
  readonly rating: number;
  readonly rd: number;
  readonly score: number;
}

const SCALE = 173.7178;
const EPSILON = 0.000001;

const g = (phi: number): number => 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
const expect = (mu: number, muJ: number, phiJ: number): number => 1 / (1 + Math.exp(-g(phiJ) * (mu - muJ)));

/** A rating after `games` of one period (`tau`: how fast volatility may change). With none, only its deviation grows. */
export function rate(r: Rating, games: readonly Game[], tau: number): Rating {
  const mu = (r.rating - 1500) / SCALE;
  const phi = r.rd / SCALE;
  if (games.length === 0) return { ...r, rd: Math.sqrt(phi * phi + r.vol * r.vol) * SCALE };
  let vInv = 0;
  let sum = 0;
  for (const q of games) {
    const muJ = (q.rating - 1500) / SCALE;
    const phiJ = q.rd / SCALE;
    const e = expect(mu, muJ, phiJ);
    vInv += g(phiJ) * g(phiJ) * e * (1 - e);
    sum += g(phiJ) * (q.score - e);
  }
  const v = 1 / vInv;
  const delta = v * sum;
  // (the new volatility: Illinois' way to the root of f)
  const a = Math.log(r.vol * r.vol);
  const f = (x: number): number => {
    const ex = Math.exp(x);
    return (ex * (delta * delta - phi * phi - v - ex)) / (2 * (phi * phi + v + ex) ** 2) - (x - a) / (tau * tau);
  };
  let A = a;
  let B: number;
  if (delta * delta > phi * phi + v) B = Math.log(delta * delta - phi * phi - v);
  else {
    let k = 1;
    while (f(a - k * tau) < 0) k++;
    B = a - k * tau;
  }
  let fA = f(A);
  let fB = f(B);
  for (let n = 0; n < 100 && Math.abs(B - A) > EPSILON; n++) {
    const C = A + ((A - B) * fA) / (fB - fA);
    const fC = f(C);
    if (fC * fB <= 0) {
      A = B;
      fA = fB;
    } else fA /= 2;
    B = C;
    fB = fC;
  }
  const vol = Math.exp(A / 2);
  const phiStar = Math.sqrt(phi * phi + vol * vol);
  const phiNew = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const muNew = mu + phiNew * phiNew * sum;
  return { rating: muNew * SCALE + 1500, rd: phiNew * SCALE, vol };
}

/** Its deviation after `periods` without games, no more than `most` (a new player's). */
export function idle(r: Rating, periods: number, most: number): Rating {
  let rd = r.rd;
  for (let k = 0; k < periods && rd < most; k++) rd = Math.sqrt(rd * rd + (r.vol * SCALE) ** 2);
  return { ...r, rd: Math.min(rd, most) };
}

/**
 * A match of several sides as games between each pair (by where each finished: earlier out, lower): for each player,
 * a score against every other (1 above them, 0.5 level, 0 below). `places[i]`: player i's place (1 the winner).
 */
export function pairs(places: readonly number[]): number[][] {
  return places.map((p, i) => places.map((q, j) => (i === j ? -1 : p < q ? 1 : p === q ? 0.5 : 0)));
}
