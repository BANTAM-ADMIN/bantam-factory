// Hand-pixelled version of the walking bird. Two pixels share a terminal cell.
const art = [
  "           rrr",
  "       rrr  rrrr",
  "      rrrrrrrrrrr",
  "       dddrrrrrddr",
  "       rrrrdccccc",
  "         rdcccbbccc",
  "   tt      cccccbcc",
  " tttttt   ccccchbcaa",
  "ttpppptt ccccccbbcaao",
  "tp   pppt  ccccccro",
  "p      ppt  cccccrr",
  "    ttt ppcccccccrr",
  "  ttpppt pooooooocc",
  " tp   ppooaaaaooccc",
  " p     oaacaaoocccc",
  "      oooooooopccc",
  "        oooppppcc",
  "        ppppppc   oo",
  "          o   ooao",
  "          o    oo",
  "        ooooo",
  "",
];
const colors = {
  r: "red",
  d: "crimson",
  o: "orange",
  t: "teal",
  p: "tail",
  c: "cream",
  a: "amber",
  b: "shadow",
  h: "paper",
};
export function mascot(c, x, y, span) {
  const mid = x + Math.floor(span / 2);
  for (let i = 0; i < art.length; i += 2) {
    for (let j = 0; j < 21; j++) {
      const a = art[i][j],
        b = art[i + 1][j];
      const top = colors[a],
        bottom = colors[b];
      if (!top && !bottom) continue;
      let ch = top ? "▀" : "▄";
      if (!c.color) {
        const light = (t) =>
          !t || t === "b" || t === " " ? 0 : t === "d" || t === "p" || t === "r" || t === "o" ? 1 : 2;
        const up = light(a),
          down = light(b);
        ch = up && down ? (up + down === 2 ? "▓" : "█") : up ? "▀" : down ? "▄" : " ";
      }
      c.text(mid - 10 + j, y + i / 2, ch, top || bottom, 1, top && bottom ? bottom : "base");
    }
  }
  if (span >= 35) {
    for (const [dx, dy, glyph, ink] of [
      [-16, 3, "+", "amber"],
      [-12, 1, "·", "red"],
      [13, 2, "✦", "amber"],
      [15, 7, "·", "teal"],
      [-16, 5, "───", "tail"],
      [-14, 6, "──", "tail"],
      [-13, 7, "─", "tail"],
    ])
      c.text(mid + dx, y + dy, glyph, ink);
  }
}
