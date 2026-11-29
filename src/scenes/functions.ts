/**
 * The built-in functions of the scenes' language. Each is pure — nothing
 * outside its arguments, the event's time and a source of randomness — and
 * charges the budget for the elements it walks. each() lives in lang.ts: it
 * evaluates a template.
 */

import {
  charge,
  checkSize,
  contains,
  equal,
  index,
  isMap,
  keyOf,
  LangError,
  num,
  text,
  type Budget,
  type Value,
} from "./lang";

interface Call {
  budget: Budget;
  at: number;
  random: () => number;
  now: number;
}

type Fn = (args: Value[], call: Call) => Value;

/** The elements of a list, or the values of a map; anything else has none. */
function items(value: Value): Value[] {
  if (Array.isArray(value)) return value;
  if (isMap(value)) return Object.values(value);
  return [];
}

/** A map built without setters: any key, "__proto__" too, is an ordinary key. */
function mapOf(entries: [string, Value][]): { [key: string]: Value } {
  return Object.fromEntries<Value>(entries);
}

function walk(call: Call, count: number): void {
  charge(call.budget, count, call.at);
}

function integer(value: Value, what: string, call: Call): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new LangError(`${what} must be a whole number`, call.at);
  }
  return value;
}

function numbers(args: Value[], call: Call): number[] {
  const list = args.length === 1 ? items(args[0]) : args;
  walk(call, list.length);
  return list.filter((value): value is number => typeof value === "number");
}

function randomIndex(n: number, call: Call): number {
  return Math.min(n - 1, Math.floor(call.random() * n));
}

function shuffled(list: Value[], call: Call): Value[] {
  walk(call, list.length);
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1, call);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Numeric values of a map, as [key, value] pairs, in the map's order. */
function scored(value: Value, call: Call): [string, number][] {
  if (!isMap(value)) return [];
  const entries = Object.entries(value);
  walk(call, entries.length);
  return entries.filter((entry): entry is [string, number] => typeof entry[1] === "number");
}

const BAR_WIDTH = 10;

/** Russian draughts: an 8×8 board, row by row from the top, black at the top. */
const SIDE = 8;
const DIAGONALS = [
  [-1, -1],
  [-1, 1],
  [1, -1],
  [1, 1],
] as const;

function squareAt(row: number, col: number): number {
  return row >= 0 && row < SIDE && col >= 0 && col < SIDE ? row * SIDE + col : -1;
}

/**
 * The legal steps for `side` ("w" moves up, "b" down) on `board`: 64 cells
 * of "" (empty), "w"/"b" (men), "W"/"B" (kings), or anything else, which
 * blocks: a piece captured earlier in this move (it cannot be captured
 * twice), or a light square no piece stands on.
 * Russian rules: men step forward and capture both ways, kings fly, capture
 * is mandatory, and a king that can capture again from some landing squares
 * must land on one of them. A chain is played a step at a time: with `from`,
 * only captures by the piece on that square. Counts the squares it looks at.
 */
