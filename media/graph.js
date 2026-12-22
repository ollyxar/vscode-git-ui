const LANE_WIDTH = 14;
const ROW_HEIGHT = 22;
const MAX_LANES = 14;
const COLORS = 8;
const CORNER_WIDTH = 9;
const CORNER_HEIGHT = 7;

function claimLane(lanes) {
  const free = lanes.findIndex((lane) => !lane);
  return free < 0 ? lanes.length : free;
}

export class Graph {
  lanes = [];
  nextColor = 0;

  add({ sha, parents }) {
    const before = this.lanes;
    const known = before.findIndex((lane) => lane?.sha === sha);
    const lane = known < 0 ? claimLane(before) : known;
    const color = before[lane]?.color ?? this.nextColor++;
    const row = { lane, color, through: [], up: [], down: [], width: Math.max(before.length, lane + 1) };

    const after = before.map((other, index) => {
      if (!other) return undefined;
      if (other.sha !== sha) {
        row.through.push({ lane: index, color: other.color });
        return other;
      }
      row.up.push({ lane: index, color: other.color });
      return undefined;
    });

    parents.forEach((parent, index) => {
      let target = index ? after.findIndex((other) => other?.sha === parent) : lane;
      if (target < 0) target = claimLane(after);
      after[target] ??= { sha: parent, color: index ? this.nextColor++ : color };
      row.down.push({ lane: target, color: after[target].color });
    });

    while (after.length && !after.at(-1)) after.pop();
    row.width = Math.max(row.width, after.length);
    this.lanes = after;
    return row;
  }
}

const x = (lane) => (Math.min(lane, MAX_LANES - 1) + 0.5) * LANE_WIDTH;
const stroke = (color) => `var(--lane-${color % COLORS})`;
const path = (shape, color) => `<path d="${shape}" stroke="${stroke(color)}"/>`;

function branchShape(node, end, isUp) {
  const middle = ROW_HEIGHT / 2;
  const edge = isUp ? 0 : ROW_HEIGHT;
  if (node === end) return `M${node} ${middle}V${edge}`;
  const cornerY = isUp ? CORNER_HEIGHT : ROW_HEIGHT - CORNER_HEIGHT;
  const share = Math.min(CORNER_WIDTH / Math.abs(end - node), 1);
  const startX = end - (end - node) * share;
  const startY = cornerY - (cornerY - middle) * share;
  return `M${node} ${middle}L${startX} ${startY}Q${end} ${cornerY} ${end} ${edge}`;
}

export function graphWidth(row) {
  return Math.min(row.width, MAX_LANES) * LANE_WIDTH;
}

export function renderGraph(row, isHead) {
  const middle = ROW_HEIGHT / 2;
  const node = x(row.lane);
  const lines = [
    ...row.through.map(({ lane, color }) => path(`M${x(lane)} 0V${ROW_HEIGHT}`, color)),
    ...row.up.map(({ lane, color }) => path(branchShape(node, x(lane), true), color)),
    ...row.down.map(({ lane, color }) => path(branchShape(node, x(lane), false), color)),
  ];
  const ring = isHead ? `<circle class="head" cx="${node}" cy="${middle}" r="6" stroke="${stroke(row.color)}"/>` : '';
  const width = graphWidth(row);
  return `<svg width="${width}" height="${ROW_HEIGHT}">${lines.join('')}${ring}<circle cx="${node}" cy="${middle}" r="${isHead ? 3 : 4}" fill="${stroke(row.color)}"/></svg>`;
}
