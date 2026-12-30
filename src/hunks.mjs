export function parseHunkRanges(patch) {
  if (!patch || typeof patch !== 'string') return [];
  const ranges = [];
  const re = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;
  let m;
  while ((m = re.exec(patch)) !== null) {
    const start = Number(m[3]);
    const len = m[4] === undefined ? 1 : Number(m[4]);
    ranges.push([start, start + Math.max(1, len)]);
  }
  return ranges;
}

export function hunksOverlap(rA, rB, pad = 5) {
  for (const [s1, e1] of rA) {
    for (const [s2, e2] of rB) {
      if (s1 - pad <= e2 && s2 - pad <= e1) return true;
    }
  }
  return false;
}
