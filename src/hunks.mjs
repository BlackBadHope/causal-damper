export function parseDetailedHunks(patch) {
  if (!patch || typeof patch !== 'string') return [];
  const hunks = [];
  const re = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;
  let m;
  while ((m = re.exec(patch)) !== null) {
    const oldStart = Number(m[1]);
    const oldLen = m[2] === undefined ? 1 : Number(m[2]);
    const newStart = Number(m[3]);
    const newLen = m[4] === undefined ? 1 : Number(m[4]);
    hunks.push({
      oldStart,
      oldLen,
      newStart,
      newLen,
      oldRange: [oldStart, oldStart + Math.max(1, oldLen)],
      newRange: [newStart, newStart + Math.max(1, newLen)],
      delta: newLen - oldLen,
    });
  }
  return hunks;
}

export function parseHunkRanges(patch) {
  return parseDetailedHunks(patch).map((h) => h.newRange);
}

export function hunksOverlap(rA, rB, pad = 5) {
  for (const [s1, e1] of rA) {
    for (const [s2, e2] of rB) {
      if (s1 - pad <= e2 && s2 - pad <= e1) return true;
    }
  }
  return false;
}

function projectPoint(line, sortedHunks) {
  let offset = 0;
  for (const h of sortedHunks) {
    if (h.oldLen === 0) {
      if (h.oldStart === 0 || h.oldStart < line) {
        offset += h.delta;
      } else {
        break;
      }
      continue;
    }
    const oldEnd = h.oldStart + h.oldLen;
    if (oldEnd <= line) {
      offset += h.delta;
    } else if (h.oldStart <= line && line < oldEnd) {
      const rel = line - h.oldStart;
      return h.newStart + Math.min(rel, Math.max(0, h.newLen));
    } else {
      break;
    }
  }
  return Math.max(1, line + offset);
}

export function projectRangesForward(ranges, interveningHunksList = []) {
  let current = ranges.map(([s, e]) => [s, e]);
  for (const hunks of interveningHunksList) {
    if (!Array.isArray(hunks) || hunks.length === 0) continue;
    const sorted = [...hunks].sort((a, b) => a.oldStart - b.oldStart);
    current = current.map(([s, e]) => {
      const ns = projectPoint(s, sorted);
      const lastLine = e > s ? e - 1 : s;
      const ne = Math.max(ns + 1, projectPoint(lastLine, sorted) + 1);
      return [ns, ne];
    });
  }
  return current;
}

export function comparePrFileHunks(
  hunksA,
  hunksB,
  interveningHunksList = [],
  { sameBaseSha = false, pad = 5 } = {},
) {
  if (!Array.isArray(hunksA) || !Array.isArray(hunksB) || hunksA.length === 0 || hunksB.length === 0) {
    return false;
  }
  if (sameBaseSha) {
    return hunksOverlap(
      hunksA.map((h) => h.oldRange),
      hunksB.map((h) => h.oldRange),
      pad,
    );
  }
  const projectedA = projectRangesForward(
    hunksA.map((h) => h.newRange),
    interveningHunksList,
  );
  return hunksOverlap(
    projectedA,
    hunksB.map((h) => h.oldRange),
    pad,
  );
}
