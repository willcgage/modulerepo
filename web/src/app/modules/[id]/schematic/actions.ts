"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import {
  endplateWidthInches,
  measuredAlongPath,
  type ModuleSchematicDoc,
} from "@/lib/module-schematic";

/** The dimensions that size the board — edited in the schematic builder's first
 * stage, because everything downstream is measured against them. */
export type ModuleDimensions = {
  geometry_type: string;
  geometry_degrees: string;
  geometry_offset_inches: string;
  length_total_inches: string;
  mainline_length_inches: string;
};

/**
 * A row id the document claims, or null if it is not one.
 *
 * ⛔ THE IDS IN THE DOCUMENT COME FROM THE BROWSER. They are also joined with
 * commas into PostgREST `in (…)` filters below, so a value like `"1,2"` would
 * widen the filter and change which rows survive the sweep. Anything that is
 * not a positive integer is treated as "no row yet", which makes the track or
 * industry insert instead — the honest reading of an id we cannot use.
 */
function rowId(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function toNullableNumber(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

/**
 * Update just the module's geometry + lengths (owner-only). Narrower than the
 * edit page's updateModuleBasics — no name validation, no redirect — so the
 * schematic builder can save dimensions alongside the doc without leaving.
 */
export async function updateModuleDimensions(
  moduleId: number,
  input: ModuleDimensions,
): Promise<{ error: string } | void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: module } = await supabase
    .from("freemon_modules")
    .select("id, owner_id")
    .eq("id", moduleId)
    .maybeSingle();
  if (!module || module.owner_id !== user.id) redirect(`/modules/${moduleId}`);

  const footprint = toNullableNumber(input.length_total_inches);
  if (footprint == null || footprint <= 0) {
    return { error: "Module footprint length is required." };
  }

  const { error } = await supabase
    .from("freemon_modules")
    .update({
      geometry_type: input.geometry_type || null,
      geometry_degrees: toNullableNumber(input.geometry_degrees),
      geometry_offset_inches: toNullableNumber(input.geometry_offset_inches),
      length_total_inches: footprint,
      mainline_length_inches: toNullableNumber(input.mainline_length_inches),
    })
    .eq("id", moduleId);
  if (error) return { error: error.message };

  revalidatePath(`/modules/${moduleId}`);
  revalidatePath(`/modules/${moduleId}/schematic`);
}

/**
 * Save (or clear) a module's operations schematic. Owner-only. The schematic's
 * tracks are the single source of truth for the module's Track section
 * (module_tracks): this syncs those rows to match — inserting new tracks,
 * updating names/capacities (capacity computed from the track's inch length),
 * and deleting tracks the owner removed in the builder — then stores the doc.
 */
