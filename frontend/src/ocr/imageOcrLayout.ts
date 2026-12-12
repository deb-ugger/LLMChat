export type BBoxLine = {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  confidence: number;
  /** height of the last physical line in this box (for merge threshold) */
  lineH: number;
};

/**
 * Repair fragments on the same physical line and OCR subscripts. Keeping
 * vertical neighbors separate is important for menus, subtitles and code.
 */
export function repairPaddleLines(lines: BBoxLine[]): BBoxLine[] {
  const source = lines
    .map((line) => ({
      ...line,
      text: line.text.replace(/^T\{(\d)$/, "T$1"),
    }));
  const consumed = new Set<number>();

  source.forEach((fragment, fragmentIndex) => {
    const digit = fragment.text.match(/^([0-9])$/)?.[1];
    if (!digit) return;
    const fragmentH = Math.max(1, fragment.y1 - fragment.y0);
    const fragmentCy = (fragment.y0 + fragment.y1) / 2;
    let bestIndex = -1;
    let bestDistance = Number.POSITIVE_INFINITY;

    source.forEach((candidate, candidateIndex) => {
      if (candidateIndex === fragmentIndex || !/^T(?:\d)?(?::|$)/.test(candidate.text)) {
        return;
      }
      const candidateH = Math.max(1, candidate.y1 - candidate.y0);
      const candidateCy = (candidate.y0 + candidate.y1) / 2;
      const nearPrefix =
        fragment.x0 >= candidate.x0 - candidateH * 0.15 &&
        fragment.x1 <= candidate.x0 + candidateH * 2.2;
      const sameBand =
        Math.abs(fragmentCy - candidateCy) <= Math.max(candidateH, fragmentH) * 0.7;
      if (!nearPrefix || !sameBand || fragmentH > candidateH * 0.85) return;
      const distance = Math.abs(fragmentCy - candidateCy) + Math.abs(fragment.x0 - candidate.x0);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = candidateIndex;
      }
    });

    if (bestIndex < 0) return;
    const candidate = source[bestIndex];
    if (!new RegExp(`^T${digit}(?::|$)`).test(candidate.text)) {
      candidate.text = candidate.text.replace(/^T(?=:|$)/, `T${digit}`);
    }
    candidate.x0 = Math.min(candidate.x0, fragment.x0);
    candidate.y0 = Math.min(candidate.y0, fragment.y0);
    candidate.x1 = Math.max(candidate.x1, fragment.x1);
    candidate.y1 = Math.max(candidate.y1, fragment.y1);
    consumed.add(fragmentIndex);
  });

  // A low detection threshold helps recover T₂/T₃, but may also expose a tiny
  // duplicate digit from a packet/icon. Once the same digit is already part of
  // a T-label, discard only the much smaller isolated duplicate.
  const medianHeight = [...source]
    .map((line) => Math.max(1, line.y1 - line.y0))
    .sort((a, b) => a - b)[Math.floor(source.length / 2)] || 1;
  source.forEach((fragment, index) => {
    if (consumed.has(index) || !/^\d$/.test(fragment.text)) return;
    const hasMatchingLabel = source.some(
      (candidate, candidateIndex) =>
        candidateIndex !== index &&
        new RegExp(`^T${fragment.text}(?::|$)`).test(candidate.text),
    );
    const fragmentH = Math.max(1, fragment.y1 - fragment.y0);
    if (hasMatchingLabel && fragmentH < medianHeight * 0.75) {
      consumed.add(index);
    }
  });

  const sorted = source
    .filter((_, index) => !consumed.has(index))
    .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const repaired: BBoxLine[] = [];
  // The detection result is sorted by rows, so a multi-column layout arrives
  // as A1, B1, C1, A2, B2, C2. Track the last physical line of every group
  // and find the nearest compatible group in 2D instead of considering only
  // the previous array item.
  const groupTails: BBoxLine[] = [];
  for (const line of sorted) {
    const lineH = Math.max(8, line.lineH || line.y1 - line.y0);
    const technicalToken = /^(?:\d+|T\d*|[A-Z])$/.test(line.text);
    const startsNewEntry = /^T(?:\d+)?\s*[:：]/.test(line.text);
    let bestGroup = -1;
    let bestScore = Number.POSITIVE_INFINITY;

    if (!technicalToken && !startsNewEntry) {
      repaired.forEach((_, groupIndex) => {
        const tail = groupTails[groupIndex];
        const tailH = Math.max(8, tail.lineH || tail.y1 - tail.y0);
        const refH = Math.max(tailH, lineH);
        const heightRatio = lineH / tailH;
        const comparableLineHeight = heightRatio >= 0.55 && heightRatio <= 1.8;
        const tailCy = (tail.y0 + tail.y1) / 2;
        const lineCy = (line.y0 + line.y1) / 2;
        const horizontalGap = line.x0 - tail.x1;
        const samePhysicalLine =
          comparableLineHeight &&
          Math.abs(lineCy - tailCy) < refH * 0.55 &&
          horizontalGap >= -lineH &&
          horizontalGap < tailH * 1.6;
        if (!samePhysicalLine) return;

        const score =
          Math.abs(lineCy - tailCy) + Math.max(0, horizontalGap) * 0.2;
        if (score < bestScore) {
          bestScore = score;
          bestGroup = groupIndex;
        }
      });
    }

    if (bestGroup >= 0) {
      const previous = repaired[bestGroup];
      previous.text = `${previous.text} ${line.text}`.replace(/\s+/g, " ").trim();
      previous.x0 = Math.min(previous.x0, line.x0);
      previous.y0 = Math.min(previous.y0, line.y0);
      previous.x1 = Math.max(previous.x1, line.x1);
      previous.y1 = Math.max(previous.y1, line.y1);
      previous.confidence = Math.min(previous.confidence, line.confidence);
      previous.lineH = lineH;
      groupTails[bestGroup] = { ...line, lineH };
    } else {
      repaired.push({ ...line });
      groupTails.push({ ...line, lineH });
    }
  }
  // Recover a missing subscript only when the surrounding OCR entries prove a
  // simple numbered sequence (for example T:, T2:, T3:, T: -> T1..T4).
  const entries = repaired
    .map((line, index) => {
      const match = line.text.match(/^T(\d)?\s*[:：]/);
      return match ? { index, digit: match[1] ? Number(match[1]) : null } : null;
    })
    .filter((entry): entry is { index: number; digit: number | null } => entry !== null);
  if (entries.filter((entry) => entry.digit !== null).length >= 2) {
    entries.forEach((entry, position) => {
      if (entry.digit !== null) return;
      const previous = [...entries.slice(0, position)]
        .reverse()
        .find((candidate) => candidate.digit !== null)?.digit ?? undefined;
      const next = entries
        .slice(position + 1)
        .find((candidate) => candidate.digit !== null)?.digit ?? undefined;
      const inferred =
        next !== undefined && next > 1
          ? next - 1
          : previous !== undefined && previous < 9
            ? previous + 1
            : null;
      if (inferred !== null) {
        repaired[entry.index].text = repaired[entry.index].text.replace(
          /^T(?=\s*[:：])/,
          `T${inferred}`,
        );
      }
    });
  }
  return repaired;
}

