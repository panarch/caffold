// A line of code as it stands on screen, with the rows it takes when wrapped.
export interface MinimapLine {
  text: string;
  rows: number;
  added: boolean;
}

// A bar's place across the map, as shares of its width.
export interface MinimapBar {
  start: number;
  length: number;
  added: boolean;
}

// The columns a full-width bar stands for. Longer rows end at the map's edge.
const MAX_COLUMNS = 92;

// The code in miniature: one bar for each row on screen. When there are more
// rows than bars, neighbors share one, and it draws an added row among them
// rather than the first.
export function minimapBars(
  lines: MinimapLine[],
  maxBars: number,
): MinimapBar[] {
  const rows = lines.flatMap(screenRows);
  const columns = rows.reduce((most, { end }) => Math.max(most, end), 1);
  const count = Math.min(rows.length, maxBars);

  return Array.from({ length: count }, (_, index) => {
    const shared = rows.slice(
      Math.floor((index * rows.length) / count),
      Math.floor(((index + 1) * rows.length) / count),
    );
    const { start, end, added } = shared.find((row) => row.added) ?? shared[0];

    return { start: start / columns, length: (end - start) / columns, added };
  });
}

// The columns each row of a line covers, its text spread evenly over them.
function screenRows(line: MinimapLine) {
  const text = line.text.replaceAll("\t", "    ");
  const size = Math.ceil(text.length / line.rows);

  return Array.from({ length: line.rows }, (_, index) => {
    const row = text.slice(index * size, (index + 1) * size).trimEnd();

    return {
      start: Math.min(row.search(/\S|$/), MAX_COLUMNS),
      end: Math.min(row.length, MAX_COLUMNS),
      added: line.added,
    };
  });
}

// Where lines were removed, each as the number of bars above it. Among rows
// that share a bar, the place is the bar's top.
export function minimapRemovals(
  lines: MinimapLine[],
  removedAfter: number[],
  barCount: number,
): number[] {
  const rowsAbove = [0];
  for (const [index, { rows }] of lines.entries()) {
    rowsAbove.push(rowsAbove[index] + rows);
  }
  const rowCount = rowsAbove[lines.length];

  // The bar that draws the row below the place, as `minimapBars` shares them.
  const places = removedAfter.map((line) => {
    const row = rowsAbove[Math.min(line, lines.length)];
    return Math.ceil(((row + 1) * barCount) / rowCount) - 1;
  });

  return [...new Set(places)];
}
