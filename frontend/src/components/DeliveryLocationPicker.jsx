import { useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import { MapContainer, Marker, TileLayer, useMap, useMapEvents } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import './DeliveryLocationPicker.css'
import { createRequestGuard, locateCurrentDeliveryPosition, reverseLookupDeliveryAddress, searchDeliveryAddress } from '../utils/deliveryLocation'

const VIETNAM_CENTER = [16.2, 106.2]
const VIETNAM_DEFAULT_ZOOM = 5.5
const TILE_URL = import.meta.env.VITE_OSM_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'

function normalizePosition(value) {
  const latitude = Array.isArray(value) ? Number(value[0]) : Number(value?.latitude)
  const longitude = Array.isArray(value) ? Number(value[1]) : Number(value?.longitude)
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null
  return [latitude, longitude]
}

const pinIcon = L.divIcon({
  className: 'delivery-location-pin',
  html: '<span></span>',
  iconSize: [28, 36],
  iconAnchor: [14, 34],
})

function MapClickHandler({ onPick }) {
  useMapEvents({ click: (event) => onPick([event.latlng.lat, event.latlng.lng]) })
  return null
}

function MapPositionController({ position }) {
  const map = useMap()
  useEffect(() => {
    if (position) map.setView(position, Math.max(map.getZoom(), 15), { animate: true })
  }, [map, position])

  useEffect(() => {
    const container = map.getContainer().parentElement
    let frame = requestAnimationFrame(() => map.invalidateSize({ pan: false }))
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => map.invalidateSize({ pan: false }))
    })
    if (container && observer) observer.observe(container)
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [map])
  return null
}

