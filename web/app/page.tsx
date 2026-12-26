import { Suspense } from "react";
import { cookies } from "next/headers";
import { createClient } from "@/utils/supabase/server";
import GeoPortStudio from "@/components/GeoPortStudio";
import type { SavedLocation } from "@/types/geoport";

async function StudioLoader() {
  const cookieStore = await cookies();
  const supabase = createClient(cookieStore);

  const { data, error } = await supabase
    .from("saved_locations")
    .select("id, name, latitude, longitude, notes, created_at")
    .order("created_at", { ascending: false });

  return (
    <GeoPortStudio
      initialLocations={(data ?? []) as SavedLocation[]}
      initialDbError={error ? error.message : null}
    />
  );
}

export default function Page() {
  return (
    <Suspense
      fallback={
        <div className="flex h-screen items-center justify-center bg-slate-950 text-sm text-slate-400">
          Loading GeoPort Studio…
        </div>
      }
    >
      <StudioLoader />
    </Suspense>
  );
}
