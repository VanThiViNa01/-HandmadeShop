import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import api from '../services/api'
import { applyMapAddressToAddressForm } from '../utils/addressBook'
import './AccountAddressBook.css'

const DeliveryLocationPicker = lazy(() => import('../components/DeliveryLocationPicker'))

const EMPTY_ADDRESS = { receiver_name: '', receiver_phone: '', address_line: '', ward: '', district: '', province: '', latitude: null, longitude: null, is_default: false }

function AddressBook() {
  const [addresses, setAddresses] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editingId, setEditingId] = useState(null)
  const [form, setForm] = useState(EMPTY_ADDRESS)
  const [manualAddressFields, setManualAddressFields] = useState(new Set())
  const [formOpen, setFormOpen] = useState(false)
  const [locationPickerOpen, setLocationPickerOpen] = useState(false)
  const [coordinateStorageReady, setCoordinateStorageReady] = useState(false)

  const loadAddresses = useCallback(async () => {
    setIsLoading(true)
    setError('')
    try {
      const response = await api.get('/addresses')
      setAddresses(Array.isArray(response.data?.data) ? response.data.data : [])
      setCoordinateStorageReady(response.data?.capabilities?.delivery_coordinates === true)
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể tải sổ địa chỉ. Vui lòng thử lại.')
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    api.get('/addresses').then((response) => {
      if (active) {
        setAddresses(Array.isArray(response.data?.data) ? response.data.data : [])
        setCoordinateStorageReady(response.data?.capabilities?.delivery_coordinates === true)
      }
    }).catch((requestError) => {
      if (active) setError(requestError.response?.data?.message || 'Không thể tải sổ địa chỉ. Vui lòng thử lại.')
    }).finally(() => { if (active) setIsLoading(false) })
    return () => { active = false }
  }, [])

  const beginCreate = () => { setEditingId(null); setForm(EMPTY_ADDRESS); setManualAddressFields(new Set()); setFormOpen(true); setError(''); setNotice('') }
  const beginEdit = (address) => {
    setEditingId(address.id)
    const addressForm = { receiver_name: address.receiver_name || '', receiver_phone: address.receiver_phone || '', address_line: address.address_line || '', ward: address.ward || '', district: address.district || '', province: address.province || '', latitude: address.latitude ?? null, longitude: address.longitude ?? null, is_default: Number(address.is_default) === 1 }
    setForm(addressForm)
    setManualAddressFields(new Set(['address_line', 'ward', 'province'].filter((field) => Boolean(addressForm[field]))))
    setFormOpen(true)
    setError('')
    setNotice('')
  }
  const closeForm = () => { setFormOpen(false); setEditingId(null); setForm(EMPTY_ADDRESS); setManualAddressFields(new Set()) }
  const change = (event) => {
    const { name, value, checked, type } = event.target
    if (['address_line', 'ward', 'province'].includes(name)) setManualAddressFields((current) => new Set(current).add(name))
    setForm((current) => ({ ...current, [name]: type === 'checkbox' ? checked : value,
      ...(['address_line', 'ward', 'district', 'province'].includes(name) ? { latitude: null, longitude: null } : {}) }))
  }

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true); setError(''); setNotice('')
    try {
      const path = editingId ? `/addresses/${editingId}` : '/addresses'
      const response = editingId ? await api.put(path, form) : await api.post(path, form)
      setNotice(response.data?.message || (editingId ? 'Đã cập nhật địa chỉ.' : 'Đã thêm địa chỉ.'))
      closeForm()
      await loadAddresses()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể lưu địa chỉ. Vui lòng kiểm tra lại thông tin.')
    } finally { setBusy(false) }
  }

  const setDefault = async (addressId) => {
    setBusy(true); setError(''); setNotice('')
    try {
      const response = await api.patch(`/addresses/${addressId}/default`)
      setNotice(response.data?.message || 'Đã đặt địa chỉ mặc định.')
      await loadAddresses()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể đặt địa chỉ mặc định.')
    } finally { setBusy(false) }
  }

  const remove = async (address) => {
    if (!window.confirm(`Bạn có chắc muốn xóa địa chỉ của ${address.receiver_name}?`)) return
    setBusy(true); setError(''); setNotice('')
    try {
      const response = await api.delete(`/addresses/${address.id}`)
      setNotice(response.data?.message || 'Đã xóa địa chỉ.')
      await loadAddresses()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể xóa địa chỉ.')
    } finally { setBusy(false) }
  }

  return (
    <section className="account-address-book" aria-labelledby="account-address-title">
      <div className="account-address-heading">
        <div><span>Giao hàng thuận tiện</span><h2 id="account-address-title">Sổ địa chỉ</h2><p>Lưu các địa chỉ nhận hàng để chọn nhanh khi thanh toán.</p></div>
        {!formOpen && <button type="button" className="account-address-primary" onClick={beginCreate}>+ Thêm địa chỉ</button>}
      </div>

      {notice && <p className="account-address-notice" role="status">{notice}</p>}
      {error && <p className="account-address-error" role="alert">{error}</p>}
      {isLoading ? <div className="account-address-state" role="status">Đang tải địa chỉ…</div> : error && addresses.length === 0 ? (
        <div className="account-address-state"><strong>Chưa tải được sổ địa chỉ</strong><span>Địa chỉ của bạn chưa bị thay đổi.</span><button type="button" onClick={loadAddresses}>Thử tải lại</button></div>
      ) : addresses.length === 0 ? (
        <div className="account-address-state"><strong>Bạn chưa lưu địa chỉ nào</strong><span>Thêm địa chỉ để điền nhanh thông tin nhận hàng ở bước thanh toán.</span>{!formOpen && <button type="button" onClick={beginCreate}>Thêm địa chỉ đầu tiên</button>}</div>
      ) : (
        <div className="account-address-list">
          {addresses.map((address) => (
            <article className="account-address-card" key={address.id}>
              <div className="account-address-card__top"><div><strong>{address.receiver_name}</strong><span>{address.receiver_phone}</span></div>{Number(address.is_default) === 1 && <span className="account-address-default">Mặc định</span>}</div>
              <p>{[address.address_line, address.ward, address.district, address.province].filter(Boolean).join(', ')}</p>
              <div className="account-address-actions">
                {Number(address.is_default) !== 1 && <button type="button" onClick={() => setDefault(address.id)} disabled={busy}>Đặt mặc định</button>}
                <button type="button" onClick={() => beginEdit(address)} disabled={busy}>Chỉnh sửa</button>
                <button type="button" className="is-danger" onClick={() => remove(address)} disabled={busy}>Xóa</button>
              </div>
            </article>
          ))}
        </div>
      )}

      {formOpen && <form className="account-address-form" onSubmit={submit}>
        <div className="account-address-form__heading"><h3>{editingId ? 'Chỉnh sửa địa chỉ' : 'Thêm địa chỉ mới'}</h3><button type="button" onClick={closeForm} aria-label="Đóng biểu mẫu">×</button></div>
        <div className="account-address-form__grid">
          <label>Tên người nhận<input name="receiver_name" maxLength="100" autoComplete="name" required value={form.receiver_name} onChange={change} /></label>
          <label>Số điện thoại<input name="receiver_phone" maxLength="20" type="tel" autoComplete="tel" required value={form.receiver_phone} onChange={change} /></label>
          <label className="is-wide">Địa chỉ chi tiết<input name="address_line" maxLength="255" autoComplete="street-address" required value={form.address_line} onChange={change} placeholder="Số nhà, hẻm/ngõ, tên đường…" /></label>
          <label>Phường / xã<input name="ward" maxLength="100" autoComplete="address-level3" value={form.ward} onChange={change} /></label>
          <label className="is-wide">Tỉnh / thành phố<input name="province" maxLength="100" autoComplete="address-level1" value={form.province} onChange={change} /></label>
        </div>
        <div className="account-address-map-action">
          <button type="button" onClick={() => setLocationPickerOpen(true)} disabled={!coordinateStorageReady}>Chọn trên bản đồ</button>
          <span>{coordinateStorageReady ? 'Chọn ghim để lưu vị trí cùng địa chỉ; bạn có thể chỉnh sửa lại trước khi lưu.' : 'Lưu vị trí ghim sẽ khả dụng sau khi schema được triển khai.'}</span>
        </div>
        <label className="account-address-checkbox"><input type="checkbox" name="is_default" checked={form.is_default} onChange={change} />Đặt làm địa chỉ mặc định</label>
        <div className="account-address-form__actions"><button type="button" className="is-secondary" onClick={closeForm} disabled={busy}>Hủy</button><button type="submit" disabled={busy}>{busy ? 'Đang lưu…' : editingId ? 'Lưu thay đổi' : 'Lưu địa chỉ'}</button></div>
      </form>}
      {locationPickerOpen && <Suspense fallback={<div className="account-address-state" role="status">Đang mở bản đồ…</div>}>
        <DeliveryLocationPicker
          onCancel={() => setLocationPickerOpen(false)}
          initialPosition={form.latitude != null && form.longitude != null ? [Number(form.latitude), Number(form.longitude)] : null}
          onConfirm={({ address, coordinates }) => {
            setForm((current) => applyMapAddressToAddressForm(current, address, coordinates, manualAddressFields))
            if (address?.replace_mapped_fields) setManualAddressFields(new Set())
            setLocationPickerOpen(false)
          }}
        />
      </Suspense>}
    </section>
  )
}

export default AddressBook
