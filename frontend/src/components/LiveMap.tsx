import { useEffect, useRef, useState } from "react";
import { LocateFixed, Maximize } from "lucide-react";
import type { Fix, Point, Route } from "../lib/navigation";
import type { Course, PositionStart, Start } from "../lib/walk";

type Frame = { at: number; fix?: Fix; target?: Point };
type Props = {
  start: Start | null;
  course?: Course | null;
  onPick?: (point: PositionStart) => void;
  route?: Route;
  frame?: Frame;
  navigation?: boolean;
};

export default function LiveMap({ start, course, onPick, route, frame, navigation }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const controls = useRef<{
    paint: (frame: Frame) => void; fit: () => void; follow: () => void;
  } | null>(null);
  const latest = useRef<Frame | undefined>(undefined);
  useEffect(() => {
    latest.current = frame;
    if (frame) controls.current?.paint(frame);
  }, [frame]);

  useEffect(() => {
    if (!el.current) return;
    const container = el.current;
    let disposed = false;
    let cleanup: (() => void) | undefined;
    setFailed(false);
    import("leaflet").then(L => {
      if (disposed) return;
      const map = L.map(container, {
        zoomControl: false, scrollWheelZoom: !!onPick || !!route, minZoom: 3,
        maxBounds: [[-85, -180], [85, 180]], maxBoundsViscosity: 1,
      });
      L.control.zoom({position: "bottomright", zoomInTitle: "拡大", zoomOutTitle: "縮小"}).addTo(map);
      map.attributionControl.setPrefix(false);
      if (course?.type === "streets") {
        map.attributionControl.addAttribution('<a href="https://openfreemap.org">OpenFreeMap</a> <a href="https://openmaptiles.org">© OpenMapTiles</a>');
      }
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19, noWrap: true,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).on("tileerror", () => { if (!disposed) setFailed(true); }).addTo(map);
      const points = course?.points;
      const center = points?.[0] ?? (start && "latitude" in start ? [start.latitude, start.longitude] as [number, number] : null);
      if (points) L.polyline(points, {color: "white", weight: 10}).addTo(map);
      const line = points && L.polyline(points, {color: "#f75c26", weight: 6}).addTo(map);
      if (center || onPick) {
        const marker = L.marker(center ?? [0, 0], {
          draggable: !!onPick, autoPan: !!onPick, title: "出発地点",
          icon: L.divIcon({className: "walk-pin", iconSize: [30, 30], iconAnchor: [15, 34]}),
        });
        if (center) marker.addTo(map);
        if (onPick) {
          function move({lat, lng}: L.LatLng) {
            const latitude = Math.max(-85, Math.min(85, lat));
            const longitude = Math.max(-180, Math.min(180, lng));
            marker.setLatLng([latitude, longitude]).addTo(map);
            if (map.getZoom() < 14) map.setView([latitude, longitude], Math.min(15, map.getZoom() + 4));
            onPick?.({type: "pin", name: "地図で指定", latitude, longitude});
          }
          marker.on("dragend", () => move(marker.getLatLng()));
          map.on("click", e => move(e.latlng));
        }
      }
      function fit() {
        map.invalidateSize();
        if (line) map.fitBounds(line.getBounds(), {
          paddingTopLeft: [32, route ? 60 : 94], paddingBottomRight: [52, 38], maxZoom: 17,
          animate: false,
        });
        else if (center) map.setView(center, 16);
        else map.setView([35.6, 137.9], 5);
      }
      fit();
      let following = false;
      if (route) {
        const traveled = L.polyline([], { color: "#14735c", weight: 6, interactive: false }).addTo(map);
        const walker = L.marker(route.points[0], {
          interactive: false, keyboard: false, zIndexOffset: 1000,
          icon: L.divIcon({className: navigation ? "walker position-dot" : "walker", iconSize: [22, 22]}),
        });
        const radius = L.circle(route.points[0], { color: "#2479eb", weight: 1, fillOpacity: .12, interactive: false });
        const target = L.circleMarker(route.points[0], { radius: 8, color: "#fff", weight: 3,
          fillColor: "#193936", fillOpacity: 1, interactive: false });
        let first = true;
        map.on("dragstart", () => { following = false; });
        function follow() {
          const fix = latest.current?.fix;
          if (!fix) return;
          following = true;
          map.setView(fix.point, 17, { animate: false });
        }
        function paint({ at, fix, target: goal }: Frame) {
          const path = route!.traveled(at);
          traveled.setLatLngs(path);
          if (goal) target.setLatLng(goal).addTo(map);
          else target.remove();
          if (!navigation) walker.setLatLng(path[path.length-1]).addTo(map);
          else if (fix) {
            radius.setLatLng(fix.point).setRadius(fix.accuracy).addTo(map);
            walker.setLatLng(fix.point).addTo(map);
            if (first) { first = false; follow(); }
            else if (following) map.panTo(fix.point, { animate: false });
          } else { radius.remove(); walker.remove(); }
        }
        controls.current = { paint, follow, fit: () => { following = false; fit(); } };
        if (latest.current) paint(latest.current);
      }
      const observer = new ResizeObserver(() => {
        map.invalidateSize();
        if (line && !following) fit();
      });
      observer.observe(container);
      cleanup = () => { observer.disconnect(); map.remove(); };
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; controls.current = null; cleanup?.(); };
  }, [start, course, onPick, navigation, route]);
  return <>
    <div ref={el} className="live-map" aria-label={onPick ? "出発地点を選ぶ地図" : "散歩コースの地図"} />
    {route && <div className="map-controls">
      {navigation && frame?.fix && <button onClick={() => controls.current?.follow()}><LocateFixed size={18}/>現在地</button>}
      <button className="fit-route" onClick={() => controls.current?.fit()}><Maximize size={16}/>全体表示</button>
    </div>}
    {failed && <span className="map-warning">地図の一部を読み込めませんでした</span>}
  </>;
}
