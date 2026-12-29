import { describe, expect, it } from "vitest";
import { bendsWiderAsArc, minCurveRadius, radiusThrough } from "./curve-radius";

/** A point on a circle of the given radius, centred on the origin. */
const onCircle = (r: number, deg: number) => ({
  x: r * Math.cos((deg * Math.PI) / 180),
  y: r * Math.sin((deg * Math.PI) / 180),
});

describe("radiusThrough", () => {
  it("finds the circle three points actually lie on", () => {
    expect(radiusThrough(onCircle(22, 0), onCircle(22, 20), onCircle(22, 40))).toBeCloseTo(22, 6);
  });

  it("does not care which way round the bend goes", () => {
    const [a, b, c] = [{ x: 0, y: 0 }, { x: 5, y: 2 }, { x: 10, y: 0 }];
    expect(radiusThrough(a, b, c)).toBeCloseTo(radiusThrough(c, b, a), 9);
  });

  it("calls three points on a line straight", () => {
    expect(radiusThrough({ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 })).toBe(Infinity);
  });

  it("calls a point that merely repeats the last one straight", () => {
    // ⚠️ NOT an exactly duplicated point — that is caught by the collinear test
    // underneath, so asserting it proves nothing about this guard. A point a
    // ten-billionth of an inch away is NOT collinear, and without the guard the
    // formula reports a 7.07" bend in a straight rail.
    expect(radiusThrough({ x: 0, y: 0 }, { x: 1e-10, y: 1e-10 }, { x: 10, y: 0 })).toBe(Infinity);
  });

  it("calls a point a hair off the line straight", () => {
    // Same shape in the other guard: exactly collinear divides by zero and
    // lands on Infinity by luck. This one has a real, tiny area.
    expect(radiusThrough({ x: 0, y: 0 }, { x: 5, y: 1e-14 }, { x: 10, y: 0 })).toBe(Infinity);
  });
});

describe("minCurveRadius", () => {
  it("answers with the tightest spot, not the first or the average", () => {
    // A gentle 60" arc that eases into a 10" patch. The 60" reading comes
    // first, so returning anything but the 10" one fails here.
    const pts = [
      onCircle(60, 0), onCircle(60, 10), onCircle(60, 20),
      onCircle(10, 0), onCircle(10, 20), onCircle(10, 40),
    ];
    expect(minCurveRadius(pts)).toBeCloseTo(10, 6);
  });

  it("calls a straight line straight", () => {
    expect(minCurveRadius([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }])).toBe(Infinity);
  });

  it("has no curve to measure in fewer than three points", () => {
    expect(minCurveRadius([{ x: 0, y: 0 }, { x: 10, y: 0 }])).toBe(Infinity);
    expect(minCurveRadius([])).toBe(Infinity);
  });
});

describe("bendsWiderAsArc", () => {
  const seg = (bulge?: number, bulgeEnd?: number) => [
    { x: 0, y: 0, bulge, bulgeEnd },
    { x: 24, y: 0 },
  ];

  it("reports a symmetric two-handle bow the arc branch would hold wider", () => {
    const found = bendsWiderAsArc(seg(6, 6));
    expect(found).toHaveLength(1);
    expect(found[0].index).toBe(0);
    expect(found[0].asArcInches).toBeGreaterThan(found[0].asDrawnInches);
  });

  it("says nothing about an edge still on the arc branch", () => {
    expect(bendsWiderAsArc(seg(6, undefined))).toEqual([]);
  });

  it("says nothing about an S, which one arc cannot express", () => {
    // ⚠️ The handles must be within the asymmetry tolerance of each other, or
    // the NEXT guard rejects this and the sign rule is never reached. Measured:
    // without the sign check these two do report.
    expect(bendsWiderAsArc(seg(0.005, -0.005))).toEqual([]);
  });

  it("says nothing about handles the owner pulled to different amounts", () => {
    expect(bendsWiderAsArc(seg(6, 9))).toEqual([]);
  });

  it("still reports a bow asymmetric only in the last stored digit", () => {
    expect(bendsWiderAsArc(seg(6, 6.005))).toHaveLength(1);
  });
});