function DeliveryLocationPicker({ onConfirm, onCancel, initialPosition = null }) {
  const [position, setPosition] = useState(() => normalizePosition(initialPosition))
  const [searchText, setSearchText] = useState('')
  const [searchResults, setSearchResults] = useState([])
  const [resolvedAddress, setResolvedAddress] = useState(null)
  const [isResolvingAddress, setIsResolvingAddress] = useState(false)
  const [addressLookupError, setAddressLookupError] = useState('')
  const [isSearching, setIsSearching] = useState(false)
  const [isLocating, setIsLocating] = useState(false)
  const [isConfirming, setIsConfirming] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [tileError, setTileError] = useState(false)
  const markerPosition = useMemo(() => position, [position])
  const positionRef = useRef(normalizePosition(initialPosition))
  const resolvedAddressRef = useRef(null)
  const confirmingRef = useRef(false)
  const gpsRequestGuard = useRef(createRequestGuard())
  const searchRequestGuard = useRef(createRequestGuard())
  const lookupSequence = useRef(0)
  const lookupTimer = useRef(null)
  useEffect(() => () => {
    lookupSequence.current += 1
    gpsRequestGuard.current.invalidate()
    searchRequestGuard.current.invalidate()
    window.clearTimeout(lookupTimer.current)
  }, [])

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !isConfirming) onCancel()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isConfirming, onCancel])

  const changePosition = (nextPosition, knownAddress = null) => {
    const normalizedPosition = normalizePosition(nextPosition)
    if (!normalizedPosition) return
    gpsRequestGuard.current.invalidate()
    searchRequestGuard.current.invalidate()
    positionRef.current = normalizedPosition
    resolvedAddressRef.current = knownAddress || null
    setPosition(normalizedPosition)
    setSearchResults([])
    setIsSearching(false)
    setIsLocating(false)
    setNotice('')
    setError('')
    setAddressLookupError('')
    window.clearTimeout(lookupTimer.current)
    const currentSequence = ++lookupSequence.current
    if (knownAddress) {
      setResolvedAddress(knownAddress)
      setIsResolvingAddress(false)
      return
    }
    setResolvedAddress(null)
    setIsResolvingAddress(true)
    lookupTimer.current = window.setTimeout(() => {
      reverseLookupDeliveryAddress(normalizedPosition[0], normalizedPosition[1])
        .then((address) => {
          if (lookupSequence.current === currentSequence) {
            resolvedAddressRef.current = address
            setResolvedAddress(address)
          }
        })
        .catch(() => {
          if (lookupSequence.current === currentSequence) setAddressLookupError('Chưa lấy được địa chỉ từ vị trí này. Bạn vẫn có thể nhập địa chỉ chi tiết thủ công.')
        })
        .finally(() => {
          if (lookupSequence.current === currentSequence) setIsResolvingAddress(false)
        })
    }, 450)
  }

  const handleSearch = async (event) => {
    event.preventDefault()
    const requestVersion = searchRequestGuard.current.start()
    setIsSearching(true)
    setError('')
    setNotice('')
    try {
      const results = await searchDeliveryAddress(searchText)
      if (!searchRequestGuard.current.isCurrent(requestVersion)) return
      setSearchResults(results)
      if (!results.length) setNotice('Không tìm thấy địa chỉ. Bạn có thể chọn ghim trực tiếp trên bản đồ.')
    } catch (requestError) {
      if (!searchRequestGuard.current.isCurrent(requestVersion)) return
      setSearchResults([])
      setError(requestError.message || 'Không thể tìm địa chỉ lúc này.')
    } finally {
      if (searchRequestGuard.current.isCurrent(requestVersion)) setIsSearching(false)
    }
  }

  const handleUseCurrentLocation = () => {
    setError('')
    setNotice('')
    setIsLocating(true)
    const requestVersion = gpsRequestGuard.current.start()
    locateCurrentDeliveryPosition().then(({ latitude, longitude }) => {
      if (!gpsRequestGuard.current.isCurrent(requestVersion)) return
      changePosition([latitude, longitude])
      setNotice('Đã lấy vị trí hiện tại. Hãy kiểm tra ghim trước khi xác nhận.')
    }).catch((locationError) => {
      if (!gpsRequestGuard.current.isCurrent(requestVersion)) return
      setError(locationError.message || 'Không thể lấy vị trí hiện tại.')
    }).finally(() => {
      if (gpsRequestGuard.current.isCurrent(requestVersion)) setIsLocating(false)
    })
  }

  const handleConfirm = async () => {
    const selectedPosition = normalizePosition(positionRef.current)
    if (!selectedPosition || confirmingRef.current) return
    confirmingRef.current = true
    setIsConfirming(true)
    setError('')
    try {
      await onConfirm({
        coordinates: { latitude: selectedPosition[0], longitude: selectedPosition[1] },
        address: resolvedAddressRef.current || { address_line: '', ward: '', district: '', province: '' },
      })
    } catch (confirmError) {
      setError(confirmError?.message || 'Không thể xác nhận vị trí. Vui lòng thử lại.')
    } finally {
      confirmingRef.current = false
      setIsConfirming(false)
    }
  }

  return (
    <div className="delivery-location-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !isConfirming) onCancel() }}>
      <section className="delivery-location-modal" role="dialog" aria-modal="true" aria-labelledby="delivery-location-title">
        <header className="delivery-location-modal__header">
          <div><span>ĐỊA CHỈ GIAO HÀNG</span><h2 id="delivery-location-title">Chọn vị trí trên bản đồ</h2></div>
          <button type="button" className="delivery-location-modal__close" onClick={onCancel} disabled={isConfirming} aria-label="Đóng bản đồ">×</button>
        </header>

        <div className="delivery-location-modal__body">
          <p className="delivery-location-modal__privacy">Khi xem bản đồ, khu vực bản đồ, cụm từ tìm kiếm hoặc vị trí ghim có thể được gửi đến OpenStreetMap để tải bản đồ và lấy gợi ý. Bạn cũng có thể nhập địa chỉ thủ công.</p>

          <form className="delivery-location-search" onSubmit={handleSearch}>
            <input value={searchText} onChange={(event) => {
              searchRequestGuard.current.invalidate()
              setIsSearching(false)
              setSearchResults([])
              setSearchText(event.target.value)
            }} placeholder="Tìm đường, phường, quận hoặc tỉnh/thành" aria-label="Tìm địa chỉ" />
            <button type="submit" disabled={isSearching}>{isSearching ? 'Đang tìm…' : 'Tìm địa chỉ'}</button>
          </form>

          {searchResults.length > 0 && (
            <div className="delivery-location-results" aria-label="Kết quả tìm kiếm">
              {searchResults.map((result, index) => (
                <button key={`${result.latitude}:${result.longitude}:${index}`} type="button" onClick={() => {
                  changePosition([result.latitude, result.longitude], { ...result.address, replace_mapped_fields: true })
                  setNotice('Đã chọn kết quả. Bạn có thể kéo ghim để chỉnh lại vị trí.')
                  setError('')
                  setSearchResults([])
                }}>
                  <strong>{result.displayName.split(',')[0]}</strong><span>{result.displayName}</span>
                </button>
              ))}
            </div>
          )}

          <div className="delivery-location-map-wrap">
            <MapContainer center={position || VIETNAM_CENTER} zoom={position ? 15 : VIETNAM_DEFAULT_ZOOM} zoomSnap={0.5} scrollWheelZoom className="delivery-location-map">
              <TileLayer
                url={TILE_URL}
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors'
                eventHandlers={{ tileerror: () => setTileError(true) }}
              />
              <MapClickHandler onPick={changePosition} />
              <MapPositionController position={position} />
              {markerPosition && <Marker
                position={markerPosition}
                icon={pinIcon}
                draggable
                eventHandlers={{ dragend: (event) => {
                  const { lat, lng } = event.target.getLatLng()
                  changePosition([lat, lng])
                } }}
              />}
            </MapContainer>
            {!position && <div className="delivery-location-map-hint">Chạm vào bản đồ để đặt ghim vị trí</div>}
          </div>

          <div className="delivery-location-status" aria-live="polite">
            {error && <p className="is-error">{error}</p>}
            {notice && <p>{notice}</p>}
            {tileError && <p className="is-warning">Một số ô bản đồ chưa tải được. Bạn vẫn có thể thử chọn ghim hoặc nhập địa chỉ thủ công.</p>}
            {position && <div className="delivery-location-selected"><strong>Đã chọn vị trí</strong><small>{position[0].toFixed(5)}, {position[1].toFixed(5)}</small></div>}
            {isResolvingAddress && <p className="delivery-location-recognition" role="status">Đang nhận diện địa chỉ tại vị trí ghim…</p>}
            {addressLookupError && <p className="is-warning">{addressLookupError}</p>}
            {resolvedAddress && <div className="delivery-location-recognition">
              <strong>Địa chỉ bản đồ nhận diện</strong>
              <span>{resolvedAddress.display_name || [resolvedAddress.address_line, resolvedAddress.ward, resolvedAddress.district, resolvedAddress.province].filter(Boolean).join(', ') || 'Chưa có thông tin địa chỉ.'}</span>
              {(!resolvedAddress.has_house_number || !resolvedAddress.has_street_name) && <p className="is-warning">Bản đồ chưa xác định được số nhà. Vui lòng bổ sung địa chỉ chi tiết để giao hàng chính xác.</p>}
            </div>}
          </div>
        </div>

        <footer className="delivery-location-modal__actions">
          <button type="button" className="delivery-location-secondary" onClick={handleUseCurrentLocation} disabled={isLocating || isConfirming}>{isLocating ? 'Đang xác định…' : 'Dùng vị trí hiện tại'}</button>
          <div><button type="button" className="delivery-location-secondary" onClick={onCancel} disabled={isConfirming}>Hủy</button><button type="button" className="delivery-location-confirm" onClick={handleConfirm} disabled={!position || isConfirming || isResolvingAddress}>{isConfirming ? 'Đang xác nhận…' : isResolvingAddress ? 'Đang nhận diện địa chỉ…' : 'Xác nhận vị trí'}</button></div>
        </footer>
      </section>
    </div>
  )
}

export default DeliveryLocationPicker
