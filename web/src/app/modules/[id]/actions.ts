"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

function path(moduleId: number) {
  return `/modules/${moduleId}`;
}

/** Back to the module page carrying a message, the way uploadImage always has. */
function fail(moduleId: number, message: string): never {
  redirect(`${path(moduleId)}?error=${encodeURIComponent(message)}`);
}

function extensionOf(fileName: string): string {
  return fileName.split(".").pop()?.toLowerCase() ?? "";
}

async function requireOwnedModule(supabase: Awaited<ReturnType<typeof createClient>>, moduleId: number) {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: module } = await supabase
    .from("freemon_modules")
    .select("id, owner_id")
    .eq("id", moduleId)
    .maybeSingle();

  if (!module || module.owner_id !== user.id) {
    redirect(path(moduleId));
  }
  return module;
}

// ---- Module status / delete -------------------------------------------

/** Mirrors the freemon_modules.status CHECK constraint. */
const STATUSES = new Set(["active", "inactive", "archived"]);

export async function updateModuleStatus(moduleId: number, formData: FormData) {
  const supabase = await createClient();
  await requireOwnedModule(supabase, moduleId);

  const status = (formData.get("status") ?? "").toString();
  if (!STATUSES.has(status)) fail(moduleId, "Unknown module status.");

  const { error } = await supabase.from("freemon_modules").update({ status }).eq("id", moduleId);
  if (error) fail(moduleId, `Status change failed: ${error.message}`);
  revalidatePath(path(moduleId));
}

export async function deleteModule(moduleId: number) {
  const supabase = await createClient();
  await requireOwnedModule(supabase, moduleId);

  // A module with rows pointing at it is refused by the database; unchecked,
  // the redirect below made that look like a successful delete.
  const { error } = await supabase.from("freemon_modules").delete().eq("id", moduleId);
  if (error) fail(moduleId, `Delete failed: ${error.message}`);
  redirect("/modules");
}

// ⛔ addEndplate / updateEndplate / deleteEndplate are GONE (#120). The
// schematic builder authors endplates now — it is the only place that can
// PLACE one, and `saveModuleSchematic` syncs the `freemon_endplates` rows from
// the document on every save, so anything written here was overwritten or
// orphaned. See the note on the module detail page for the whole rule.

// ⛔ addTrack / updateTrack / deleteTrack are GONE (#120) — already unreachable
// before this change: the Tracks section had been read-only for some time, so
// nothing called them. `saveModuleSchematic` owns `module_tracks`, deriving
// each track's capacity from its span between the governing clearance points.

// ⛔ addIndustry / updateIndustry / deleteIndustry / setIndustryCarTypes are
// GONE (#120). An industry is a car-spot SPAN on a track — the builder places
// it, sizes it and reads its capacity off the rail, none of which this page
// could do. And `saveModuleSchematic` DELETES any `freemon_industries` row the
// document does not carry, so an industry added here survived only until the
// next schematic save.

// ---- Images ---------------------------------------------------------------

/**
 * The extensions an owner may attach as a module photo, and the type each is
 * SERVED as.
 *
 * ⛔⛔ THE BROWSER'S OWN Content-Type IS NOT USED, AND THE REASON IS THE
 * BUCKET POLICY. `public_read_active_module_images` makes every object under an
 * `active` module readable by anyone, and a module is `active` the moment it is
 * created — so with registration open, "upload any bytes under any declared
 * type" was "host any page you like on this domain". Deriving the type from an
 * extension we recognise, and refusing the rest, closes that without touching
 * the policy. A real PNG is unaffected: its extension and its type agree.
 */
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export async function uploadImage(moduleId: number, formData: FormData) {
  const supabase = await createClient();
  await requireOwnedModule(supabase, moduleId);

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return;
  }

  const contentType = IMAGE_TYPES[extensionOf(file.name)];
  if (!contentType) {
    fail(moduleId, `Images must be one of: ${Object.keys(IMAGE_TYPES).join(", ")}.`);
  }

  const caption = (formData.get("caption") ?? "").toString().trim() || null;
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const storagePath = `${moduleId}/${randomUUID()}-${safeName}`;

  const { error: uploadError } = await supabase.storage
    .from("module-images")
    .upload(storagePath, file, { contentType });

  if (uploadError) {
    fail(moduleId, `Image upload failed: ${uploadError.message}`);
  }

  const { count } = await supabase
    .from("module_images")
    .select("id", { count: "exact", head: true })
    .eq("module_id", moduleId);

  const { error } = await supabase.from("module_images").insert({
    module_id: moduleId,
    storage_path: storagePath,
    caption,
    display_order: count ?? 0,
  });
  if (error) {
    // Nothing links to the object now, but the bucket still serves it — take it
    // back out rather than leave a public file no page can reach or delete.
    await supabase.storage.from("module-images").remove([storagePath]);
    fail(moduleId, `Image upload failed: ${error.message}`);
  }
  revalidatePath(path(moduleId));
}

