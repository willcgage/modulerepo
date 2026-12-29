import { describe, expect, it } from "vitest";
import {
  LANE_SPACING_INCHES,
  centerlineLength,
  laneOffset,
  projectToCenterline,
  sampleAt,
} from "./physical-track";

const L = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 40 }];

describe("centerlineLength", () => {
  it("adds the segments up", () => {
    expect(centerlineLength(L)).toBeCloseTo(70, 9);
  });

  it("is zero for a spine with nothing in it", () => {
    expect(centerlineLength([])).toBe(0);
    expect(centerlineLength([{ x: 5, y: 5 }])).toBe(0);
  });
});

describe("sampleAt", () => {
  it("walks the right distance round a corner", () => {
    expect(sampleAt(L, 50)).toMatchObject({ x: 30, y: 20 });
  });

  it("clamps past either end instead of running off the board", () => {
    expect(sampleAt(L, 1000)).toMatchObject({ x: 30, y: 40 });
    expect(sampleAt(L, -1000)).toMatchObject({ x: 0, y: 0 });
  });

  it("gives the left normal of a rightward run", () => {
    const s = sampleAt([{ x: 0, y: 0 }, { x: 10, y: 0 }], 5);
    expect(s.nx).toBeCloseTo(0, 9);
    expect(s.ny).toBeCloseTo(1, 9);
  });

  it("interpolates the spine's own tangent when it carries one (#348)", () => {
    // Half way between a vertex heading 0 degrees and one heading 90, the
    // answer is 45 - NOT the chord's direction, which is what this replaced.
    const spine = [
      { x: 0, y: 0, tangentDeg: 0 },
      { x: 10, y: 0, tangentDeg: 90 },
    ];
    const s = sampleAt(spine, 5);
    expect(s.nx).toBeCloseTo(-Math.SQRT1_2, 9);
    expect(s.ny).toBeCloseTo(Math.SQRT1_2, 9);
  });

  it("falls back to the chord when the spine carries no tangent", () => {
    const s = sampleAt([{ x: 0, y: 0 }, { x: 10, y: 0 }], 5);
    expect(s.nx).toBeCloseTo(0, 9);
  });
});

describe("projectToCenterline", () => {
  it("is the inverse of sampleAt for a point on the line", () => {
    const p = sampleAt(L, 50);
    const back = projectToCenterline(L, { x: p.x, y: p.y });
    expect(back.pos).toBeCloseTo(50, 6);
    expect(back.dist).toBeCloseTo(0, 6);
  });

  it("reports how far off the line a dragged point was", () => {
    expect(projectToCenterline(L, { x: 15, y: 3 })).toMatchObject({ pos: 15 });
    expect(projectToCenterline(L, { x: 15, y: 3 }).dist).toBeCloseTo(3, 9);
  });

  it("clamps to the ends rather than extending the line", () => {
    expect(projectToCenterline(L, { x: -50, y: 0 }).pos).toBe(0);
    expect(projectToCenterline(L, { x: 30, y: 400 }).pos).toBeCloseTo(70, 9);
  });

  it("has nowhere to project onto with fewer than two points", () => {
    expect(projectToCenterline([{ x: 0, y: 0 }], { x: 1, y: 1 })).toEqual({ pos: 0, dist: Infinity });
  });
});

describe("laneOffset", () => {
  it("puts the main at zero and each lane one spacing further out", () => {
    expect(laneOffset(0)).toBe(0);
    expect(laneOffset(2)).toBeCloseTo(2 * LANE_SPACING_INCHES, 9);
    expect(laneOffset(-1)).toBeCloseTo(-LANE_SPACING_INCHES, 9);
  });
});
