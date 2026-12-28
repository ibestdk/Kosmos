export type DiffRow = {
  kind: "context" | "add" | "remove";
  leftLine: number | null;
  rightLine: number | null;
  text: string;
};

export type LineDiffResult = {
  added: number;
  removed: number;
  unchanged: number;
  identical: boolean;
  rows: DiffRow[];
};

export type SideBySideRow = {
  leftLine: number | null;
  leftText: string;
  leftKind: "context" | "remove" | "empty";
  rightLine: number | null;
  rightText: string;
  rightKind: "context" | "add" | "empty";
};

export function computeLineDiff(beforeText: string, afterText: string): LineDiffResult {
  const a = beforeText.replace(/\r\n/g, "\n").split("\n");
  const b = afterText.replace(/\r\n/g, "\n").split("\n");
  const m = a.length;
  const n = b.length;

  // For very large configs (>600 lines each), use fast prefix/suffix trim + greedy fallback
  if (m * n > 360_000) {
    const rows: DiffRow[] = [];
    let i = 0;
    let j = 0;
    let added = 0;
    let removed = 0;
    let unchanged = 0;
    while (i < m || j < n) {
      if (i < m && j < n && a[i] === b[j]) {
        rows.push({ kind: "context", leftLine: i + 1, rightLine: j + 1, text: a[i] });
        unchanged++;
        i++;
        j++;
      } else {
        if (i < m) {
          rows.push({ kind: "remove", leftLine: i + 1, rightLine: null, text: a[i] });
          removed++;
          i++;
        }
        if (j < n) {
          rows.push({ kind: "add", leftLine: null, rightLine: j + 1, text: b[j] });
          added++;
          j++;
        }
      }
    }
    return { added, removed, unchanged, identical: added === 0 && removed === 0, rows };
  }

  // Exact LCS DP table
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  let unchanged = 0;

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      rows.push({ kind: "context", leftLine: i + 1, rightLine: j + 1, text: a[i] });
      unchanged++;
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      rows.push({ kind: "remove", leftLine: i + 1, rightLine: null, text: a[i] });
      removed++;
      i++;
    } else {
      rows.push({ kind: "add", leftLine: null, rightLine: j + 1, text: b[j] });
      added++;
      j++;
    }
  }
  while (i < m) {
    rows.push({ kind: "remove", leftLine: i + 1, rightLine: null, text: a[i] });
    removed++;
    i++;
  }
  while (j < n) {
    rows.push({ kind: "add", leftLine: null, rightLine: j + 1, text: b[j] });
    added++;
    j++;
  }

  return { added, removed, unchanged, identical: added === 0 && removed === 0, rows };
}

export function buildSideBySideRows(rows: DiffRow[]): SideBySideRow[] {
  const out: SideBySideRow[] = [];
  let idx = 0;
  while (idx < rows.length) {
    const r = rows[idx];
    if (r.kind === "context") {
      out.push({
        leftLine: r.leftLine,
        leftText: r.text,
        leftKind: "context",
        rightLine: r.rightLine,
        rightText: r.text,
        rightKind: "context",
      });
      idx++;
      continue;
    }

    const removes: DiffRow[] = [];
    const adds: DiffRow[] = [];
    while (idx < rows.length && rows[idx].kind !== "context") {
      if (rows[idx].kind === "remove") removes.push(rows[idx]);
      else adds.push(rows[idx]);
      idx++;
    }

    const maxLen = Math.max(removes.length, adds.length);
    for (let k = 0; k < maxLen; k++) {
      const rem = removes[k];
      const add = adds[k];
      out.push({
        leftLine: rem?.leftLine ?? null,
        leftText: rem?.text ?? "",
        leftKind: rem ? "remove" : "empty",
        rightLine: add?.rightLine ?? null,
        rightText: add?.text ?? "",
        rightKind: add ? "add" : "empty",
      });
    }
  }
  return out;
}
