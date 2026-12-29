import { describe, expect, it } from "vitest";
import { overlappingSpanGroups } from "./industry-span-overlap";

const ind = (
  id: string,
  track: string,
  fromPos: number,
  toPos: number,
  spots?: { track: string; fromPos: number; toPos: number }[],
) => ({ id, name: id, track, fromPos, toPos, spots });

describe("overlappingSpanGroups", () => {
  it("reports FMN-0011's four industries on one siding as a single group", () => {
    // The real module this check exists for: Hydro Gas, Phillips, Kelsey and
    // the Freight house each authored the whole of `mt5`.
    const groups = overlappingSpanGroups([
      ind("hydro", "mt5", 13, 73),
      ind("phillips", "mt5", 13, 73),
      ind("kelsey", "mt5", 13, 73),
      ind("freight", "mt5", 13, 73),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].track).toBe("mt5");
    expect(groups[0].claims).toHaveLength(4);
    expect([groups[0].from, groups[0].to]).toEqual([13, 73]);
  });

  it("stays silent for industries that only touch end to end", () => {
    // The opposite result. If this ever reports, correctly built trackwork
    // starts carrying a warning and owners learn to ignore all of them.
    expect(overlappingSpanGroups([ind("a", "mt1", 0, 40), ind("b", "mt1", 40, 80)])).toEqual([]);
  });

  it("stays silent for the same span on different tracks", () => {
    expect(overlappingSpanGroups([ind("a", "mt1", 10, 50), ind("b", "mt2", 10, 50)])).toEqual([]);
  });

  it("normalises a span stored backwards", () => {
    // FMN-0012 has a real one: fromPos 61 -> toPos 8.
    const groups = overlappingSpanGroups([ind("back", "mt1", 61, 8), ind("fwd", "mt1", 10, 20)]);
    expect(groups).toHaveLength(1);
    expect([groups[0].from, groups[0].to]).toEqual([8, 61]);
  });

  it("groups transitively, so A-B-C is one answer and not three", () => {
    const groups = overlappingSpanGroups([
      ind("a", "mt1", 0, 10),
      ind("b", "mt1", 8, 20),
      ind("c", "mt1", 18, 30),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].claims.map((c) => c.industryId).sort()).toEqual(["a", "b", "c"]);
    expect([groups[0].from, groups[0].to]).toEqual([0, 30]);
  });

  it("counts a spot on another track as a claim there", () => {
    const groups = overlappingSpanGroups([
      ind("a", "mt1", 0, 10, [{ track: "mt2", fromPos: 5, toPos: 25 }]),
      ind("b", "mt2", 20, 40),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].track).toBe("mt2");
    expect(groups[0].claims.find((c) => c.industryId === "a")?.spot).toBe(true);
  });

  it("ignores a zero-length claim, which shares no rail with anything", () => {
    expect(overlappingSpanGroups([ind("a", "mt1", 20, 20), ind("b", "mt1", 0, 40)])).toEqual([]);
  });
});
