import { MAP_CENTER } from "./config.js";
import { escapeHtml, formatRand } from "./supabase.js";

const ROUTE_COLOURS = ["#126b5b", "#b35b2d", "#425f9b", "#83528c"];

function leaflet() {
  if (!window.L) {
    throw new Error("The free Leaflet map library did not load. Check your internet connection.");
  }
  return window.L;
}

export function createMap(element, center = MAP_CENTER) {
  const L = leaflet();
  const map = L.map(element, { scrollWheelZoom: false }).setView(
    [center.lat, center.lng],
    13,
  );

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  return { map, routeLayers: [], driverMarkers: [], pickupMarkers: [] };
}

export function drawRoutes(mapState, routes, onSelect) {
  if (!mapState) return;
  const L = leaflet();
  mapState.routeLayers.forEach((layer) => layer.remove());
  mapState.routeLayers = [];

  routes.forEach((route, index) => {
    const points = (route.path || []).map((point) => [point.lat, point.lng]);
    if (points.length < 2) return;

    const line = L.polyline(points, {
      color: ROUTE_COLOURS[index % ROUTE_COLOURS.length],
      weight: 5,
      opacity: 0.82,
    }).addTo(mapState.map);
    line.bindPopup(
      `<strong>${escapeHtml(route.name)}</strong><br>From ${formatRand(route.base_price)}`,
    );
    line.on("click", () => onSelect?.(route));
    mapState.routeLayers.push(line);
  });
}

export function drawDrivers(mapState, locations, labels = {}) {
  if (!mapState) return;
  const L = leaflet();
  mapState.driverMarkers.forEach((marker) => marker.remove());
  mapState.driverMarkers = [];

  locations.forEach((location) => {
    if (location.lat == null || location.lng == null) return;
    const label = labels[location.driver_id] || "Online taxi";
    const marker = L.marker([location.lat, location.lng], {
      icon: L.divIcon({
        className: "driver-pin",
        html: "<span aria-hidden=\"true\">T</span>",
        iconSize: [32, 32],
        iconAnchor: [16, 16],
      }),
    })
      .bindPopup(escapeHtml(label))
      .addTo(mapState.map);
    mapState.driverMarkers.push(marker);
  });
}

export function drawPickups(mapState, points) {
  if (!mapState) return;
  const L = leaflet();
  mapState.pickupMarkers.forEach((marker) => marker.remove());
  mapState.pickupMarkers = [];

  points.forEach((point) => {
    const marker = L.marker([point.lat, point.lng], {
      icon: L.divIcon({
        className: "pickup-pin",
        html: "<span aria-hidden=\"true\"></span>",
        iconSize: [20, 20],
        iconAnchor: [10, 10],
      }),
    })
      .bindPopup(escapeHtml(point.label || "Pickup spot"))
      .addTo(mapState.map);
    mapState.pickupMarkers.push(marker);
  });
}

export function focusPoint(mapState, lat, lng, zoom = 16) {
  if (!mapState) return;
  mapState.map.setView([lat, lng], zoom);
}