export async function saveModuleSchematic(
  moduleId: number,
  doc: ModuleSchematicDoc | null,
): Promise<{ error: string } | void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: module } = await supabase
    .from("freemon_modules")
    .select("id, owner_id, schematic_version")
    .eq("id", moduleId)
    .maybeSingle();

  if (!module || module.owner_id !== user.id) {
    redirect(`/modules/${moduleId}`);
  }

  if (
    doc &&
    (typeof doc.lengthInches !== "number" ||
      !Array.isArray(doc.endplates) ||
      !Array.isArray(doc.tracks))
  ) {
    return { error: "Invalid schematic — missing length, endplates or tracks." };
  }

  /**
   * ⭐⭐ THE DOCUMENT IS WRITTEN FIRST, AND THE ROWS BELOW IT AFTER.
   *
   * There is no transaction here — the Supabase client has none, and the sync
   * below is a dozen separate writes. So the only real question is which half a
   * failure part-way through should leave behind, and that follows from which
   * one is the record: the DOCUMENT is what the owner drew and what
   * Free-Dispatcher consumes, while `module_tracks` / `freemon_industries` /
   * `freemon_endplates` SHADOW it. Writing the doc last meant a sync that died
   * on step 7 threw away the owner's drawing AND left the shadow half-new.
   * Writing it first loses nothing the next save cannot repair: every shadow
   * row is re-derived from the doc, and the deletes below sweep whatever ids a
   * failed run orphaned, because an orphan is by definition not in `keptIds`.
   *
   * shortcut: not atomic — between the two writes the shadow rows lag the
   * drawing, and the catalogue reads them. Move the sync into one `rpc()` on a
   * Postgres function if that window ever matters.
   */
  const nextVersion = doc ? (module.schematic_version ?? 0) + 1 : null;
  const { error: docError } = await supabase
    .from("freemon_modules")
    .update({ schematic: doc, schematic_version: nextVersion })
    .eq("id", moduleId);
  if (docError) return { error: docError.message };

  if (doc) {
    // Set when an insert below hands the doc a row id it did not arrive with.
    let assignedIds = false;

    // Sync the module's Track section (module_tracks) from the schematic tracks.
    // A route drawn across the board (#170) is through geometry, not a
    // car-spotting track — it has no meaningful capacity, so it lives only in the
    // schematic doc, never module_tracks.
    //
    // ⭐ THE REASON IS THE ONE THIS COMMENT ALREADY GAVE: "it can be zero-length
    // along the main". That is a fact about the geometry, and `measuredAlongPath`
    // is exactly it (#226) — so the test now says it instead of asking the stored
    // `role`, which is the owner's label and would have let a return loop through
    // on a technicality.
    //
    // ⚠️ THAT ARGUMENT USED A SECOND LEG THAT IS NOW GONE: capacity used to be
    // DERIVED here from `toPos − fromPos`, which for such a track is zero, and
    // a zero would be rejected by the CHECK constraint. Nothing is derived any
    // more (#310), so the constraint can no longer be what makes this exclusion
    // matter. The exclusion STANDS on the first leg alone — a route across the
    // board is not a car-spotting track — and is still not tidiness.
    //
    // ⭐ A CROSSOVER CONNECTOR IS THE SAME KIND OF THING. You cannot stand cars
    // on a crossover — it is a way BETWEEN two mains, not a place to put a cut —
    // so it has no capacity to record either. Writing one made the whole save
    // fail against `module_tracks_capacity_scale_feet_check`, which is how a
    // rebuilt module silently failed to save at all.
    const extraTracks = doc.tracks.filter(
      (t) => t.role !== "main" && t.role !== "crossover" && !measuredAlongPath(t),
    );
    const keptIds: number[] = [];
    for (const t of extraTracks) {
      /**
       * ⛔⛔ NOTHING IS INVENTED HERE ANY MORE (#310).
       *
       * This used to fall back to `inchesToScaleFeet(toPos − fromPos)` whenever
       * no capacity was stored. That is a car capacity manufactured from the
       * span ALONG THE MODULE, and on a curve the module is not the rail — it
       * claimed more room than exists on the inside of every bend and less on
       * the outside. Will's call, 2026-08-22: capacity belongs to the rail
       * assigned to an INDUSTRY, so a plain track's car figure is not ours to
       * compute — and manufacturing one and then WRITING IT to the row of
       * record is worse than showing it, because it outlives the screen.
       *
       * ⚠️ `?? ` STILL DOES NOT CATCH ZERO, and the reason is unchanged: a
       * track that round-trips through the editor with no capacity comes back
       * as `capacityFeet: 0`, which is not nullish, and the column is
       * CHECK (capacity_scale_feet > 0). A non-positive figure is "not
       * recorded", not a value to write.
       */
      const authored = t.capacityFeet != null && t.capacityFeet > 0 ? t.capacityFeet : null;
      const trackName = t.trackName?.trim() || null;

      const trackRowId = rowId(t.moduleTrackId);
      if (trackRowId != null) {
        /**
         * ⛔ THE COLUMN IS OMITTED, NOT NULLED, when nothing is authored.
         *
         * `module_tracks.capacity_scale_feet` is the row of record — it is what
         * the wizard writes and what the catalogue reads — and `docToState` has
         * never read it back into the editor. So for a module whose owner typed
         * a capacity years ago, that row may be the ONLY place their figure
         * still exists. Writing `null` here would delete it in the name of "not
         * inventing one", which is the same silent-rewrite this issue is about,
         * pointed the other way. Leave it exactly as it is.
         */
        const { error } = await supabase
          .from("module_tracks")
          .update({
            track_name: trackName,
            ...(authored != null ? { capacity_scale_feet: authored } : {}),
          })
          .eq("id", trackRowId)
          .eq("module_id", moduleId);
        if (error) return { error: error.message };
        keptIds.push(trackRowId);
      } else {
        const { data: inserted, error } = await supabase
          .from("module_tracks")
          .insert({ module_id: moduleId, track_name: trackName, capacity_scale_feet: authored })
          .select("id")
          .single();
        if (error || !inserted) return { error: error?.message ?? "insert failed" };
        t.moduleTrackId = inserted.id;
        assignedIds = true;
        keptIds.push(inserted.id);
      }
    }

    // NB: removing Track-section rows is deferred to the END of this block —
    // freemon_industries.track_id is a RESTRICT foreign key, so a track can't be
    // deleted while an industry still references it. Industries are re-pointed
    // (and removed ones deleted) first, below, then the tracks are cleaned up.

    // Sync freemon_industries from the schematic's industries. The doc holds
    // the geometry (span/side/label); freemon_industries is the row of record
    // (name/type/track) the catalog and Free-Dispatcher read. Map each
    // industry's doc track id → its module_tracks id (null = on the main).
    const trackIdOf = (docTrackId: string): number | null =>
      rowId(doc.tracks.find((t) => t.id === docTrackId)?.moduleTrackId);
    const industries = doc.industries ?? [];
    const keptInd: number[] = [];
    // New rows get industry_number above the current max, so we never collide
    // with a kept row (in case (module_id, industry_number) is unique).
    const { data: maxRow } = await supabase
      .from("freemon_industries")
      .select("industry_number")
      .eq("module_id", moduleId)
      .order("industry_number", { ascending: false })
      .limit(1)
      .maybeSingle();
    let nextNum = (maxRow?.industry_number ?? 0) + 1;
    for (const ind of industries) {
      const name = ind.name?.trim() || "Industry";
      const type = (ind.type ?? "").trim() || "other";
      const track_id = trackIdOf(ind.track);
      const indRowId = rowId(ind.moduleIndustryId);
      if (indRowId != null) {
        const { error } = await supabase
          .from("freemon_industries")
          .update({ industry_name: name, industry_type: type, track_id })
          .eq("id", indRowId)
          .eq("module_id", moduleId);
        if (error) return { error: error.message };
        keptInd.push(indRowId);
      } else {
        // NOT-NULL columns without a default (label, industry_number) are set
        // explicitly so an insert never depends on a DB trigger.
        const { data: inserted, error } = await supabase
          .from("freemon_industries")
          .insert({
            module_id: moduleId,
            industry_number: nextNum++,
            label: name,
            industry_name: name,
            industry_type: type,
            track_id,
          })
          .select("id")
          .single();
        if (error || !inserted) return { error: error?.message ?? "industry insert failed" };
        ind.moduleIndustryId = inserted.id;
        assignedIds = true;
        keptInd.push(inserted.id);
      }
    }
    // Remove industries the owner deleted (car-type links cascade).
    const delInd = supabase.from("freemon_industries").delete().eq("module_id", moduleId);
    const { error: delIndErr } = keptInd.length
      ? await delInd.not("id", "in", `(${keptInd.join(",")})`)
      : await delInd;
    if (delIndErr) return { error: delIndErr.message };

    // Sync each industry's car types (freemon_industry_car_types). Resolve the
    // authored car-type VALUES to rail_car_types ids, then replace each
    // industry's links (delete-then-insert — the sets are tiny).
    const wantedValues = [...new Set(industries.flatMap((i) => i.carTypes ?? []))];
    const idOfValue = new Map<string, number>();
    if (wantedValues.length) {
      const { data: rows, error } = await supabase
        .from("rail_car_types")
        .select("id, value")
        .in("value", wantedValues);
      if (error) return { error: error.message };
      for (const r of rows ?? []) idOfValue.set(r.value, r.id);
    }
    for (const ind of industries) {
      if (ind.moduleIndustryId == null) continue;
      const { error: clearErr } = await supabase
        .from("freemon_industry_car_types")
        .delete()
        .eq("industry_id", ind.moduleIndustryId);
      if (clearErr) return { error: clearErr.message };
      const links = (ind.carTypes ?? [])
        .map((v) => idOfValue.get(v))
        .filter((id): id is number => id != null)
        .map((car_type_id) => ({ industry_id: ind.moduleIndustryId!, car_type_id }));
      if (links.length) {
        const { error: insErr } = await supabase
          .from("freemon_industry_car_types")
          .insert(links);
        if (insErr) return { error: insErr.message };
      }
    }

    // Now that industries are re-pointed and removed ones deleted, it's safe to
    // remove the Track-section rows the owner deleted. First null any remaining
    // industry reference to a track about to go (RESTRICT FK), then delete.
    if (keptIds.length) {
      const { error: nullErr } = await supabase
        .from("freemon_industries")
        .update({ track_id: null })
        .eq("module_id", moduleId)
        .not("track_id", "in", `(${keptIds.join(",")})`);
      if (nullErr) return { error: nullErr.message };
    }
    const del = supabase.from("module_tracks").delete().eq("module_id", moduleId);
    const { error: delErr } = keptIds.length
      ? await del.not("id", "in", `(${keptIds.join(",")})`)
      : await del;
    if (delErr) return { error: delErr.message };

    // Sync freemon_endplates from the doc's endplate configs — downstream
    // (Free-Dispatcher) snaps modules together by these rows, so a track drawn
    // onto a plate ("a track on an endplate = a double-track endplate") must be
    // reflected here. A → endplate_number 1, B → 2. track_config, width and now
    // the LABEL follow the doc; existing rows keep their hand-authored notes.
    // Rows are never deleted here — quick-create modules gain theirs on first
    // save.
    //
    // ⭐ THE LABEL FOLLOWS THE DOC AS OF #120, because the builder is now the
    // only place to name an end. Leaving it out is precisely the bug that issue
    // is about, in the other direction: a name typed in the box would live in
    // the document while the row — the thing the catalog and Free-Dispatcher
    // read — went on saying "EP-1".
    const { data: epRows, error: epReadErr } = await supabase
      .from("freemon_endplates")
      .select("id, endplate_number, track_config, width_inches, label")
      .eq("module_id", moduleId);
    if (epReadErr) return { error: epReadErr.message };
    for (const [n, epId] of [
      [1, "A"],
      [2, "B"],
    ] as const) {
      const ep = doc.endplates.find((e) => e.id === epId && !e.at);
      if (!ep) {
        // The module doesn't present this face — a pure turnback loop, or an end
        // of the line / pocket with only one endplate (#184). A leftover row
        // would be a phantom: the detail page would list an endplate the module
        // hasn't got, and Free-Dispatcher would offer to couple something to it.
        // The doc owns this, so the row goes.
        const stale = epRows?.find((r) => r.endplate_number === n);
        if (stale) {
          const { error } = await supabase
            .from("freemon_endplates")
            .delete()
            .eq("id", stale.id);
          if (error) return { error: error.message };
        }
        continue;
      }
      const cfg = ep.tracks?.[0]?.config === "double" ? "double" : "single";
      const authoredWidth =
        typeof ep.widthInches === "number" && ep.widthInches > 0 ? ep.widthInches : null;
      // The label the doc carries — the owner's name if they gave one, else the
      // emitter's default word. Trimmed to the column's 30-char CHECK.
      const label = (ep.label ?? "").trim().slice(0, 30) || `EP-${n}`;
      const row = epRows?.find((r) => r.endplate_number === n);
      if (row) {
        const patch: { track_config?: string; width_inches?: number; label?: string } = {};
        if (row.track_config !== cfg) patch.track_config = cfg;
        if (authoredWidth != null && Number(row.width_inches) !== authoredWidth)
          patch.width_inches = authoredWidth;
        if (row.label !== label) patch.label = label;
        if (Object.keys(patch).length) {
          const { error } = await supabase
            .from("freemon_endplates")
            .update(patch)
            .eq("id", row.id);
          if (error) return { error: error.message };
        }
      } else {
        const { error } = await supabase.from("freemon_endplates").insert({
          module_id: moduleId,
          endplate_number: n,
          label,
          track_config: cfg,
          width_inches: authoredWidth ?? endplateWidthInches(ep),
        });
        if (error) return { error: error.message };
      }
    }

    // The inserts above wrote their new row ids back into `doc`; the copy saved
    // before the sync predates them. Re-save only when that actually happened,
    // so an ordinary edit still costs one write — and without bumping the
    // version a second time, because this is the same save.
    if (assignedIds) {
      const { error } = await supabase
        .from("freemon_modules")
        .update({ schematic: doc })
        .eq("id", moduleId);
      if (error) return { error: error.message };
    }
  }

  revalidatePath(`/modules/${moduleId}`);
  revalidatePath(`/modules/${moduleId}/schematic`);
}