export async function deleteImage(imageId: number, moduleId: number, storagePath: string) {
  const supabase = await createClient();
  await requireOwnedModule(supabase, moduleId);

  const { error } = await supabase.from("module_images").delete().eq("id", imageId);
  if (error) fail(moduleId, `Could not remove the image: ${error.message}`);

  const { error: storageError } = await supabase.storage
    .from("module-images")
    .remove([storagePath]);
  // The row is gone either way; say so, because the file is still public.
  if (storageError) fail(moduleId, `Image removed from the page, but the file is still stored: ${storageError.message}`);
  revalidatePath(path(moduleId));
}

// ---- Schematics (CAD drawings) --------------------------------------------

// Maps a filename extension to the file_format values allowed by the
// module_schematics CHECK constraint. Unknown extensions fall back to "other".
function schematicFormat(fileName: string): string {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "dwg":
      return "dwg";
    case "dxf":
      return "dxf";
    case "any":
      return "anyrail";
    case "scarm":
      return "scarm";
    case "xtc":
    case "trk":
      return "xtrackcad";
    case "box":
      return "templot";
    case "rmz":
      return "railmodeller";
    case "3pi":
      return "thirdplanit";
    case "pdf":
      return "pdf";
    default:
      return "other";
  }
}

export async function uploadSchematic(moduleId: number, formData: FormData) {
  const supabase = await createClient();
  await requireOwnedModule(supabase, moduleId);

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return;
  }

  const caption = (formData.get("caption") ?? "").toString().trim() || null;
  // Was missing here while its twin above has always had it: a filename is the
  // storage key, so the same cleaning applies.
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const storagePath = `${moduleId}/${randomUUID()}-${safeName}`;

  // ⛔ SAME PUBLIC BUCKET, SAME RULE as module-images above — but the answer is
  // different, because the whole point of this bucket is CAD files we do not
  // and should not recognise. So the extension list stays open and the TYPE is
  // closed instead: a drawing is served as a download, never as a page. Only
  // PDF, which is a declared format here, keeps its own type.
  const contentType =
    extensionOf(file.name) === "pdf" ? "application/pdf" : "application/octet-stream";

  const { error: uploadError } = await supabase.storage
    .from("module-schematics")
    .upload(storagePath, file, { contentType });

  if (uploadError) {
    fail(moduleId, `Drawing upload failed: ${uploadError.message}`);
  }

  const { count } = await supabase
    .from("module_schematics")
    .select("id", { count: "exact", head: true })
    .eq("module_id", moduleId);

  const { error } = await supabase.from("module_schematics").insert({
    module_id: moduleId,
    storage_path: storagePath,
    file_name: file.name,
    file_format: schematicFormat(file.name),
    caption,
    display_order: count ?? 0,
  });
  if (error) {
    await supabase.storage.from("module-schematics").remove([storagePath]);
    fail(moduleId, `Drawing upload failed: ${error.message}`);
  }
  revalidatePath(path(moduleId));
}

export async function deleteSchematic(schematicId: number, moduleId: number, storagePath: string) {
  const supabase = await createClient();
  await requireOwnedModule(supabase, moduleId);

  const { error } = await supabase.from("module_schematics").delete().eq("id", schematicId);
  if (error) fail(moduleId, `Could not remove the drawing: ${error.message}`);

  const { error: storageError } = await supabase.storage
    .from("module-schematics")
    .remove([storagePath]);
  if (storageError) fail(moduleId, `Drawing removed from the page, but the file is still stored: ${storageError.message}`);
  revalidatePath(path(moduleId));
}