function draughtsMoves(
  board: Value[],
  side: "w" | "b",
  from: number | null,
  look: () => void,
): Record<string, Value> {
  const king = side.toUpperCase();
  const foes = side === "w" ? ["b", "B"] : ["w", "W"];
  const ahead = side === "w" ? -1 : 1;
  const empty = (cells: Value[], square: number) => square >= 0 && cells[square] === "";

  /** [landing, captured] for one piece; `strict` applies the king's landing rule. */
  const captures = (cells: Value[], square: number, isKing: boolean, strict: boolean) => {
    const found: [number, number][] = [];
    const row = Math.floor(square / SIDE);
    const col = square % SIDE;
    for (const [dr, dc] of DIAGONALS) {
      if (!isKing) {
        look();
        const over = squareAt(row + dr, col + dc);
        const land = squareAt(row + 2 * dr, col + 2 * dc);
        if (over >= 0 && foes.includes(cells[over] as string) && empty(cells, land))
          found.push([land, over]);
        continue;
      }
      let k = 1;
      let at = squareAt(row + dr, col + dc);
      for (; empty(cells, at); at = squareAt(row + ++k * dr, col + k * dc)) look();
      look();
      if (at < 0 || !foes.includes(cells[at] as string)) continue;
      const lands: number[] = [];
      for (let j = k + 1, land = squareAt(row + j * dr, col + j * dc); empty(cells, land);) {
        look();
        lands.push(land);
        land = squareAt(row + ++j * dr, col + j * dc);
      }
      if (!strict || lands.length < 2) {
        for (const land of lands) found.push([land, at]);
        continue;
      }
      const after = [...cells];
      after[square] = "";
      after[at] = "x";
      const onward = lands.filter((land) => {
        after[land] = king;
        const more = captures(after, land, true, false).length > 0;
        after[land] = "";
        return more;
      });
      for (const land of onward.length ? onward : lands) found.push([land, at]);
    }
    return found;
  };

  const pieces =
    from === null
      ? board.flatMap((cell, square) => (cell === side || cell === king ? [square] : []))
      : board[from] === side || board[from] === king
        ? [from]
        : [];
  const moves: Record<string, Value> = {};
  for (const square of pieces) {
    const found = captures(board, square, board[square] === king, true);
    if (found.length) moves[square] = mapOf(found.map(([land, over]) => [String(land), over]));
  }
  if (Object.keys(moves).length || from !== null) return moves;

  for (const square of pieces) {
    const steps: number[] = [];
    const row = Math.floor(square / SIDE);
    const col = square % SIDE;
    for (const [dr, dc] of DIAGONALS) {
      if (board[square] !== king) {
        look();
        const to = squareAt(row + dr, col + dc);
        if (dr === ahead && empty(board, to)) steps.push(to);
        continue;
      }
      for (let k = 1, to = squareAt(row + dr, col + dc); empty(board, to);) {
        look();
        steps.push(to);
        to = squareAt(row + ++k * dr, col + k * dc);
      }
    }
    if (steps.length) moves[square] = mapOf(steps.map((to) => [String(to), null]));
  }
  return moves;
}

/** Chess on the same board: a8 first, white (upper case) at the bottom. */
const KNIGHT = [
  [-2, -1],
  [-2, 1],
  [-1, -2],
  [-1, 2],
  [1, -2],
  [1, 2],
  [2, -1],
  [2, 1],
] as const;
const STRAIGHT = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
] as const;
const ROYAL = [...DIAGONALS, ...STRAIGHT];

/** Whose piece a cell holds: "KQRBNP" white, "kqrbnp" black; anything else is nobody's. */
function chessSide(cell: Value): "w" | "b" | null {
  if (typeof cell !== "string" || cell.length !== 1) return null;
  if ("KQRBNP".includes(cell)) return "w";
  return "kqrbnp".includes(cell) ? "b" : null;
}

/** Whether `by`'s pieces attack `square`. */
function attacked(board: Value[], square: number, by: "w" | "b"): boolean {
  const piece = (name: string) => (by === "w" ? name : name.toLowerCase());
  const holds = (at: number, names: string[]) =>
    at >= 0 && names.some((name) => board[at] === piece(name));
  const row = Math.floor(square / SIDE);
  const col = square % SIDE;
  // A white pawn attacks upwards, so it stands a row below the square it attacks.
  const pawnRow = by === "w" ? row + 1 : row - 1;
  if (holds(squareAt(pawnRow, col - 1), ["P"]) || holds(squareAt(pawnRow, col + 1), ["P"]))
    return true;
  if (KNIGHT.some(([dr, dc]) => holds(squareAt(row + dr, col + dc), ["N"]))) return true;
  if (ROYAL.some(([dr, dc]) => holds(squareAt(row + dr, col + dc), ["K"]))) return true;
  const ray = (dr: number, dc: number, names: string[]) => {
    let k = 1;
    let at = squareAt(row + dr, col + dc);
    while (at >= 0 && board[at] === "") at = squareAt(row + ++k * dr, col + k * dc);
    return holds(at, names);
  };
  return (
    DIAGONALS.some(([dr, dc]) => ray(dr, dc, ["B", "Q"])) ||
    STRAIGHT.some(([dr, dc]) => ray(dr, dc, ["R", "Q"]))
  );
}

