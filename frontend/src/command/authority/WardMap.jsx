import L from 'leaflet';
import { useEffect, useRef } from 'react';
export const TIERS = { normal: ['#2f9e62', 'Normal'], amber_local: ['#f0a202', 'Rising locally'], amber_spillover: ['#f0a202', 'Spillover from neighbours'], red_surge: ['#d7263d', 'Surge'] };
// ML may send "green" for normal; non-enumerable so the legend shows it once.
Object.defineProperty(TIERS, 'green', { value: TIERS.normal });
export default function WardMap({ geo, tiers, selected, onSelect }) {
  const el = useRef(), map = useRef(), layer = useRef(), pick = useRef(onSelect);
  pick.current = onSelect;
  useEffect(() => {
    map.current = L.map(el.current);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap, © CARTO' }).addTo(map.current);
    layer.current = L.geoJSON(geo, { onEachFeature: (f, l) => l.on('click', () => pick.current(f.properties.ward_id)).bindTooltip(String(f.properties.ward_name || f.properties.ward_id)) }).addTo(map.current);
    map.current.fitBounds(layer.current.getBounds());
    return () => map.current.remove();
  }, [geo]);
  useEffect(() => {
    layer.current.eachLayer((l) => {
      const id = l.feature.properties.ward_id, tier = tiers[id], color = TIERS[tier]?.[0] || '#94a3b8';
      const spill = tier === 'amber_spillover';
      l.setStyle({ color: id === selected ? '#16323a' : spill ? '#a86b00' : '#fff', weight: id === selected ? 4 : spill ? 3 : 1, fillColor: color, fillOpacity: spill ? 0.25 : 0.65 });
      l.getElement()?.classList.toggle('spill', spill && id !== selected);
    });
  }, [geo, tiers, selected]);
  useEffect(() => {
    layer.current.eachLayer((l) => l.feature.properties.ward_id === selected && map.current.flyToBounds(l.getBounds(), { maxZoom: 14 }));
  }, [selected]);
  return <div ref={el} className="isolate h-[65vh] min-h-[360px] rounded-lg border" aria-label="Ward risk map" />;
}
