"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bookmark,
  BookmarkPlus,
  Crosshair,
  Loader2,
  Map as MapIcon,
  MapPin,
  Moon,
  Navigation,
  RefreshCw,
  Search,
  Smartphone,
  Square,
  Sun,
  Trash2,
  Unplug,
  Wifi,
  X,
} from "lucide-react";
import { createClient } from "@/utils/supabase/client";
import type { DeviceEntry, DeviceInfo, SavedLocation } from "@/types/geoport";

const MapView = dynamic(() => import("@/components/MapView"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-slate-900 text-slate-400">
      <Loader2 className="mr-2 h-5 w-5 animate-spin" />
      Loading map…
    </div>
  ),
});

interface Toast {
  id: number;
  kind: "success" | "error" | "info";
  message: string;
}

interface GeoPortStudioProps {
  initialLocations: SavedLocation[];
  initialDbError: string | null;
}

const DEFAULT_LAT = 37.7749;
const DEFAULT_LNG = -122.4194;

export default function GeoPortStudio({
  initialLocations,
  initialDbError,
}: GeoPortStudioProps) {
  const supabase = useMemo(() => createClient(), []);

  const [savedLocations, setSavedLocations] =
    useState<SavedLocation[]>(initialLocations);
  const [latitude, setLatitude] = useState<number>(DEFAULT_LAT);
  const [longitude, setLongitude] = useState<number>(DEFAULT_LNG);
  const [coordInput, setCoordInput] = useState<string>(
    `${DEFAULT_LAT}, ${DEFAULT_LNG}`
  );
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const [darkTiles, setDarkTiles] = useState<boolean>(true);

  const [newName, setNewName] = useState<string>("");
  const [newNotes, setNewNotes] = useState<string>("");
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [filterQuery, setFilterQuery] = useState<string>("");

  const [devices, setDevices] = useState<DeviceEntry[]>([]);
  const [selectedDeviceKey, setSelectedDeviceKey] = useState<string>("");
  const [isLoadingDevices, setIsLoadingDevices] = useState<boolean>(false);
  const [isConnecting, setIsConnecting] = useState<boolean>(false);
  const [isConnected, setIsConnected] = useState<boolean>(false);
  const [connectedLabel, setConnectedLabel] = useState<string>("");
  const [isSimulating, setIsSimulating] = useState<boolean>(false);
  const [simulatedCoords, setSimulatedCoords] = useState<{
    latitude: number;
    longitude: number;
  } | null>(null);
  const [backendOffline, setBackendOffline] = useState<boolean>(false);
  const [showRemoteIpForm, setShowRemoteIpForm] = useState<boolean>(false);
  const [remoteIpHost, setRemoteIpHost] = useState<string>("");
  const [remoteIpPort, setRemoteIpPort] = useState<string>("49152");
  const [remoteIpUdid, setRemoteIpUdid] = useState<string>("");
  const [mobileTab, setMobileTab] = useState<"map" | "device" | "saved">("map");

  const [toasts, setToasts] = useState<Toast[]>([]);

  const bridgeFetch = useCallback(async (endpoint: string, init: RequestInit = {}) => {
    return fetch(`/api/bridge/${endpoint}`, init);
  }, []);

  const pushToast = useCallback(
    (kind: Toast["kind"], message: string) => {
      const id = Date.now() + Math.floor(Math.random() * 1000);
      setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    []
  );

  useEffect(() => {
    if (initialDbError) {
      pushToast("error", `Supabase error: ${initialDbError}`);
    }
  }, [initialDbError, pushToast]);

  const setSelectedCoords = useCallback((lat: number, lng: number) => {
    const roundedLat = Number(lat.toFixed(6));
    const roundedLng = Number(lng.toFixed(6));
    setLatitude(roundedLat);
    setLongitude(roundedLng);
    setCoordInput(`${roundedLat}, ${roundedLng}`);
  }, []);

  const refreshDevices = useCallback(async () => {
    setIsLoadingDevices(true);
    try {
      const res = await bridgeFetch("list_devices");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 401) {
          pushToast("error", "Unauthorized: check GEOPORT_API_TOKEN.");
        } else if (res.status === 400 && data?.error) {
          setBackendOffline(true);
          setDevices([]);
          return;
        } else {
          throw new Error(data?.error || `Bridge returned HTTP ${res.status}`);
        }
        setDevices([]);
        return;
      }
      setBackendOffline(false);
      if (data?.error) {
        const msg = String(data.error).includes("PasswordProtected")
          ? "iPhone is locked. Unlock it, tap Trust if prompted, and refresh."
          : String(data.error);
        pushToast("error", msg);
        setDevices([]);
        return;
      }

      const entries: DeviceEntry[] = [];
      Object.entries(data || {}).forEach(([udid, connMap]) => {
        if (!connMap || typeof connMap !== "object") return;
        Object.entries(connMap as Record<string, DeviceInfo[]>).forEach(
          ([connectionType, list]) => {
            if (!Array.isArray(list)) return;
            list.forEach((info) => {
              const label = `${info.DeviceName} (${connectionType} · iOS ${info.ProductVersion})`;
              entries.push({
                key: `${udid}::${connectionType}`,
                udid,
                connectionType: info.ConnectionType || connectionType,
                label,
                info,
              });
            });
          }
        );
      });

      setDevices(entries);
      if (entries.length > 0) {
        setSelectedDeviceKey((prev) =>
          entries.some((e) => e.key === prev) ? prev : entries[0].key
        );
      } else {
        setSelectedDeviceKey("");
      }
    } catch {
      setBackendOffline(true);
      setDevices([]);
    } finally {
      setIsLoadingDevices(false);
    }
  }, [bridgeFetch, pushToast]);

  useEffect(() => {
    void refreshDevices();
  }, [refreshDevices]);

  const handleConnectRemoteIp = async (e: React.FormEvent) => {
    e.preventDefault();
    const host = remoteIpHost.trim();
    if (!host) {
      pushToast("error", "Enter the iPhone's Tailscale/WireGuard/LAN IP.");
      return;
    }
    setIsConnecting(true);
    try {
      const res = await bridgeFetch("connect_remote_ip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          host,
          port: Number(remoteIpPort) || 49152,
          udid: remoteIpUdid.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.error) {
        throw new Error(data?.error || `Remote IP connect failed (HTTP ${res.status})`);
      }
      setIsConnected(true);
      setConnectedLabel(
        `Remote IP (${host}:${Number(remoteIpPort) || 49152}${data.product_version ? ` · iOS ${data.product_version}` : ""})`
      );
      setBackendOffline(false);
      pushToast("success", `Connected to iPhone at ${host}.`);
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Remote IP connection failed."
      );
    } finally {
      setIsConnecting(false);
    }
  };

  const refreshSavedLocations = useCallback(async () => {
    const { data, error } = await supabase
      .from("saved_locations")
      .select("id, name, latitude, longitude, notes, created_at")
      .order("created_at", { ascending: false });

    if (error) {
      pushToast("error", `Failed to load saved locations: ${error.message}`);
      return;
    }
    setSavedLocations((data ?? []) as SavedLocation[]);
  }, [pushToast, supabase]);

  const handleSaveLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      pushToast("error", "Enter a name for this location.");
      return;
    }
    setIsSaving(true);
    try {
      const { data, error } = await supabase
        .from("saved_locations")
        .insert({
          name: trimmed,
          latitude,
          longitude,
          notes: newNotes.trim(),
        })
        .select("id, name, latitude, longitude, notes, created_at")
        .single();

      if (error) throw error;
      setSavedLocations((prev) => [data as SavedLocation, ...prev]);
      setNewName("");
      setNewNotes("");
      pushToast("success", `Saved "${trimmed}" to Supabase.`);
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Could not save location."
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteLocation = async (loc: SavedLocation) => {
    setDeletingId(loc.id);
    try {
      const { error } = await supabase
        .from("saved_locations")
        .delete()
        .eq("id", loc.id);
      if (error) throw error;
      setSavedLocations((prev) => prev.filter((item) => item.id !== loc.id));
      pushToast("info", `Deleted "${loc.name}".`);
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Could not delete location."
      );
    } finally {
      setDeletingId(null);
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;

    const coordMatch = q.match(
      /^\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*$/
    );
    if (coordMatch) {
      const lat = Number(coordMatch[1]);
      const lng = Number(coordMatch[2]);
      if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        setSelectedCoords(lat, lng);
        return;
      }
    }

    setIsSearching(true);
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`
      );
      const results = await res.json();
      if (!Array.isArray(results) || results.length === 0) {
        pushToast("info", `No location found for "${q}".`);
        return;
      }
      setSelectedCoords(Number(results[0].lat), Number(results[0].lon));
      if (!newName.trim()) {
        setNewName(String(results[0].display_name || q).split(",")[0].trim());
      }
    } catch {
      pushToast("error", "Search failed. Check your internet connection.");
    } finally {
      setIsSearching(false);
    }
  };

  const handleApplyCoords = () => {
    const match = coordInput.match(
      /^\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*$/
    );
    if (!match) {
      pushToast("error", "Use format: latitude, longitude (e.g. 37.7749, -122.4194)");
      return;
    }
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      pushToast("error", "Coordinates out of range.");
      return;
    }
    setSelectedCoords(lat, lng);
  };

  const handleConnect = async () => {
    const device = devices.find((d) => d.key === selectedDeviceKey);
    if (!device) {
      pushToast("error", "Select a connected iPhone first.");
      return;
    }
    setIsConnecting(true);
    try {
      const res = await bridgeFetch("connect_device", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          udid: device.udid,
          ios_version: device.info.ProductVersion,
          connType: device.connectionType,
          wifiState: device.info.wifiState ?? false,
        }),
      });
      const data = await res.json();
      if (data?.developer_mode_required) {
        pushToast(
          "error",
          "Developer Mode is off on this iPhone. Enable it in Settings → Privacy & Security → Developer Mode."
        );
        return;
      }
      if (data?.error || data?.Error) {
        pushToast("error", String(data.error || data.Error));
        return;
      }
      setIsConnected(true);
      setConnectedLabel(device.label);
      pushToast("success", `Connected to ${device.info.DeviceName}.`);
    } catch {
      pushToast("error", "Could not reach Flask backend on port 54321.");
    } finally {
      setIsConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    try {
      await bridgeFetch("stop_tunnel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      setIsConnected(false);
      setConnectedLabel("");
      setSimulatedCoords(null);
      pushToast("info", "Tunnel disconnected.");
    } catch {
      pushToast("error", "Failed to disconnect tunnel.");
    }
  };

  const handleSimulate = async (targetLat = latitude, targetLng = longitude) => {
    if (!isConnected) {
      pushToast("error", "Connect an iPhone before simulating location.");
      return;
    }
    setIsSimulating(true);
    try {
      setSelectedCoords(targetLat, targetLng);
      const upd = await bridgeFetch("update_location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: targetLat, lng: targetLng }),
      });
      if (!upd.ok) throw new Error("Failed to send coordinates to backend.");

      const res = await bridgeFetch("set_location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const text = await res.text();
      if (!res.ok) {
        let msg = text;
        try {
          msg = JSON.parse(text).error || text;
        } catch {
          // keep raw text
        }
        throw new Error(msg);
      }
      setSimulatedCoords({ latitude: targetLat, longitude: targetLng });
      pushToast(
        "success",
        `Simulating ${targetLat.toFixed(4)}, ${targetLng.toFixed(4)} on iPhone.`
      );
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Failed to simulate location."
      );
    } finally {
      setIsSimulating(false);
    }
  };

  const handleStopSimulation = async () => {
    setIsSimulating(true);
    try {
      const res = await bridgeFetch("stop_location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) throw new Error("Failed to clear simulated location.");
      setSimulatedCoords(null);
      pushToast("info", "Location simulation stopped. Real GPS restored.");
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Could not stop simulation."
      );
    } finally {
      setIsSimulating(false);
    }
  };

  const filteredLocations = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return savedLocations;
    return savedLocations.filter(
      (loc) =>
        loc.name.toLowerCase().includes(q) ||
        loc.notes.toLowerCase().includes(q)
    );
  }, [savedLocations, filterQuery]);

  const handleSelectSaved = useCallback(
    (loc: SavedLocation) => {
      setSelectedCoords(loc.latitude, loc.longitude);
      setMobileTab("map");
      pushToast("info", `Loaded "${loc.name}".`);
    },
    [pushToast, setSelectedCoords]
  );

  const deviceStatusBadge = (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${
        isConnected
          ? "bg-emerald-500/15 text-emerald-300"
          : backendOffline
            ? "bg-rose-500/15 text-rose-300"
            : "bg-slate-800 text-slate-300"
      }`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${
          isConnected
            ? "bg-emerald-400"
            : backendOffline
              ? "bg-rose-400"
              : "bg-slate-500"
        }`}
      />
      {isConnected ? "Connected" : backendOffline ? "Offline" : "Disconnected"}
    </span>
  );

  const deviceSection = (
    <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-xs font-semibold tracking-wider text-slate-400 uppercase">
          <Smartphone className="h-3.5 w-3.5" />
          iPhone Connection
        </h2>
        {deviceStatusBadge}
      </div>

      {backendOffline && (
        <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          Bridge offline. Ensure the Flask backend is running (or check{" "}
          <code className="font-mono">GEOPORT_FLASK_URL</code> on Vercel).
        </p>
      )}

      <div className="flex gap-2">
        <select
          value={selectedDeviceKey}
          onChange={(e) => setSelectedDeviceKey(e.target.value)}
          disabled={isConnected || devices.length === 0}
          className="min-h-[42px] min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-base text-slate-100 outline-none focus:border-sky-500 disabled:opacity-60 md:min-h-0 md:text-sm"
        >
          {devices.length === 0 ? (
            <option value="">No iPhone detected</option>
          ) : (
            devices.map((d) => (
              <option key={d.key} value={d.key}>
                {d.label}
              </option>
            ))
          )}
        </select>
        <button
          type="button"
          onClick={() => void refreshDevices()}
          disabled={isLoadingDevices || isConnected}
          className="flex min-h-[42px] min-w-[42px] items-center justify-center rounded-lg border border-slate-700 bg-slate-800 p-2 text-slate-300 transition hover:bg-slate-700 disabled:opacity-50 md:min-h-0 md:min-w-0"
          title="Refresh devices"
        >
          <RefreshCw
            className={`h-4 w-4 ${isLoadingDevices ? "animate-spin" : ""}`}
          />
        </button>
      </div>

      {isConnected ? (
        <div className="space-y-2">
          <p className="truncate text-xs text-emerald-300">{connectedLabel}</p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                void handleSimulate();
                setMobileTab("map");
              }}
              disabled={isSimulating}
              className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg bg-sky-500 px-3 py-2 text-sm font-medium text-slate-950 transition hover:bg-sky-400 disabled:opacity-60 md:min-h-0"
            >
              {isSimulating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Navigation className="h-4 w-4" />
              )}
              Simulate
            </button>
            <button
              type="button"
              onClick={() => void handleStopSimulation()}
              disabled={isSimulating || !simulatedCoords}
              className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-40 md:min-h-0"
            >
              <Square className="h-3.5 w-3.5" />
              Stop GPS
            </button>
          </div>
          <button
            type="button"
            onClick={() => void handleDisconnect()}
            className="flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-lg border border-slate-800 py-1.5 text-xs text-slate-400 transition hover:border-slate-700 hover:text-slate-200 md:min-h-0"
          >
            <Unplug className="h-3.5 w-3.5" />
            Disconnect Tunnel
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => void handleConnect()}
          disabled={isConnecting || devices.length === 0}
          className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-sky-500 px-3 py-2 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50 md:min-h-0"
        >
          {isConnecting ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Smartphone className="h-4 w-4" />
          )}
          Connect Device
        </button>
      )}

      {!isConnected && (
        <div className="pt-1">
          <button
            type="button"
            onClick={() => setShowRemoteIpForm((v) => !v)}
            className="flex items-center gap-1.5 py-1 text-xs text-slate-400 transition hover:text-sky-300 md:text-[11px]"
          >
            <Wifi className="h-3.5 w-3.5 md:h-3 md:w-3" />
            {showRemoteIpForm ? "Hide" : "Connect by Remote IP / VPN (Tailscale)"}
          </button>
          {showRemoteIpForm && (
            <form
              onSubmit={handleConnectRemoteIp}
              className="mt-2 space-y-2 rounded-lg border border-slate-800 bg-slate-900/70 p-2.5"
            >
              <div className="flex gap-2">
                <input
                  type="text"
                  value={remoteIpHost}
                  onChange={(e) => setRemoteIpHost(e.target.value)}
                  placeholder="iPhone IP (e.g. 100.x.y.z)"
                  className="min-h-[38px] min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-base text-slate-100 placeholder:text-slate-500 outline-none focus:border-sky-500 md:min-h-0 md:text-[11px]"
                />
                <input
                  type="number"
                  value={remoteIpPort}
                  onChange={(e) => setRemoteIpPort(e.target.value)}
                  placeholder="49152"
                  className="min-h-[38px] w-20 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-base text-slate-100 outline-none focus:border-sky-500 md:min-h-0 md:text-[11px]"
                />
              </div>
              <input
                type="text"
                value={remoteIpUdid}
                onChange={(e) => setRemoteIpUdid(e.target.value)}
                placeholder="Optional UDID"
                className="min-h-[38px] w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-base text-slate-100 placeholder:text-slate-500 outline-none focus:border-sky-500 md:min-h-0 md:text-[11px]"
              />
              <button
                type="submit"
                disabled={isConnecting}
                className="min-h-[40px] w-full rounded-md bg-slate-800 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50 md:min-h-0"
              >
                {isConnecting ? "Connecting…" : "Connect via Remote IP"}
              </button>
            </form>
          )}
        </div>
      )}
    </section>
  );

  const savedSection = (
    <div className="space-y-5">
      <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
        <h2 className="flex items-center gap-2 text-xs font-semibold tracking-wider text-slate-400 uppercase">
          <Crosshair className="h-3.5 w-3.5" />
          Selected Coordinates
        </h2>
        <div className="flex gap-2">
          <input
            type="text"
            value={coordInput}
            onChange={(e) => setCoordInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleApplyCoords();
            }}
            placeholder="lat, lng"
            className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-base text-slate-100 outline-none focus:border-sky-500 md:min-h-0 md:text-xs"
          />
          <button
            type="button"
            onClick={() => {
              handleApplyCoords();
              setMobileTab("map");
            }}
            className="min-h-[40px] shrink-0 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 md:min-h-0"
          >
            Move Pin
          </button>
        </div>

        <form onSubmit={handleSaveLocation} className="space-y-2 pt-1">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Label (e.g. Home, Tokyo Tower)"
            maxLength={120}
            className="min-h-[42px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-base text-slate-100 placeholder:text-slate-500 outline-none focus:border-amber-400 md:min-h-0 md:text-sm"
          />
          <input
            type="text"
            value={newNotes}
            onChange={(e) => setNewNotes(e.target.value)}
            placeholder="Optional note"
            maxLength={500}
            className="min-h-[40px] w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-base text-slate-200 placeholder:text-slate-500 outline-none focus:border-amber-400 md:min-h-0 md:text-xs"
          />
          <button
            type="submit"
            disabled={isSaving}
            className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-amber-500/90 px-3 py-2 text-sm font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-60 md:min-h-0"
          >
            {isSaving ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <BookmarkPlus className="h-4 w-4" />
            )}
            Save Pin to Supabase
          </button>
        </form>
      </section>

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-xs font-semibold tracking-wider text-slate-400 uppercase">
            <Bookmark className="h-3.5 w-3.5 text-amber-400" />
            Saved Locations ({savedLocations.length})
          </h2>
          <button
            type="button"
            onClick={() => void refreshSavedLocations()}
            className="rounded px-2 py-1 text-xs text-slate-400 transition hover:text-slate-200"
          >
            Sync
          </button>
        </div>

        {savedLocations.length > 3 && (
          <input
            type="text"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder="Filter saved places…"
            className="min-h-[40px] w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-base text-slate-200 placeholder:text-slate-500 outline-none focus:border-sky-500 md:min-h-0 md:text-xs"
          />
        )}

        {filteredLocations.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 px-4 py-6 text-center text-xs text-slate-500">
            {savedLocations.length === 0
              ? "No saved locations yet. Tap the map and save your first favorite pin."
              : "No saved locations match your filter."}
          </div>
        ) : (
          <ul className="space-y-2">
            {filteredLocations.map((loc) => (
              <li
                key={loc.id}
                className="group rounded-xl border border-slate-800 bg-slate-950/70 p-3 transition hover:border-slate-700"
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => handleSelectSaved(loc)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="truncate text-sm font-medium text-slate-100 group-hover:text-sky-300">
                      {loc.name}
                    </p>
                    <p className="font-mono text-[11px] text-slate-400">
                      {loc.latitude.toFixed(5)}, {loc.longitude.toFixed(5)}
                    </p>
                    {loc.notes && (
                      <p className="mt-1 line-clamp-2 text-xs text-slate-500">
                        {loc.notes}
                      </p>
                    )}
                  </button>
                  <div className="flex shrink-0 items-center gap-1">
                    {isConnected && (
                      <button
                        type="button"
                        onClick={() => {
                          void handleSimulate(loc.latitude, loc.longitude);
                          setMobileTab("map");
                        }}
                        disabled={isSimulating}
                        title="Teleport iPhone here"
                        className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg bg-sky-500/15 p-1.5 text-sky-300 transition hover:bg-sky-500 hover:text-slate-950 md:min-h-0 md:min-w-0"
                      >
                        <Navigation className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDeleteLocation(loc)}
                      disabled={deletingId === loc.id}
                      title="Delete saved location"
                      className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-1.5 text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-40 md:min-h-0 md:min-w-0"
                    >
                      {deletingId === loc.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-slate-950 text-slate-100 md:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden h-full w-[390px] shrink-0 flex-col border-r border-slate-800 bg-slate-900/95 md:flex">
        <header className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
              <MapPin className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-semibold tracking-tight text-white">
                GeoPort Studio
              </h1>
              <p className="text-xs text-slate-400">
                iPhone GPS Bridge + Supabase DB
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setDarkTiles((v) => !v)}
            className="rounded-lg border border-slate-700 bg-slate-800 p-2 text-slate-300 transition hover:bg-slate-700 hover:text-white"
            title={darkTiles ? "Switch to light map" : "Switch to dark map"}
          >
            {darkTiles ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {deviceSection}
          {savedSection}
        </div>
      </aside>

      {/* Mobile Compact Header */}
      <header className="flex shrink-0 items-center justify-between border-b border-slate-800 bg-slate-900/95 px-4 py-2.5 pt-[max(0.625rem,env(safe-area-inset-top))] md:hidden">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/15 text-sky-400">
            <MapPin className="h-4 w-4" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-white">
            GeoPort
          </span>
          {deviceStatusBadge}
        </div>
        <button
          type="button"
          onClick={() => setDarkTiles((v) => !v)}
          className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-700 bg-slate-800 text-slate-300 transition active:bg-slate-700"
          title={darkTiles ? "Switch to light map" : "Switch to dark map"}
        >
          {darkTiles ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
      </header>

      {/* Main Map Area */}
      <main className="relative min-h-0 flex-1 bg-slate-900">
        {/* Search Overlay */}
        <form
          onSubmit={(e) => {
            void handleSearch(e);
            setMobileTab("map");
          }}
          className="absolute top-3 left-3 right-3 z-[1000] mx-auto flex max-w-md items-center gap-2 rounded-2xl border border-slate-700/80 bg-slate-950/90 px-3 py-2 shadow-2xl backdrop-blur md:top-4 md:left-4 md:right-4"
        >
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search place or lat, lng…"
            className="min-w-0 flex-1 bg-transparent text-base text-slate-100 placeholder:text-slate-500 outline-none md:text-sm"
          />
          <button
            type="submit"
            disabled={isSearching}
            className="min-h-[34px] rounded-lg bg-sky-500 px-3 py-1 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-60 md:min-h-0"
          >
            {isSearching ? "…" : "Go"}
          </button>
        </form>

        {/* Mobile quick Simulate / Coordinates pill */}
        {mobileTab === "map" && (
          <div className="absolute right-3 bottom-4 left-3 z-[1000] flex items-center justify-between gap-2 rounded-2xl border border-slate-700/80 bg-slate-950/92 px-3 py-2.5 shadow-2xl backdrop-blur md:hidden">
            <div className="min-w-0 flex-1">
              <p className="truncate font-mono text-[11px] text-slate-200">
                {latitude.toFixed(5)}, {longitude.toFixed(5)}
              </p>
              <p className="text-[10px] text-slate-400">
                {simulatedCoords
                  ? "Simulating live on iPhone"
                  : isConnected
                    ? "Tap Simulate to teleport"
                    : "Tap map to place pin"}
              </p>
            </div>
            {isConnected ? (
              <div className="flex shrink-0 items-center gap-1.5">
                {simulatedCoords && (
                  <button
                    type="button"
                    onClick={() => void handleStopSimulation()}
                    disabled={isSimulating}
                    className="flex h-9 items-center gap-1 rounded-xl border border-slate-700 bg-slate-800 px-3 text-xs font-medium text-slate-200"
                  >
                    <Square className="h-3 w-3" />
                    Stop
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleSimulate()}
                  disabled={isSimulating}
                  className="flex h-9 items-center gap-1 rounded-xl bg-sky-500 px-3.5 text-xs font-semibold text-slate-950 disabled:opacity-60"
                >
                  {isSimulating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Navigation className="h-3.5 w-3.5" />
                  )}
                  Simulate
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setMobileTab("device")}
                className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-sky-500/20 px-3 text-xs font-medium text-sky-300"
              >
                <Smartphone className="h-3.5 w-3.5" />
                Connect
              </button>
            )}
          </div>
        )}

        {/* Desktop Active Simulation Badge */}
        {simulatedCoords && (
          <div className="absolute bottom-5 left-4 z-[1000] hidden items-center gap-2 rounded-xl border border-emerald-500/40 bg-slate-950/90 px-3.5 py-2 text-xs text-emerald-300 shadow-xl backdrop-blur md:flex">
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            <span>
              Simulating{" "}
              <strong className="font-mono">
                {simulatedCoords.latitude.toFixed(5)},{" "}
                {simulatedCoords.longitude.toFixed(5)}
              </strong>
            </span>
          </div>
        )}

        <MapView
          latitude={latitude}
          longitude={longitude}
          darkTiles={darkTiles}
          savedLocations={savedLocations}
          simulatedCoords={simulatedCoords}
          onSelectCoords={setSelectedCoords}
          onSelectSaved={handleSelectSaved}
        />

        {/* Mobile Bottom Sheet Drawer */}
        {mobileTab !== "map" && (
          <div className="absolute inset-0 z-[1050] flex flex-col justify-end md:hidden">
            <button
              type="button"
              aria-label="Close panel"
              onClick={() => setMobileTab("map")}
              className="flex-1 bg-slate-950/50 backdrop-blur-[1px]"
            />
            <div className="flex max-h-[72dvh] flex-col rounded-t-3xl border-t border-slate-700 bg-slate-900 shadow-2xl">
              <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
                <div className="flex items-center gap-2">
                  <span className="h-1 w-8 rounded-full bg-slate-700" />
                  <h2 className="text-sm font-semibold text-white">
                    {mobileTab === "device" ? "iPhone Connection" : "Saved Locations"}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileTab("map")}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white"
                  aria-label="Close drawer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto px-4 py-4">
                {mobileTab === "device" ? deviceSection : savedSection}
              </div>
            </div>
          </div>
        )}

        {/* Toasts */}
        <div className="pointer-events-none absolute top-16 left-3 right-3 z-[1100] flex flex-col items-center gap-2 md:top-auto md:left-auto md:right-4 md:bottom-12 md:max-w-xs md:items-end">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`w-full max-w-sm rounded-xl border px-3.5 py-2.5 text-xs shadow-2xl backdrop-blur ${
                t.kind === "success"
                  ? "border-emerald-500/40 bg-emerald-950/90 text-emerald-200"
                  : t.kind === "error"
                    ? "border-rose-500/40 bg-rose-950/90 text-rose-200"
                    : "border-slate-700 bg-slate-950/90 text-slate-200"
              }`}
            >
              {t.message}
            </div>
          ))}
        </div>
      </main>

      {/* Mobile Bottom Navigation Bar */}
      <nav className="grid shrink-0 grid-cols-3 border-t border-slate-800 bg-slate-950/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
        <button
          type="button"
          onClick={() => setMobileTab("map")}
          className={`flex flex-col items-center justify-center gap-1 py-2.5 text-[11px] font-medium transition ${
            mobileTab === "map" ? "text-sky-400" : "text-slate-400"
          }`}
        >
          <MapIcon className="h-5 w-5" />
          Map
        </button>
        <button
          type="button"
          onClick={() => setMobileTab("device")}
          className={`relative flex flex-col items-center justify-center gap-1 py-2.5 text-[11px] font-medium transition ${
            mobileTab === "device" ? "text-sky-400" : "text-slate-400"
          }`}
        >
          <span className="relative">
            <Smartphone className="h-5 w-5" />
            <span
              className={`absolute -top-0.5 -right-1 h-2 w-2 rounded-full ${
                isConnected
                  ? "bg-emerald-400"
                  : backendOffline
                    ? "bg-rose-400"
                    : "bg-slate-600"
              }`}
            />
          </span>
          Device
        </button>
        <button
          type="button"
          onClick={() => setMobileTab("saved")}
          className={`flex flex-col items-center justify-center gap-1 py-2.5 text-[11px] font-medium transition ${
            mobileTab === "saved" ? "text-amber-400" : "text-slate-400"
          }`}
        >
          <span className="relative">
            <Bookmark className="h-5 w-5" />
            {savedLocations.length > 0 && (
              <span className="absolute -top-1.5 -right-2.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-bold text-slate-950">
                {savedLocations.length}
              </span>
            )}
          </span>
          Saved
        </button>
      </nav>
    </div>
  );
}