/**
 * The legal moves for `side` as {from: {to: kind}}: kind is null, "ep" (en
 * passant: the pawn taken stands beside the one that moves), "castle" (the
 * king's move; the rook goes over it) or "promo" (a pawn reaching the last
 * row). `castle` lists the rights left, as in FEN ("K", "Q", "k", "q"); `ep`
 * is the square a pawn just passed over, or null. A move that leaves one's
 * own king attacked is not legal. Counts each candidate move.
 */
function chessMoves(
  board: Value[],
  side: "w" | "b",
  castle: Value[],
  ep: number | null,
  look: () => void,
): Record<string, Value> {
  const foe = side === "w" ? "b" : "w";
  const king = board.indexOf(side === "w" ? "K" : "k");
  if (king < 0) return {};
  const open = (at: number) => at >= 0 && board[at] === "";
  const takes = (at: number) => at >= 0 && chessSide(board[at]) === foe;
  const forward = side === "w" ? -1 : 1;
  const moves: Record<string, Value> = {};
  for (let from = 0; from < board.length; from++) {
    if (chessSide(board[from]) !== side) continue;
    const kind = (board[from] as string).toUpperCase();
    const row = Math.floor(from / SIDE);
    const col = from % SIDE;
    const found: [number, string | null][] = [];
    const reach = (dirs: readonly (readonly [number, number])[], far: boolean) => {
      for (const [dr, dc] of dirs) {
        for (let k = 1; ; k++) {
          const at = squareAt(row + k * dr, col + k * dc);
          if (open(at) || takes(at)) found.push([at, null]);
          if (!open(at) || !far) break;
        }
      }
    };
    if (kind === "P") {
      const last = side === "w" ? 0 : SIDE - 1;
      const step = row + forward === last ? "promo" : null;
      const one = squareAt(row + forward, col);
      if (open(one)) {
        found.push([one, step]);
        const two = squareAt(row + 2 * forward, col);
        if (row === (side === "w" ? 6 : 1) && open(two)) found.push([two, null]);
      }
      for (const dc of [-1, 1]) {
        const at = squareAt(row + forward, col + dc);
        if (takes(at)) found.push([at, step]);
        else if (at >= 0 && at === ep && open(at)) found.push([at, "ep"]);
      }
    } else if (kind === "N") reach(KNIGHT, false);
    else if (kind === "B") reach(DIAGONALS, true);
    else if (kind === "R") reach(STRAIGHT, true);
    else if (kind === "Q") reach(ROYAL, true);
    else if (kind === "K") {
      reach(ROYAL, false);
      // Castling: the right kept, the squares between empty, and the king never passing an attacked square.
      const home = side === "w" ? 60 : 4;
      const rook = side === "w" ? "R" : "r";
      const wings = [
        {
          right: side === "w" ? "K" : "k",
          corner: home + 3,
          between: [home + 1, home + 2],
          to: home + 2,
        },
        {
          right: side === "w" ? "Q" : "q",
          corner: home - 4,
          between: [home - 1, home - 2, home - 3],
          to: home - 2,
        },
      ];
      for (const wing of wings) {
        if (from !== home || !castle.includes(wing.right) || board[wing.corner] !== rook) continue;
        if (!wing.between.every(open)) continue;
        const passed = [home, (home + wing.to) / 2, wing.to];
        if (passed.some((at) => attacked(board, at, foe))) continue;
        found.push([wing.to, "castle"]);
      }
    }
    const legal = found.filter(([to, how]) => {
      look();
      const after = [...board];
      after[to] = after[from];
      after[from] = "";
      if (how === "ep") after[row * SIDE + (to % SIDE)] = "";
      return !attacked(after, kind === "K" ? to : king, foe);
    });
    if (legal.length) moves[from] = mapOf(legal.map(([to, how]) => [String(to), how]));
  }
  return moves;
}

/** How many arguments each function takes: [least, most]. */
export const ARITY: Record<string, [number, number]> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, [number, number]>, {
    len: [1, 1],
    keys: [1, 1],
    values: [1, 1],
    has: [2, 2],
    count: [2, 3],
    sum: [1, Infinity],
    min: [1, Infinity],
    max: [1, Infinity],
    slice: [2, 3],
    without: [2, 2],
    replace: [3, 3],
    tally: [1, 1],
    leader: [1, 1],
    top: [1, 2],
    full: [1, 1],
    line: [3, 3],
    drop: [3, 3],
    draughts: [2, 3],
    chess: [2, 4],
    checked: [2, 2],
    random: [1, 1],
    pick: [1, 1],
    shuffle: [1, 1],
    deal: [2, 3],
    str: [1, 1],
    join: [1, 2],
    bar: [2, 3],
    ago: [1, 1],
  }),
);

