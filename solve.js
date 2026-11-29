// diff-two-texts — fast makefun-diff 1.0.0, written from scratch from the spec
// (baselines/makefun-diff/vendor/makefun-diff/index.js, read as a specification).
//
// Algorithm (per case; nothing is cached between cases):
//  1. Tokenise both texts into lines (split on '\n' only; '\r' stays part of a
//     line; a last line without '\n' is a line; empty text = 0 lines) and
//     intern each distinct line string to an Int32 id via a fresh Map.
//  2. Trim the common prefix and suffix on ids.
//  3. Anchor: lines occurring exactly once in each middle text form pairs
//     (old index, new index), sorted by old index. Compute for each pair its
//     forward and reverse LIS length (patience, O(U log U)); a pair is an
//     anchor only if it lies on *some* longest increasing subsequence AND is
//     the *only* such pair at its LIS rank — i.e. every LIS contains it.
//     Then two safety filters drop anchors the reference may not keep:
//     (a) immediate neighbours must agree in both texts (a swap with a
//     repeated line, a moved-block edge, a grown/shrunk run makes the
//     anchor unforced); (b) no line value may cross the anchor between its
//     neighbouring segments (a repeated line in the old segment left of the
//     anchor that also occurs in the new segment right of it can be matched
//     across the anchor, shortening the common subsequence if the anchor is
//     kept — the reference then moves the unique line instead, sometimes
//     dropping it entirely). Filter (b) iterates to a fixpoint.
//  4. Between consecutive anchors run the exact Myers search of the reference
//     (greedy d, diagonal k, furthest point = deletion when del/ins tie,
//     no edge-diagonal pruning, full snake) on the small segment, using
//     typed arrays and stored V-arrays with backtracking — no path objects.
//  5. If any segment looks large/ambiguous (D > 12 or either side > 150
//     lines) fall back to the exact Myers search on the whole middle text.
//  6. Emit the patch exactly as the reference: header, hunks with 3 lines
//     of context, runs merged when <= 6 kept lines apart, deletions before
//     insertions in a run, '%' after a final line without '\n'.

const KEEP = 0, DEL = 1, INS = 2;
const UNDEF = -1000000000;

// Reused flat scratch for stored V-arrays: V_d lives at VBUF[d*d .. d*d+2d]
// (sum_{i<d}(2i+1) = d^2). Grows (doubling) when a larger D is needed.
let VBUF = new Int32Array(1 << 16);
function vbufEnsure(d) {
  const need = (d + 1) * (d + 1) + 2 * d + 1;
  if (need <= VBUF.length) return;
  let cap = VBUF.length;
  while (cap < need) cap *= 2;
  const nb = new Int32Array(cap);
  nb.set(VBUF);
  VBUF = nb;
}

// LIS lengths (longest increasing subsequence ending at each position).
function lisLengths(p) {
  const n = p.length;
  const out = new Int32Array(n);
  const tails = new Int32Array(n);
  let len = 0;
  for (let i = 0; i < n; i++) {
    const v = p[i];
    let lo = 0, hi = len;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (tails[mid] < v) lo = mid + 1; else hi = mid; }
    tails[lo] = v;
    if (lo === len) len++;
    out[i] = lo + 1;
  }
  return out;
}

