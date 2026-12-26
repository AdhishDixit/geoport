"use client";

import { useEffect, useRef } from "react";
import L from "leaflet";
import type { SavedLocation } from "@/types/geoport";

interface MapViewProps {
  latitude: number;
  longitude: number;
  darkTiles: boolean;
  savedLocations: SavedLocation[];
  simulatedCoords: { latitude: number; longitude: number } | null;
  onSelectCoords: (lat: number, lng: number) => void;
  onSelectSaved: (loc: SavedLocation) => void;
}

const OSM_TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

function makeActiveIcon(simulating: boolean) {
  const color = simulating ? "#10b981" : "#38bdf8";
  const ring = simulating ? "rgba(16,185,129,0.35)" : "rgba(56,189,248,0.3)";
  return L.divIcon({
    className: "geoport-active-pin",
    html: `<div style="position:relative;width:28px;height:28px;display:flex;align-items:center;justify-content:center;">
      <span style="position:absolute;width:28px;height:28px;border-radius:9999px;background:${ring};"></span>
      <span style="position:relative;width:14px;height:14px;border-radius:9999px;background:${color};border:2.5px solid #f8fafc;box-shadow:0 2px 8px rgba(0,0,0,0.45);"></span>
    </div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

function makeSavedIcon() {
  return L.divIcon({
    className: "geoport-saved-pin",
    html: `<div style="width:18px;height:18px;border-radius:9999px;background:#f59e0b;border:2px solid #0f172a;box-shadow:0 2px 6px rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;">
      <span style="width:5px;height:5px;border-radius:9999px;background:#0f172a;"></span>
    </div>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  });
}

export default function MapView({
  latitude,
  longitude,
  darkTiles,
  savedLocations,
  simulatedCoords,
  onSelectCoords,
  onSelectSaved,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileRef = useRef<L.TileLayer | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const savedLayerRef = useRef<L.LayerGroup | null>(null);
  const onSelectCoordsRef = useRef(onSelectCoords);
  const onSelectSavedRef = useRef(onSelectSaved);

  useEffect(() => {
    onSelectCoordsRef.current = onSelectCoords;
    onSelectSavedRef.current = onSelectSaved;
  }, [onSelectCoords, onSelectSaved]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [latitude, longitude],
      zoom: 12,
      zoomControl: false,
    });

    L.control.zoom({ position: "bottomright" }).addTo(map);

    const tile = L.tileLayer(OSM_TILES, {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(map);

    const marker = L.marker([latitude, longitude], {
      draggable: true,
      icon: makeActiveIcon(Boolean(simulatedCoords)),
    }).addTo(map);

    marker.on("dragend", () => {
      const pos = marker.getLatLng();
      onSelectCoordsRef.current(
        Number(pos.lat.toFixed(6)),
        Number(pos.lng.toFixed(6))
      );
    });

    map.on("click", (e: L.LeafletMouseEvent) => {
      onSelectCoordsRef.current(
        Number(e.latlng.lat.toFixed(6)),
        Number(e.latlng.lng.toFixed(6))
      );
    });

    const savedLayer = L.layerGroup().addTo(map);

    mapRef.current = map;
    tileRef.current = tile;
    markerRef.current = marker;
    savedLayerRef.current = savedLayer;

    const ro = new ResizeObserver(() => {
      map.invalidateSize();
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      tileRef.current = null;
      markerRef.current = null;
      savedLayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.classList.toggle("geoport-map-dark", darkTiles);
  }, [darkTiles]);

  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    if (!map || !marker) return;
    marker.setLatLng([latitude, longitude]);
    marker.setIcon(makeActiveIcon(Boolean(simulatedCoords)));
    const dist = map.getCenter().distanceTo([latitude, longitude]);
    if (dist > 500) {
      map.flyTo([latitude, longitude], Math.max(map.getZoom(), 13), {
        duration: 0.65,
      });
    }
  }, [latitude, longitude, simulatedCoords]);

  useEffect(() => {
    const layer = savedLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    savedLocations.forEach((loc) => {
      const m = L.marker([loc.latitude, loc.longitude], {
        icon: makeSavedIcon(),
        title: loc.name,
      });
      m.on("click", () => {
        onSelectSavedRef.current(loc);
      });
      m.bindTooltip(loc.name, { direction: "top", offset: [0, -10] });
      m.addTo(layer);
    });
  }, [savedLocations]);

  return <div ref={containerRef} className="h-full w-full" />;
}