const BUILT_INS: Record<string, Fn> = {
  len: ([value]) =>
    Array.isArray(value)
      ? value.length
      : isMap(value)
        ? Object.keys(value).length
        : typeof value === "string"
          ? Array.from(value).length
          : 0,
  keys: ([value], call) => {
    if (!isMap(value)) return [];
    walk(call, Object.keys(value).length);
    return Object.keys(value);
  },
  values: ([value], call) => {
    walk(call, items(value).length);
    return isMap(value) ? Object.values(value) : [];
  },
  has: ([collection, item], call) => {
    walk(call, items(collection).length);
    return contains(collection, item, call.budget, call.at);
  },
  count: ([list, wanted, field], call) => {
    const all = items(list);
    walk(call, all.length);
    return all.filter((item) =>
      equal(field === undefined ? item : index(item, field), wanted, call.budget, call.at),
    ).length;
  },
  sum: (args, call) => num(numbers(args, call).reduce((total, n) => total + n, 0)),
  min: (args, call) => {
    const list = numbers(args, call);
    return list.length ? Math.min(...list) : null;
  },
  max: (args, call) => {
    const list = numbers(args, call);
    return list.length ? Math.max(...list) : null;
  },
  slice: ([value, start, end], call) => {
    const from = start === undefined || start === null ? 0 : integer(start, "slice's start", call);
    const to = end === undefined || end === null ? undefined : integer(end, "slice's end", call);
    if (typeof value === "string") return Array.from(value).slice(from, to).join("");
    if (!Array.isArray(value)) return [];
    walk(call, value.length);
    return value.slice(from, to);
  },
  without: ([collection, item], call) => {
    walk(call, items(collection).length);
    if (Array.isArray(collection)) {
      return collection.filter((element) => !equal(element, item, call.budget, call.at));
    }
    if (isMap(collection)) {
      const key = keyOf(item);
      return mapOf(Object.entries(collection).filter(([name]) => name !== key));
    }
    return collection;
  },
  replace: ([list, old, value], call) => {
    if (!Array.isArray(list)) return list;
    walk(call, list.length);
    return list.map((item) => (equal(item, old, call.budget, call.at) ? value : item));
  },
  tally: ([value], call) => {
    const counts = new Map<string, number>();
    const all = items(value);
    walk(call, all.length);
    for (const item of all) {
      if (item === null) continue;
      const key = keyOf(item);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return mapOf([...counts]);
  },
  leader: ([value], call) => {
    let best: [string, number] | null = null;
    let tie = false;
    for (const entry of scored(value, call)) {
      if (!best || entry[1] > best[1]) {
        best = entry;
        tie = false;
      } else if (entry[1] === best[1]) {
        tie = true;
      }
    }
    return best && !tie ? best[0] : null;
  },
  top: ([value, n], call) => {
    const limit = n === undefined ? 3 : integer(n, "top's count", call);
    return scored(value, call)
      .sort((a, b) => b[1] - a[1])
      .slice(0, Math.max(0, limit))
      .map(([key, score]) => ({ key, value: score }));
  },
  full: ([cells], call) => {
    const all = items(cells);
    walk(call, all.length);
    return all.every((cell) => cell !== null && cell !== "");
  },
  line: ([cells, width, k], call) => {
    const all = Array.isArray(cells) ? cells : [];
    const w = integer(width, "line's width", call);
    const need = integer(k, "line's length", call);
    if (w < 1 || need < 1) return "";
    const h = Math.ceil(all.length / w);
    const at = (r: number, c: number) =>
      r >= 0 && r < h && c >= 0 && c < w ? (all[r * w + c] ?? null) : null;
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) {
        const mark = at(r, c);
        if (mark === null || mark === "") continue;
        for (const [dr, dc] of [
          [0, 1],
          [1, 0],
          [1, 1],
          [1, -1],
        ]) {
          walk(call, 1);
          let run = 1;
          while (run < need && equal(at(r + dr * run, c + dc * run), mark)) run++;
          if (run >= need) return mark;
        }
      }
    }
    return "";
  },
  drop: ([cells, width, column], call) => {
    const all = Array.isArray(cells) ? cells : [];
    const w = integer(width, "drop's width", call);
    const col = integer(column, "drop's column", call);
    if (w < 1 || col < 0 || col >= w) return null;
    walk(call, all.length / w);
    for (let cell = Math.floor((all.length - 1 - col) / w) * w + col; cell >= 0; cell -= w) {
      if (all[cell] === null || all[cell] === "") return cell;
    }
    return null;
  },
  draughts: ([board, side, from], call) => {
    const square = from ?? null;
    const valid =
      Array.isArray(board) &&
      board.length === SIDE * SIDE &&
      (side === "w" || side === "b") &&
      (square === null || (Number.isInteger(square) && Number(square) >= 0 && Number(square) < 64));
    if (!valid) return {};
    walk(call, board.length);
    // Bounded by the board: a square looked at is a step, as line() counts its runs.
    return draughtsMoves(board, side, square as number | null, () => walk(call, 1));
  },
  chess: ([board, side, castle, ep], call) => {
    if (!Array.isArray(board) || board.length !== SIDE * SIDE || (side !== "w" && side !== "b"))
      return {};
    // An en passant square that is not one is no en passant; rights may come as FEN's "KQkq".
    const passed = typeof ep === "number" && Number.isInteger(ep) && ep >= 0 && ep < 64 ? ep : null;
    const rights = typeof castle === "string" ? [...castle] : items(castle ?? null);
    walk(call, board.length);
    // Bounded by the board: a candidate move, its check test included, is a step.
    return chessMoves(board, side, rights, passed, () => walk(call, 1));
  },
  checked: ([board, side], call) => {
    if (!Array.isArray(board) || board.length !== SIDE * SIDE || (side !== "w" && side !== "b"))
      return false;
    walk(call, board.length);
    const king = board.indexOf(side === "w" ? "K" : "k");
    return king >= 0 && attacked(board, king, side === "w" ? "b" : "w");
  },
  random: ([n], call) => {
    const bound = integer(n, "random's bound", call);
    return bound > 0 ? randomIndex(bound, call) : null;
  },
  pick: ([list], call) => {
    const all = items(list);
    return all.length ? all[randomIndex(all.length, call)] : null;
  },
  shuffle: ([list], call) => shuffled(items(list), call),
  deal: ([roles, ids, rest], call) => {
    const people = shuffled(items(ids), call);
    const parts = items(roles);
    walk(call, parts.length);
    return mapOf(people.map((id, i) => [keyOf(id), i < parts.length ? parts[i] : (rest ?? null)]));
  },
  str: ([value], call) => text(value ?? null, call.budget, call.at),
  join: ([list, separator], call) => {
    const all = items(list);
    walk(call, all.length);
    const between = separator === undefined ? ", " : text(separator, call.budget, call.at);
    let out = "";
    // Checked as it grows: a long list of long texts is refused before it is built.
    for (const [i, item] of all.entries()) {
      const next = out + (i ? between : "") + text(item, call.budget, call.at);
      checkSize(next, call.at);
      out = next;
    }
    return out;
  },
  bar: ([n, max, width], call) => {
    const cells =
      width === undefined
        ? BAR_WIDTH
        : Math.min(40, Math.max(0, integer(width, "bar's width", call)));
    const total = typeof max === "number" && max > 0 ? max : 0;
    const part = typeof n === "number" && total ? Math.min(1, Math.max(0, n / total)) : 0;
    const filled = Math.round(part * cells);
    return "█".repeat(filled) + "░".repeat(Math.max(0, cells - filled));
  },
  ago: ([time], call) => {
    if (typeof time !== "number") return "";
    const seconds = Math.max(0, call.now - time);
    if (seconds < 60) return "just now";
    if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
    if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
    return `${Math.floor(seconds / 86_400)} d ago`;
  },
};

/** Looked up by name from definitions: no prototype, nothing to add or change. */
export const FUNCTIONS: Readonly<Record<string, Fn>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, Fn>, BUILT_INS),
);
