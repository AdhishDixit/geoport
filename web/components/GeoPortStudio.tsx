"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bookmark,
  BookmarkPlus,
  Crosshair,
  Globe,
  Loader2,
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
  const [connectionMode, setConnectionMode] = useState<"local" | "remote">("local");
  const [bridgeUrl, setBridgeUrl] = useState<string>("");
  const [bridgeToken, setBridgeToken] = useState<string>("");
  const [showRemoteIpForm, setShowRemoteIpForm] = useState<boolean>(false);
  const [remoteIpHost, setRemoteIpHost] = useState<string>("");
  const [remoteIpPort, setRemoteIpPort] = useState<string>("49152");
  const [remoteIpUdid, setRemoteIpUdid] = useState<string>("");
  const [isTestingBridge, setIsTestingBridge] = useState<boolean>(false);

  const [toasts, setToasts] = useState<Toast[]>([]);

  useEffect(() => {
    try {
      const savedMode = localStorage.getItem("geoport.connectionMode");
      const savedUrl = localStorage.getItem("geoport.bridgeUrl");
      const savedToken = localStorage.getItem("geoport.bridgeToken");
      if (savedMode === "remote") setConnectionMode("remote");
      if (savedUrl) setBridgeUrl(savedUrl);
      if (savedToken) setBridgeToken(savedToken);
    } catch {
      // ignore storage errors
    }
  }, []);

  const bridgeFetch = useCallback(
    async (
      endpoint: string,
      init: RequestInit = {},
      override?: { mode: "local" | "remote"; url: string; token: string }
    ) => {
      const mode = override?.mode ?? connectionMode;
      const url = (override?.url ?? bridgeUrl).trim();
      const token = (override?.token ?? bridgeToken).trim();
      const headers = new Headers(init.headers);
      if (mode === "remote" && url) {
        headers.set("x-bridge-url", url);
      }
      if (token) {
        headers.set("x-bridge-token", token);
      }
      return fetch(`/api/bridge/${endpoint}`, { ...init, headers });
    },
    [bridgeToken, bridgeUrl, connectionMode]
  );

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

  const refreshDevices = useCallback(
    async (override?: { mode: "local" | "remote"; url: string; token: string }) => {
      setIsLoadingDevices(true);
      try {
        const res = await bridgeFetch("list_devices", {}, override);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (res.status === 401) {
            pushToast("error", "Invalid Access Token for Remote Bridge.");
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
    },
    [bridgeFetch, pushToast]
  );

  useEffect(() => {
    void refreshDevices();
  }, [refreshDevices]);

  const handleSaveAndTestBridge = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedUrl = bridgeUrl.trim().replace(/\/+$/, "");
    const trimmedToken = bridgeToken.trim();
    if (!trimmedUrl) {
      pushToast("error", "Enter your Remote Bridge HTTPS URL.");
      return;
    }
    setIsTestingBridge(true);
    try {
      const override = {
        mode: "remote" as const,
        url: trimmedUrl,
        token: trimmedToken,
      };
      const healthRes = await bridgeFetch("health", {}, override);
      const health = await healthRes.json().catch(() => ({}));
      if (!healthRes.ok) {
        throw new Error(health?.error || `Health check failed (HTTP ${healthRes.status})`);
      }
      setConnectionMode("remote");
      setBridgeUrl(trimmedUrl);
      setBridgeToken(trimmedToken);
      try {
        localStorage.setItem("geoport.connectionMode", "remote");
        localStorage.setItem("geoport.bridgeUrl", trimmedUrl);
        localStorage.setItem("geoport.bridgeToken", trimmedToken);
      } catch {
        // ignore storage errors
      }
      setBackendOffline(false);
      pushToast("success", "Connected to Remote Bridge.");
      await refreshDevices(override);
    } catch (err) {
      pushToast(
        "error",
        err instanceof Error ? err.message : "Could not reach Remote Bridge."
      );
    } finally {
      setIsTestingBridge(false);
    }
  };

  const handleSwitchMode = (mode: "local" | "remote") => {
    setConnectionMode(mode);
    try {
      localStorage.setItem("geoport.connectionMode", mode);
    } catch {
      // ignore storage errors
    }
    if (mode === "local") {
      void refreshDevices({ mode: "local", url: "", token: "" });
    }
  };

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
      pushToast("info", `Loaded "${loc.name}".`);
    },
    [pushToast, setSelectedCoords]
  );

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-950 text-slate-100 md:flex-row">
      {/* Sidebar */}
      <aside className="flex h-auto max-h-[55vh] w-full flex-col border-b border-slate-800 bg-slate-900/95 md:h-full md:max-h-none md:w-[390px] md:shrink-0 md:border-r md:border-b-0">
        {/* Header */}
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
                Flask USB bridge + Supabase DB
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
          {/* Device Control */}
          <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-xs font-semibold tracking-wider text-slate-400 uppercase">
                <Smartphone className="h-3.5 w-3.5" />
                iPhone Connection
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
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
                {isConnected
                  ? "Connected"
                  : backendOffline
                    ? "Flask offline"
                    : "Disconnected"}
              </span>
            </div>

            {/* Local vs Over Internet switch */}
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-slate-900 p-1 text-xs">
              <button
                type="button"
                onClick={() => handleSwitchMode("local")}
                className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 font-medium transition ${
                  connectionMode === "local"
                    ? "bg-sky-500/20 text-sky-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
                Local
              </button>
              <button
                type="button"
                onClick={() => handleSwitchMode("remote")}
                className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 font-medium transition ${
                  connectionMode === "remote"
                    ? "bg-sky-500/20 text-sky-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Globe className="h-3.5 w-3.5" />
                Over Internet
              </button>
            </div>

            {connectionMode === "remote" && (
              <form onSubmit={handleSaveAndTestBridge} className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
                <input
                  type="url"
                  value={bridgeUrl}
                  onChange={(e) => setBridgeUrl(e.target.value)}
                  placeholder="https://your-tunnel.trycloudflare.com"
                  className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 placeholder:text-slate-500 outline-none focus:border-sky-500"
                />
                <input
                  type="password"
                  value={bridgeToken}
                  onChange={(e) => setBridgeToken(e.target.value)}
                  placeholder="Access Token (from ./start-remote.sh)"
                  className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 placeholder:text-slate-500 outline-none focus:border-sky-500"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] text-slate-500">
                    Stored only in this browser
                  </span>
                  <button
                    type="submit"
                    disabled={isTestingBridge}
                    className="rounded-md bg-sky-500/20 px-2.5 py-1 text-[11px] font-medium text-sky-300 transition hover:bg-sky-500 hover:text-slate-950 disabled:opacity-50"
                  >
                    {isTestingBridge ? "Testing…" : "Test & Save"}
                  </button>
                </div>
              </form>
            )}

            {backendOffline && (
              <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {connectionMode === "remote" ? (
                  <>
                    Run <code className="font-mono">./start-remote.sh</code> on your Mac and paste the HTTPS Bridge URL + token above.
                  </>
                ) : (
                  <>
                    Start Flask backend on port 54321:{" "}
                    <code className="font-mono">.venv/bin/python src/main.py --port 54321</code>{" "}
                    or switch to <strong>Over Internet</strong>.
                  </>
                )}
              </p>
            )}

            <div className="flex gap-2">
              <select
                value={selectedDeviceKey}
                onChange={(e) => setSelectedDeviceKey(e.target.value)}
                disabled={isConnected || devices.length === 0}
                className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500 disabled:opacity-60"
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
                className="rounded-lg border border-slate-700 bg-slate-800 p-2 text-slate-300 transition hover:bg-slate-700 disabled:opacity-50"
                title="Refresh devices"
              >
                <RefreshCw
                  className={`h-4 w-4 ${isLoadingDevices ? "animate-spin" : ""}`}
                />
              </button>
            </div>

            {isConnected ? (
              <div className="space-y-2">
                <p className="truncate text-xs text-emerald-300">
                  {connectedLabel}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void handleSimulate()}
                    disabled={isSimulating}
                    className="flex items-center justify-center gap-1.5 rounded-lg bg-sky-500 px-3 py-2 text-sm font-medium text-slate-950 transition hover:bg-sky-400 disabled:opacity-60"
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
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-40"
                  >
                    <Square className="h-3.5 w-3.5" />
                    Stop GPS
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDisconnect()}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-800 py-1.5 text-xs text-slate-400 transition hover:border-slate-700 hover:text-slate-200"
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
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-500 px-3 py-2 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
              >
                {isConnecting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Smartphone className="h-4 w-4" />
                )}
                Connect Device
              </button>
            )}

            {/* Remote IP / VPN pairing toggle */}
            {!isConnected && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setShowRemoteIpForm((v) => !v)}
                  className="flex items-center gap-1.5 text-[11px] text-slate-400 transition hover:text-sky-300"
                >
                  <Wifi className="h-3 w-3" />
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
                        className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 placeholder:text-slate-500 outline-none focus:border-sky-500"
                      />
                      <input
                        type="number"
                        value={remoteIpPort}
                        onChange={(e) => setRemoteIpPort(e.target.value)}
                        placeholder="49152"
                        className="w-20 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-[11px] text-slate-100 outline-none focus:border-sky-500"
                      />
                    </div>
                    <input
                      type="text"
                      value={remoteIpUdid}
                      onChange={(e) => setRemoteIpUdid(e.target.value)}
                      placeholder="Optional UDID"
                      className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 placeholder:text-slate-500 outline-none focus:border-sky-500"
                    />
                    <button
                      type="submit"
                      disabled={isConnecting}
                      className="w-full rounded-md bg-slate-800 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
                    >
                      {isConnecting ? "Connecting…" : "Connect via Remote IP"}
                    </button>
                  </form>
                )}
              </div>
            )}
          </section>

          {/* Coordinates + Save to Supabase */}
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
                className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
              />
              <button
                type="button"
                onClick={handleApplyCoords}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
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
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 outline-none focus:border-amber-400"
              />
              <input
                type="text"
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
                placeholder="Optional note"
                maxLength={500}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 outline-none focus:border-amber-400"
              />
              <button
                type="submit"
                disabled={isSaving}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500/90 px-3 py-2 text-sm font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-60"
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

          {/* Saved Locations List */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-xs font-semibold tracking-wider text-slate-400 uppercase">
                <Bookmark className="h-3.5 w-3.5 text-amber-400" />
                Saved Locations ({savedLocations.length})
              </h2>
              <button
                type="button"
                onClick={() => void refreshSavedLocations()}
                className="text-xs text-slate-400 transition hover:text-slate-200"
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
                className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 outline-none focus:border-sky-500"
              />
            )}

            {filteredLocations.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 px-4 py-6 text-center text-xs text-slate-500">
                {savedLocations.length === 0
                  ? "No saved locations yet. Click the map and save your first favorite pin."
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
                            onClick={() =>
                              void handleSimulate(loc.latitude, loc.longitude)
                            }
                            disabled={isSimulating}
                            title="Teleport iPhone here"
                            className="rounded-lg bg-sky-500/15 p-1.5 text-sky-300 transition hover:bg-sky-500 hover:text-slate-950"
                          >
                            <Navigation className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDeleteLocation(loc)}
                          disabled={deletingId === loc.id}
                          title="Delete saved location"
                          className="rounded-lg p-1.5 text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-40"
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
      </aside>

      {/* Main Map Area */}
      <main className="relative flex-1 bg-slate-900">
        {/* Search Overlay */}
        <form
          onSubmit={handleSearch}
          className="absolute top-4 left-4 right-4 z-[1000] mx-auto flex max-w-md items-center gap-2 rounded-2xl border border-slate-700/80 bg-slate-950/90 px-3 py-2 shadow-2xl backdrop-blur"
        >
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search place or paste lat, lng…"
            className="min-w-0 flex-1 bg-transparent text-sm text-slate-100 placeholder:text-slate-500 outline-none"
          />
          <button
            type="submit"
            disabled={isSearching}
            className="rounded-lg bg-sky-500 px-3 py-1 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-60"
          >
            {isSearching ? "…" : "Go"}
          </button>
        </form>

        {/* Active Simulation Badge */}
        {simulatedCoords && (
          <div className="absolute bottom-5 left-4 z-[1000] flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-slate-950/90 px-3.5 py-2 text-xs text-emerald-300 shadow-xl backdrop-blur">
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

        {/* Toasts */}
        <div className="pointer-events-none absolute right-4 bottom-12 z-[1100] flex max-w-xs flex-col gap-2">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`rounded-xl border px-3.5 py-2.5 text-xs shadow-2xl backdrop-blur ${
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
    </div>
  );
}
