const NOMINATIM_URL = 'https://nominatim.openstreetmap.org'
const OSM_REQUEST_INTERVAL_MS = 1100
const NOMINATIM_TIMEOUT_MS = 10000
const lookupCache = new Map()
let nextRequestAt = 0

export function createRequestGuard() {
  let version = 0
  return {
    start: () => ++version,
    invalidate: () => ++version,
    isCurrent: (requestVersion) => requestVersion === version,
  }
}

function getAddressLine(address = {}) {
  const building = address.house_number || address.building || ''
  const street = address.road || address.pedestrian || address.residential || address.footway || ''
  return [building, street].filter(Boolean).join(' ')
}

const ADMINISTRATIVE_VALUE_KEYS = [
  'ward', 'commune', 'suburb', 'quarter', 'neighbourhood', 'village', 'hamlet',
  'city_district', 'district', 'county', 'state_district', 'municipality', 'city', 'province', 'state',
]

function classifyVietnameseAdministrativeValue(value, sourceKey) {
  const name = String(value || '').trim().replace(/\s+/g, ' ')
  if (!name) return null

  if (/^(?:phường|xã|thị\s+trấn|đặc\s+khu)(?:\s|$)/iu.test(name)) return 'ward'
  if (/^(?:quận|huyện|thị\s+xã)(?:\s|$)/iu.test(name)) return 'district'
  if (/^tỉnh(?:\s|$)/iu.test(name)) return 'province'
  if (/^(?:thành\s+phố|tp\.?)(?:\s|$)/iu.test(name)
    && ['city', 'municipality', 'province', 'state'].includes(sourceKey)) return 'province'
  return null
}

function valueForAdministrativeLevel(address, targetLevel) {
  const matches = ADMINISTRATIVE_VALUE_KEYS
    .map((key) => ({ key, value: String(address[key] || '').trim().replace(/\s+/g, ' ') }))
    .filter(({ key, value }) => value && classifyVietnameseAdministrativeValue(value, key) === targetLevel)

  const uniqueValues = new Map(matches.map(({ value }) => [value.toLocaleLowerCase('vi'), value]))
  return uniqueValues.size === 1 ? [...uniqueValues.values()][0] : ''
}

export function addressFieldsFromMapResult(result) {
  const address = result?.address || {}
  return {
    address_line: getAddressLine(address),
    ward: valueForAdministrativeLevel(address, 'ward'),
    district: valueForAdministrativeLevel(address, 'district'),
    province: valueForAdministrativeLevel(address, 'province'),
  }
}

export function addressDetailsFromMapResult(result) {
  const source = result?.address || {}
  return {
    ...addressFieldsFromMapResult(result),
    display_name: result?.display_name || '',
    has_house_number: Boolean(source.house_number),
    has_street_name: Boolean(source.road || source.pedestrian || source.residential || source.footway),
  }
}

export function locateCurrentDeliveryPosition(geolocation = globalThis.navigator?.geolocation) {
  if (!geolocation) return Promise.reject(new Error('Trình duyệt không hỗ trợ định vị. Bạn có thể chọn ghim trên bản đồ.'))
  return new Promise((resolve, reject) => {
    geolocation.getCurrentPosition(
      ({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude }),
      (locationError) => {
        const messages = {
          1: 'Bạn chưa cấp quyền định vị. Có thể chọn ghim trên bản đồ thay thế.',
          2: 'Không xác định được vị trí hiện tại. Hãy chọn ghim trên bản đồ.',
          3: 'Định vị mất quá nhiều thời gian. Hãy chọn ghim trên bản đồ.',
        }
        reject(new Error(messages[locationError.code] || 'Không thể lấy vị trí hiện tại.'))
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 },
    )
  })
}

export async function fetchDeliveryGeocoding(url, timeoutMs = NOMINATIM_TIMEOUT_MS) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, {
      headers: { Accept: 'application/json', 'Accept-Language': 'vi' },
      signal: controller.signal,
    })
  } catch {
    if (controller.signal.aborted) {
      throw new Error('Dịch vụ tìm địa chỉ mất quá nhiều thời gian. Bạn có thể chọn ghim hoặc nhập địa chỉ thủ công.')
    }
    throw new Error('Không thể kết nối dịch vụ tìm địa chỉ. Bạn có thể chọn ghim hoặc nhập địa chỉ thủ công.')
  } finally {
    clearTimeout(timeout)
  }
}

async function requestNominatim(url, cacheKey) {
  if (lookupCache.has(cacheKey)) return lookupCache.get(cacheKey)

  const requestAt = Math.max(Date.now(), nextRequestAt)
  nextRequestAt = requestAt + OSM_REQUEST_INTERVAL_MS
  const delay = requestAt - Date.now()
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))

  const response = await fetchDeliveryGeocoding(url)
  if (!response.ok) throw new Error(`Dịch vụ tìm địa chỉ đang không phản hồi (${response.status}).`)
  const data = await response.json()
  lookupCache.set(cacheKey, data)
  return data
}

export async function searchDeliveryAddress(query) {
  const value = String(query || '').trim()
  if (value.length < 3) throw new Error('Nhập ít nhất 3 ký tự để tìm địa chỉ.')
  const params = new URLSearchParams({ format: 'jsonv2', countrycodes: 'vn', limit: '5', addressdetails: '1', q: value })
  const data = await requestNominatim(`${NOMINATIM_URL}/search?${params}`, `search:${value.toLocaleLowerCase('vi')}`)
  return Array.isArray(data) ? data.map((item) => ({
    latitude: Number(item.lat),
    longitude: Number(item.lon),
    displayName: item.display_name || '',
    address: addressDetailsFromMapResult(item),
  })).filter((item) => Number.isFinite(item.latitude) && Number.isFinite(item.longitude)) : []
}

export async function reverseLookupDeliveryAddress(latitude, longitude) {
  const lat = Number(latitude)
  const lon = Number(longitude)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('Vị trí bản đồ không hợp lệ.')
  const params = new URLSearchParams({ format: 'jsonv2', addressdetails: '1', lat: String(lat), lon: String(lon) })
  const data = await requestNominatim(`${NOMINATIM_URL}/reverse?${params}`, `reverse:${lat.toFixed(4)}:${lon.toFixed(4)}`)
  return addressDetailsFromMapResult(data)
}
