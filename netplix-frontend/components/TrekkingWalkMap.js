'use client';

import { useEffect, useRef } from 'react';

let L;

function loadLeaflet() {
  if (L) return;
  L = require('leaflet');
  delete L.Icon.Default.prototype._getIconUrl;
  L.Icon.Default.mergeOptions({
    iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon-2x.png',
    iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon.png',
    shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-shadow.png',
  });
}

/**
 * @param {{ courseTrack: {lat:number,lng:number}[], userTrack: {lat:number,lng:number}[], userPosition: {lat:number,lng:number}|null }} props
 */
export default function TrekkingWalkMap({ courseTrack = [], userTrack = [], userPosition = null }) {
  const hostRef = useRef(null);
  const mapRef = useRef(null);
  const layersRef = useRef([]);

  useEffect(() => {
    loadLeaflet();
    const host = hostRef.current;
    if (!host || mapRef.current) return undefined;
    const map = L.map(host, { scrollWheelZoom: true, zoomControl: true });
    map.setView([36.5, 127.8], 13);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);
    mapRef.current = map;
    const fix = () => map.invalidateSize();
    fix();
    const ro = new ResizeObserver(fix);
    ro.observe(host);
    if (host.parentElement) ro.observe(host.parentElement);
    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      layersRef.current = [];
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return undefined;
    layersRef.current.forEach((layer) => layer.remove());
    layersRef.current = [];

    const points = [];
    if (courseTrack.length > 1) {
      const line = L.polyline(
        courseTrack.map((p) => [p.lat, p.lng]),
        { color: '#38bdf8', weight: 4, opacity: 0.85 },
      ).addTo(map);
      layersRef.current.push(line);
      points.push(...courseTrack);
    }
    if (userTrack.length > 1) {
      const walked = L.polyline(
        userTrack.map((p) => [p.lat, p.lng]),
        { color: '#4ade80', weight: 5, opacity: 0.9 },
      ).addTo(map);
      layersRef.current.push(walked);
    }
    if (userPosition) {
      const marker = L.circleMarker([userPosition.lat, userPosition.lng], {
        radius: 9,
        color: '#fff',
        fillColor: '#22c55e',
        fillOpacity: 1,
        weight: 2,
      }).addTo(map);
      layersRef.current.push(marker);
      points.push(userPosition);
    }
    if (points.length) {
      map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng])), {
        padding: [28, 28],
        maxZoom: 15,
      });
    }
    map.invalidateSize();
    return undefined;
  }, [courseTrack, userTrack, userPosition]);

  return <div ref={hostRef} className="twk-leaflet" />;
}