// Exact Myers on id slices a[a0..a0+n), b[b0..b0+m).
// Returns { runs: [[kind,count],...] in order, d: edit distance }.
// Mirrors the reference: for d=0,1,... and k=-d..d step 2, furthest x on k is
// max(del from k-1, ins from k+1), deletion on a tie; a candidate past the
// end of a text is no candidate; snake follows equal lines as far as it can.
function myersRuns(a, a0, n, b, b0, m) {
  if (n === 0 && m === 0) return { runs: [], d: 0 };
  if (n === 0) return { runs: [[INS, m]], d: m };
  if (m === 0) return { runs: [[DEL, n]], d: n };
  let D = -1, kend = 0;
  // d = 0
  {
    let x = -1, y = -1;
    while (x + 1 < n && y + 1 < m && a[a0 + x + 1] === b[b0 + y + 1]) { x++; y++; }
    VBUF[0] = x;
    if (x + 1 >= n && y + 1 >= m) return { runs: [[KEEP, n]], d: 0 };
  }
  const maxD = n + m;
  outer:
  for (let d = 1; d <= maxD; d++) {
    vbufEnsure(d);
    const base = d * d, pbase = (d - 1) * (d - 1);
    for (let k = -d; k <= d; k += 2) {
      const xpDel = (k - 1 >= -(d - 1) && k - 1 <= d - 1) ? VBUF[pbase + (k - 1) + (d - 1)] : UNDEF;
      const xpIns = (k + 1 >= -(d - 1) && k + 1 <= d - 1) ? VBUF[pbase + (k + 1) + (d - 1)] : UNDEF;
      const canDel = xpDel !== UNDEF && xpDel + 1 < n;
      const canIns = xpIns !== UNDEF && xpIns - k < m; // xpIns-(k+1)+1 < m
      if (!canDel && !canIns) { VBUF[base + k + d] = UNDEF; continue; }
      const byDel = canDel ? xpDel + 1 : -2;
      const byIns = canIns ? xpIns : -2;
      let x = byDel >= byIns ? byDel : byIns;
      let y = x - k;
      while (x + 1 < n && y + 1 < m && a[a0 + x + 1] === b[b0 + y + 1]) { x++; y++; }
      VBUF[base + k + d] = x;
      if (x + 1 >= n && y + 1 >= m) { D = d; kend = k; break outer; }
    }
  }
  if (D < 0) throw new Error('myers: no path');
  // Backtrack. At step d on diagonal k, x=V_d[k]; predecessor chosen by the
  // same tie rule on V_{d-1}; x0 = predecessor x after the edit, snake = x-x0.
  const rev = []; // [kind,count] reversed
  let k = kend;
  let x = VBUF[D * D + k + D];
  for (let d = D; d >= 1; d--) {
    const pbase = (d - 1) * (d - 1);
    const xpDel = (k - 1 >= -(d - 1) && k - 1 <= d - 1) ? VBUF[pbase + (k - 1) + (d - 1)] : UNDEF;
    const xpIns = (k + 1 >= -(d - 1) && k + 1 <= d - 1) ? VBUF[pbase + (k + 1) + (d - 1)] : UNDEF;
    const canDel = xpDel !== UNDEF && xpDel + 1 < n;
    const canIns = xpIns !== UNDEF && xpIns - k < m;
    let del;
    if (k === -d) del = false;
    else if (k === d) del = true;
    else {
      const byDel = canDel ? xpDel + 1 : -2;
      const byIns = canIns ? xpIns : -2;
      del = byDel >= byIns;
    }
    const x0 = del ? xpDel + 1 : xpIns;
    const snake = x - x0;
    if (snake > 0) rev.push([KEEP, snake]);
    rev.push(del ? [DEL, 1] : [INS, 1]);
    x = del ? xpDel : xpIns;
    k = del ? k - 1 : k + 1;
  }
  // d = 0 snake
  if (x + 1 > 0) rev.push([KEEP, x + 1]);
  // Reverse and merge adjacent same-kind runs.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const [kind, cnt] = rev[i];
    const last = runs[runs.length - 1];
    if (last && last[0] === kind) last[1] += cnt; else runs.push([kind, cnt]);
  }
  return { runs, d: D };
}

function tokenizeIds(text, map, linesOut, idsOut) {
  // Split on '\n', keeping the '\n' on every line but the last (if bare).
  let start = 0;
  const n = text.length;
  while (true) {
    const nl = text.indexOf('\n', start);
    if (nl < 0) {
      if (start < n) {
        const s = text.slice(start);
        linesOut.push(s);
        let id = map.get(s);
        if (id === undefined) { id = map.size; map.set(s, id); }
        idsOut.push(id);
      }
      break;
    }
    const s = text.slice(start, nl + 1);
    linesOut.push(s);
    let id = map.get(s);
    if (id === undefined) { id = map.size; map.set(s, id); }
    idsOut.push(id);
    start = nl + 1;
  }
}

