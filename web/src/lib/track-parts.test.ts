import { describe, expect, it } from "vitest";
import { rowToStoredPart, type TrackPartRow } from "./track-parts";

/** The columns the mapper reads, with everything not under test left empty. */
const row = (over: Partial<TrackPartRow>): TrackPartRow =>
  ({
    slug: "ft-6",
    manufacturer: "Fast Tracks",
    line: null,
    scale: "N",
    name: "#6",
    kind: "turnout",
    part_number_left: null,
    part_number_right: null,
    part_number_single: null,
    frog_number: null,
    points_offset_inches: null,
    points_offset_source: null,
    frog_offset_inches: null,
    frog_offset_source: null,
    overall_length_inches: null,
    overall_length_source: null,
    diverging_length_inches: null,
    diverging_length_source: null,
    minimum_length_inches: null,
    minimum_length_source: null,
    substitution_radius_inches: null,
    substitution_radius_source: null,
    buildable: true,
    track_spacing_inches: null,
    track_spacing_source: null,
    secondary_frog_angle_deg: null,
    secondary_frog_angle_source: null,
    pieces_per_assembly: null,
    lead_inches: null,
    lead_source: null,
    outer_radius_inches: null,
    radius_inches: null,
    arc_degrees: null,
    inner_radius_inches: null,
    radius_source: null,
    actual_angle_deg: null,
    actual_angle_source: null,
    measurement_note: null,
    status: "active",
    ...over,
  }) as TrackPartRow;

describe("rowToStoredPart", () => {
  it("turns the string Postgres hands back for a numeric into a number", () => {
    // The whole reason the mapper exists: "4.21875" fails every
    // `typeof === "number"` test downstream and drops out of the drawing.
    const p = rowToStoredPart(row({ points_offset_inches: "4.21875" as never }));
    expect(p.pointsOffsetInches).toBe(4.21875);
  });

  it("keeps a measured zero instead of turning it into 'not recorded'", () => {
    const p = rowToStoredPart(row({ frog_offset_inches: "0" as never }));
    expect(p.frogOffsetInches).toBe(0);
  });

  it("reads a missing or blank dimension as null", () => {
    const p = rowToStoredPart(row({ lead_inches: null, radius_inches: "" as never }));
    expect(p.leadInches).toBeNull();
    expect(p.radiusInches).toBeNull();
  });

  it("refuses to invent a number from text", () => {
    expect(rowToStoredPart(row({ radius_inches: "about 22" as never })).radiusInches).toBeNull();
  });

  it("carries the plain columns across unchanged", () => {
    const p = rowToStoredPart(row({ name: "#6 LH", buildable: false }));
    expect(p).toMatchObject({ slug: "ft-6", name: "#6 LH", kind: "turnout", buildable: false });
  });
});
