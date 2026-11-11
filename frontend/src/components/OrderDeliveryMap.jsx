import { useMemo } from 'react'
import L from 'leaflet'
import { MapContainer, Marker, TileLayer } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import './OrderDeliveryMap.css'

const icon = L.divIcon({ className: 'order-delivery-map-pin', html: '<span></span>', iconSize: [26, 34], iconAnchor: [13, 32] })

export default function OrderDeliveryMap({ latitude, longitude }) {
  const position = useMemo(() => [latitude, longitude], [latitude, longitude])
  const tiles = import.meta.env.VITE_OSM_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
  return <div className="order-delivery-map" aria-label="Vị trí giao hàng trên bản đồ">
    <MapContainer center={position} zoom={16} scrollWheelZoom={false}>
      <TileLayer url={tiles} attribution="&copy; OpenStreetMap contributors" />
      <Marker position={position} icon={icon} />
    </MapContainer>
    <small>{latitude.toFixed(6)}, {longitude.toFixed(6)} · © OpenStreetMap</small>
  </div>
}