function written(op, line, out) {
  if (line.endsWith('\n')) out.push(op + line);
  else { out.push(op + line + '\n%\n'); }
}

function emit(A, B, runs) {
  const n = A.length, m = B.length;
  const changes = [];
  let o = 0, p = 0, deleted = 0, inserted = 0;
  for (const [kind, cnt] of runs) {
    if (kind === KEEP) { o += cnt; p += cnt; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 }; changes.push(c);
    }
    if (kind === DEL) { c.dels += cnt; o += cnt; deleted += cnt; }
    else { c.ins += cnt; p += cnt; inserted += cnt; }
  }
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h && h[h.length - 1];
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0], last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) written('=', A[at], out);
      for (let i = 0; i < c.dels; i++) written('-', A[c.o + i], out);
      for (let i = 0; i < c.ins; i++) written('+', B[c.p + i], out);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) written('=', A[at], out);
  }
  return out.join('');
}

function diffIds(a, b, numIds) {
  const n = a.length, m = b.length;
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const a0 = prefix, a1 = n - suffix, b0 = prefix, b1 = m - suffix;
  const midN = a1 - a0, midM = b1 - b0;
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  if (midN === 0 && midM === 0) {
    // nothing
  } else if (midN === 0) runs.push([INS, midM]);
  else if (midM === 0) runs.push([DEL, midN]);
  else {
    // Anchor pairs: ids occurring exactly once in each middle text.
    // Ids are dense (0..numIds-1), so counts/positions are typed arrays.
    const cntA = new Int32Array(numIds), cntB = new Int32Array(numIds);
    for (let i = a0; i < a1; i++) cntA[a[i]]++;
    for (let j = b0; j < b1; j++) cntB[b[j]]++;
    const posB = new Int32Array(numIds).fill(-1);
    for (let j = b0; j < b1; j++) if (cntB[b[j]] === 1) posB[b[j]] = j;
    const pairOld = [], pairNew = [];
    for (let i = a0; i < a1; i++) {
      if (cntA[a[i]] === 1) {
        const j = posB[a[i]];
        if (j >= 0) { pairOld.push(i); pairNew.push(j); }
      }
    }
    const U = pairOld.length;
    let anchors = [];
    if (U > 0) {
      const p = new Int32Array(U);
      for (let i = 0; i < U; i++) p[i] = pairNew[i];
      const fwd = lisLengths(p);
      const q = new Int32Array(U);
      for (let i = 0; i < U; i++) q[i] = -p[U - 1 - i];
      const revQ = lisLengths(q);
      const rev = new Int32Array(U);
      for (let i = 0; i < U; i++) rev[i] = revQ[U - 1 - i];
      let L = 0;
      for (let i = 0; i < U; i++) if (fwd[i] > L) L = fwd[i];
      const rankCount = new Int32Array(L + 1);
      for (let i = 0; i < U; i++) if (fwd[i] + rev[i] - 1 === L) rankCount[fwd[i]]++;
      for (let i = 0; i < U; i++) {
        if (fwd[i] + rev[i] - 1 === L && rankCount[fwd[i]] === 1) anchors.push([pairOld[i], pairNew[i]]);
      }
      // Keep an anchor only if its immediate neighbours agree in both texts:
      // a unique line whose neighbour was moved past it (a swap with a
      // repeated line, a moved block edge, a grown/shrunk run) is not forced
      // — the reference's greedy search may keep the neighbour and move this
      // line instead. Dropping it lets the segment Myers decide exactly.
      anchors = anchors.filter(([i, j]) => {
        const up = i === 0 || j === 0 || a[i - 1] === b[j - 1];
        const down = i + 1 >= n || j + 1 >= m || a[i + 1] === b[j + 1];
        return up && down;
      });
    }
    // Segments between anchors; fall back to full Myers if any is large.
    // First, drop anchors that a repeated line can cross: if a line value in
    // the old segment left of an anchor also occurs in the new segment right
    // of it (or vice versa), keeping the anchor can shorten the common
    // subsequence — the reference's greedy search matches those repeated
    // lines across the anchor and moves the unique line instead (it may drop
    // the anchor line entirely). Iterate to a fixpoint (dropping one anchor
    // merges its segments, which can expose a crossing at a neighbour).
    const mark = new Int32Array(numIds);
    let stamp = 1;
    for (let iter = 0; iter < 4; iter++) {
      const segs0 = [];
      {
        let pO = a0, pN = b0;
        for (const [ao, bn] of anchors) { segs0.push([pO, ao, pN, bn]); pO = ao + 1; pN = bn + 1; }
        segs0.push([pO, a1, pN, b1]);
      }
      let dropped = false;
      const keep = [];
      for (let k = 0; k < anchors.length; k++) {
        const L = segs0[k], R = segs0[k + 1];
        let cross = false;
        stamp++;
        for (let y = R[2]; y < R[3]; y++) mark[b[y]] = stamp;
        for (let x = L[0]; x < L[1] && !cross; x++) if (mark[a[x]] === stamp) cross = true;
        if (!cross) {
          stamp++;
          for (let y = L[2]; y < L[3]; y++) mark[b[y]] = stamp;
          for (let x = R[0]; x < R[1] && !cross; x++) if (mark[a[x]] === stamp) cross = true;
        }
        if (cross) dropped = true; else keep.push(anchors[k]);
      }
      anchors = keep;
      if (!dropped) break;
    }
    let risky = false;
    let prevO = a0, prevN = b0;
    const segs = [];
    for (const [ao, bn] of anchors) {
      segs.push([prevO, ao, prevN, bn]);
      prevO = ao + 1; prevN = bn + 1;
    }
    segs.push([prevO, a1, prevN, b1]);
    for (const [x0, x1, y0, y1] of segs) {
      const dn = x1 - x0, dm = y1 - y0;
      if (dn > 150 || dm > 150) { risky = true; break; }
    }
    if (risky) {
      const r = myersRuns(a, a0, midN, b, b0, midM);
      runs.push(...r.runs);
    } else {
      for (let s = 0; s < segs.length; s++) {
        const [x0, x1, y0, y1] = segs[s];
        const dn = x1 - x0, dm = y1 - y0;
        if (dn === 0 && dm === 0) { /* empty */ }
        else if (dn === 0) runs.push([INS, dm]);
        else if (dm === 0) runs.push([DEL, dn]);
        else {
          const r = myersRuns(a, x0, dn, b, y0, dm);
          runs.push(...r.runs);
        }
        if (s < anchors.length) runs.push([KEEP, 1]);
      }
    }
  }
  if (suffix > 0) runs.push([KEEP, suffix]);
  return runs;
}

export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const map = new Map();
  const A = [], B = [];
  const aIds = [], bIds = [];
  tokenizeIds(input.old, map, A, aIds);
  tokenizeIds(input.new, map, B, bIds);
  const a = Int32Array.from(aIds), b = Int32Array.from(bIds);
  return emit(A, B, diffIds(a, b, map.size));
}

// Full exact Myers on the whole middle (no LIS anchors) — test/fallback path.
export function runFull(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const map = new Map();
  const A = [], B = [];
  const aIds = [], bIds = [];
  tokenizeIds(input.old, map, A, aIds);
  tokenizeIds(input.new, map, B, bIds);
  const a = Int32Array.from(aIds), b = Int32Array.from(bIds);
  const n = a.length, m = b.length;
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  const r = myersRuns(a, prefix, n - suffix - prefix, b, prefix, m - suffix - prefix);
  runs.push(...r.runs);
  if (suffix > 0) runs.push([KEEP, suffix]);
  return emit(A, B, runs);
}