export function groupMangaRegions(lines: BBoxLine[]): BBoxLine[] {
  if (lines.length < 2) return lines;
  const parent = lines.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const join = (left: number, right: number) => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent[b] = a;
  };

  for (let i = 0; i < lines.length; i += 1) {
    for (let j = i + 1; j < lines.length; j += 1) {
      const a = lines[i];
      const b = lines[j];
      const aw = Math.max(1, a.x1 - a.x0);
      const ah = Math.max(1, a.y1 - a.y0);
      const bw = Math.max(1, b.x1 - b.x0);
      const bh = Math.max(1, b.y1 - b.y0);
      const xOverlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const yOverlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      const xGap = Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1));
      const yGap = Math.max(0, Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1));
      const bothVertical = ah > aw * 1.15 && bh > bw * 1.15;
      const verticalColumns =
        bothVertical &&
        yOverlap >= Math.min(ah, bh) * 0.32 &&
        xGap <= Math.max(18, Math.min(ah, bh) * 0.22);
      const horizontalLines =
        !bothVertical &&
        xOverlap >= Math.min(aw, bw) * 0.25 &&
        yGap <= Math.max(14, Math.min(ah, bh) * 1.15);
      const boxesOverlap = xOverlap > 0 && yOverlap > 0;
      if (verticalColumns || horizontalLines || boxesOverlap) join(i, j);
    }
  }

  const groups = new Map<number, BBoxLine[]>();
  lines.forEach((line, index) => {
    const root = find(index);
    const group = groups.get(root) ?? [];
    group.push(line);
    groups.set(root, group);
  });

  return Array.from(groups.values())
    .map((group) => ({
      text: group.map((line) => line.text).join(""),
      confidence:
        group.reduce((sum, line) => sum + line.confidence, 0) / group.length,
      x0: Math.min(...group.map((line) => line.x0)),
      y0: Math.min(...group.map((line) => line.y0)),
      x1: Math.max(...group.map((line) => line.x1)),
      y1: Math.max(...group.map((line) => line.y1)),
      lineH: Math.max(...group.map((line) => line.lineH)),
    }))
    .sort((a, b) => {
      const overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      const minHeight = Math.min(a.y1 - a.y0, b.y1 - b.y0);
      return overlap >= minHeight * 0.3 ? b.x0 - a.x0 : a.y0 - b.y0;
    });
}
