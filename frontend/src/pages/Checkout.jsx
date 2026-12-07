import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import api from '../services/api'
import { PAYMENT_METHOD_LABELS } from '../constants/payment'
import { getImageSrc } from '../utils/imageUrl'
import { notifyOrderPlaced } from '../utils/recommendationEvents'
import { addressToCheckoutForm, applyMapAddressToCheckoutForm, formatCheckoutShippingAddress } from '../utils/addressBook'
import './CheckoutAddress.css'
import './CheckoutVoucher.css'
import './Checkout.css'

const DeliveryLocationPicker = lazy(() => import('../components/DeliveryLocationPicker'))

const formatCurrency = (value) => Number(value || 0).toLocaleString('vi-VN') + 'đ'
const SHIPPING_FEE = 30000

const readSelectedCartItemIds = (locationState) => {
  if (locationState?.buyNowIntent) return []
  const idsFromState = locationState?.selectedCartItemIds

  if (Array.isArray(idsFromState) && idsFromState.length > 0) {
    return idsFromState.map(Number).filter((id) => Number.isInteger(id) && id > 0)
  }

  try {
    const idsFromStorage = JSON.parse(sessionStorage.getItem('checkoutCartItemIds') || '[]')
    if (Array.isArray(idsFromStorage)) {
      return idsFromStorage.map(Number).filter((id) => Number.isInteger(id) && id > 0)
    }
  } catch {
    return []
  }

  return []
}

const readBuyNowIntent = (locationState) => {
  if (locationState?.checkoutMode === 'cart' || Array.isArray(locationState?.selectedCartItemIds)) return null
  let candidate = locationState?.buyNowIntent
  if (!candidate) {
    try { candidate = JSON.parse(sessionStorage.getItem('buyNowIntent') || 'null') } catch { return null }
  }
  const productId = Number(candidate?.product_id)
  const quantity = Number(candidate?.quantity)
  if (!Number.isSafeInteger(productId) || productId < 1
      || !Number.isSafeInteger(quantity) || quantity < 1
      || typeof candidate?.idempotency_key !== 'string'
      || !/^[A-Za-z0-9_-]{20,80}$/.test(candidate.idempotency_key)) return null
  return { product_id: productId, quantity, idempotency_key: candidate.idempotency_key }
}

function Checkout() {
  const navigate = useNavigate()
  const location = useLocation()
  const [cart, setCart] = useState({ items: [], total_amount: 0 })
  const [buyNowProduct, setBuyNowProduct] = useState(null)
  const [savedAddresses, setSavedAddresses] = useState([])
  const [selectedAddressId, setSelectedAddressId] = useState('manual')
  const [addressBookError, setAddressBookError] = useState('')
  const [coordinateStorageReady, setCoordinateStorageReady] = useState(false)
  const [locationPickerOpen, setLocationPickerOpen] = useState(false)
  const [manualAddressFields, setManualAddressFields] = useState(new Set())
  const [formData, setFormData] = useState({
    receiver_name: '',
    receiver_phone: '',
    city: '',
    district: '',
    ward: '',
    address_detail: '',
    latitude: null,
    longitude: null,
    note: '',
    payment_method: 'cod',
  })
  const [isLoading, setIsLoading] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [createdOrder, setCreatedOrder] = useState(null)
  const [voucherCode, setVoucherCode] = useState('')
  const [appliedVoucher, setAppliedVoucher] = useState(null)
  const [voucherError, setVoucherError] = useState('')
  const [isCheckingVoucher, setIsCheckingVoucher] = useState(false)
  const [publicVouchers, setPublicVouchers] = useState([])
  const [loyaltyVouchers, setLoyaltyVouchers] = useState([])
  const [isVoucherPickerOpen, setIsVoucherPickerOpen] = useState(false)
  const [isLoadingPublicVouchers, setIsLoadingPublicVouchers] = useState(false)
  const [publicVoucherError, setPublicVoucherError] = useState('')
  const voucherRequestSequence = useRef(0)
  const submission = useRef('idle')
  const buyNowIntent = useMemo(() => readBuyNowIntent(location.state), [location.state])
  const isBuyNowMode = Boolean(buyNowIntent)

  useEffect(() => {
    if (!localStorage.getItem('token')) {
      navigate('/login', buyNowIntent ? { state: { buyNowIntent } } : undefined)
      return
    }

    const loadCheckoutItems = async () => {
      try {
        if (buyNowIntent) {
          const response = await api.get(`/products/${buyNowIntent.product_id}`)
          setBuyNowProduct(response.data.data)
        } else {
          const response = await api.get('/cart')
          setCart(response.data.data)
        }
      } catch (requestError) {
        setError(requestError.response?.data?.message || (buyNowIntent ? 'Không thể tải sản phẩm cần mua.' : 'Không thể tải checkout.'))
      } finally {
        setIsLoading(false)
      }
    }

    loadCheckoutItems()
  }, [buyNowIntent, location.state, navigate])

  useEffect(() => {
    if (!localStorage.getItem('token')) return undefined
    let active = true
    api.get('/addresses').then((response) => {
      if (!active) return
      const addresses = Array.isArray(response.data?.data) ? response.data.data : []
      const coordinatesReady = response.data?.capabilities?.delivery_coordinates === true
      setSavedAddresses(addresses)
      setCoordinateStorageReady(coordinatesReady)
      const preferred = addresses.find((address) => Boolean(Number(address.is_default)))
      if (preferred) {
        setSelectedAddressId(String(preferred.id))
        const preferredForm = addressToCheckoutForm(preferred, coordinatesReady)
        setManualAddressFields(new Set(['address_detail', 'ward', 'city'].filter((field) => Boolean(preferredForm[field]))))
        setFormData((current) => ({ ...current, ...preferredForm }))
      }
    }).catch((requestError) => {
      if (active) setAddressBookError(requestError.response?.data?.message || 'Không thể tải địa chỉ đã lưu. Bạn vẫn có thể nhập địa chỉ mới.')
    })
    return () => { active = false }
  }, [])

  const selectedCartItemIds = useMemo(() => isBuyNowMode ? [] : readSelectedCartItemIds(location.state), [isBuyNowMode, location.state])

  const buyNowItem = useMemo(() => {
    if (!buyNowIntent || !buyNowProduct) return null
    return {
      cart_item_id: `buy-now-${buyNowProduct.id}`,
      product_id: buyNowProduct.id,
      name: buyNowProduct.name,
      image_url: buyNowProduct.image_url || buyNowProduct.images?.find((image) => image?.is_primary)?.image_url || '',
      price: Number(buyNowProduct.price || 0),
      quantity: buyNowIntent.quantity,
      subtotal: Number(buyNowProduct.price || 0) * buyNowIntent.quantity,
      stock_quantity: Number(buyNowProduct.stock_quantity || 0),
      status: buyNowProduct.status,
    }
  }, [buyNowIntent, buyNowProduct])

  const selectedItems = useMemo(() => {
    if (buyNowItem) return [buyNowItem]
    const selectedSet = new Set(selectedCartItemIds.map(Number))
    return cart.items.filter((item) => selectedSet.has(Number(item.cart_item_id)))
  }, [buyNowItem, cart.items, selectedCartItemIds])

  const selectedSubtotal = selectedItems.reduce(
    (sum, item) => sum + Number(item.subtotal || 0),
    0,
  )
  const totalQuantity = selectedItems.reduce((sum, item) => sum + Number(item.quantity || 0), 0)
  const shippingFee = selectedItems.length > 0 ? SHIPPING_FEE : 0
  const voucherBasis = JSON.stringify([shippingFee, ...selectedItems.map((item) => [item.cart_item_id, item.product_id, item.quantity, item.subtotal])])
  const effectiveVoucher = appliedVoucher?.basis === voucherBasis ? appliedVoucher : null
  const voucherDiscount = Number(effectiveVoucher?.discount_amount || 0)
  const shippingVoucherDiscount = Number(effectiveVoucher?.shipping_discount_amount || 0)
  const total = Math.max(0, selectedSubtotal - voucherDiscount) + Math.max(0, shippingFee - shippingVoucherDiscount)
  const isShippingInfoComplete = [
    formData.receiver_name,
    formData.receiver_phone,
    formData.city,
    formData.ward,
    formData.address_detail,
  ].every((value) => value.trim())
  const checkoutProgressStep = createdOrder ? 3 : 2

  const handleChange = (event) => {
    const { name, value } = event.target
    if (['receiver_name', 'receiver_phone', 'city', 'ward', 'address_detail'].includes(name)) setSelectedAddressId('manual')
    if (['city', 'ward', 'address_detail'].includes(name)) setManualAddressFields((current) => new Set(current).add(name))
    setFormData((current) => {
      const invalidateCoordinates = ['city', 'ward', 'address_detail'].includes(name)
      if (name === 'city') {
        return { ...current, city: value, district: '', ward: '', ...(invalidateCoordinates ? { latitude: null, longitude: null } : {}) }
      }

      return {
        ...current,
        [name]: value,
        ...(['ward', 'address_detail'].includes(name) ? { district: '' } : {}),
        ...(invalidateCoordinates ? { latitude: null, longitude: null } : {}),
      }
    })
  }

  const getShippingAddress = () => (
    formatCheckoutShippingAddress(formData)
  )

  const handleVoucherCodeChange = (event) => {
    voucherRequestSequence.current += 1
    setIsCheckingVoucher(false)
    setVoucherCode(event.target.value)
    setAppliedVoucher(null)
    setVoucherError('')
  }

  const applyVoucherCode = async (code) => {
    setVoucherError('')
    setAppliedVoucher(null)
    const normalizedCode = String(code || '').trim()
    if (!normalizedCode) { setVoucherError('Nhập mã giảm giá để kiểm tra.'); return }
    if (selectedItems.length === 0) { setVoucherError('Chưa có sản phẩm để áp dụng mã.'); return }
    const requestVersion = ++voucherRequestSequence.current
    try {
      setIsCheckingVoucher(true)
      const payload = isBuyNowMode
        ? { code: normalizedCode, product_id: buyNowIntent.product_id, quantity: buyNowIntent.quantity }
        : { code: normalizedCode, cart_item_ids: selectedCartItemIds }
      const response = await api.post('/vouchers/validate', payload)
      if (requestVersion === voucherRequestSequence.current) {
        setAppliedVoucher({ ...response.data.data, basis: voucherBasis })
      }
    } catch (requestError) {
      if (requestVersion === voucherRequestSequence.current) setVoucherError(requestError.response?.data?.message || 'Không thể áp dụng mã giảm giá.')
    } finally {
      if (requestVersion === voucherRequestSequence.current) setIsCheckingVoucher(false)
    }
  }

  useEffect(() => {
    if (!appliedVoucher?.code || appliedVoucher.basis === voucherBasis) return
    const code = appliedVoucher.code
    let active = true
    const requestVersion = ++voucherRequestSequence.current
    setIsCheckingVoucher(true)
    const payload = isBuyNowMode
      ? { code, product_id: buyNowIntent.product_id, quantity: buyNowIntent.quantity }
      : { code, cart_item_ids: selectedCartItemIds }
    api.post('/vouchers/validate', payload).then((response) => {
      if (!active || requestVersion !== voucherRequestSequence.current) return
      setAppliedVoucher({ ...response.data.data, basis: voucherBasis })
      setVoucherError('')
    }).catch((requestError) => {
      if (!active || requestVersion !== voucherRequestSequence.current) return
      setAppliedVoucher(null)
      setVoucherError(requestError.response?.data?.message || 'Giỏ hàng đã thay đổi nên mã giảm giá không còn áp dụng được.')
    }).finally(() => {
      if (active && requestVersion === voucherRequestSequence.current) setIsCheckingVoucher(false)
    })
    return () => { active = false }
  }, [voucherBasis, appliedVoucher?.code, appliedVoucher?.basis, isBuyNowMode, buyNowIntent, selectedCartItemIds])

  const handleApplyVoucher = (event) => {
    event.preventDefault()
    applyVoucherCode(voucherCode)
  }

  const handleToggleVoucherPicker = async () => {
    if (isVoucherPickerOpen) {
      setIsVoucherPickerOpen(false)
      return
    }
    setIsVoucherPickerOpen(true)
    setPublicVoucherError('')
    if (selectedItems.length === 0) {
      setPublicVouchers([])
      return
    }
    try {
      setIsLoadingPublicVouchers(true)
      const [publicResponse, loyaltyResponse] = await Promise.all([
        api.get('/vouchers/public', { params: { subtotal: selectedSubtotal, limit: 50 } }),
        api.get('/loyalty'),
      ])
      setPublicVouchers(Array.isArray(publicResponse.data?.data) ? publicResponse.data.data : [])
      setLoyaltyVouchers(Array.isArray(loyaltyResponse.data?.data?.vouchers) ? loyaltyResponse.data.data.vouchers : [])
    } catch (requestError) {
      setPublicVoucherError(requestError.response?.data?.message || 'Chưa thể tải mã ưu đãi. Bạn vẫn có thể nhập mã thủ công.')
    } finally {
      setIsLoadingPublicVouchers(false)
    }
  }

  const handleSelectPublicVoucher = (voucher) => {
    if (!voucher?.eligible || isCheckingVoucher) return
    setVoucherCode(voucher.code)
    setIsVoucherPickerOpen(false)
    applyVoucherCode(voucher.code)
  }

  const handleSavedAddressChange = (event) => {
    const selectedId = event.target.value
    setSelectedAddressId(selectedId)
    if (selectedId === 'manual') {
      setManualAddressFields(new Set())
      setFormData((current) => ({ ...current, receiver_name: '', receiver_phone: '', city: '', district: '', ward: '', address_detail: '', latitude: null, longitude: null }))
      return
    }
    const address = savedAddresses.find((item) => String(item.id) === selectedId)
    if (address) {
      const addressForm = addressToCheckoutForm(address, coordinateStorageReady)
      setManualAddressFields(new Set(['address_detail', 'ward', 'city'].filter((field) => Boolean(addressForm[field]))))
      setFormData((current) => ({ ...current, ...addressForm }))
    }
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (submission.current !== 'idle') return
    setError('')
    if (!['cod', 'bank_transfer'].includes(formData.payment_method)) { setError('Phương thức thanh toán không hợp lệ.'); return }
    if (!isShippingInfoComplete) { setError('Vui lòng nhập đủ thông tin nhận hàng.'); return }

    if (selectedItems.length === 0 || (!isBuyNowMode && selectedCartItemIds.length === 0)) {
      setError('Vui lòng quay lại giỏ hàng và chọn sản phẩm cần thanh toán.')
      return
    }

    const shippingAddress = getShippingAddress()

    if (!shippingAddress) {
      setError('Vui lòng nhập địa chỉ nhận hàng.')
      return
    }

    submission.current = 'submitting'
    try {
      setIsSubmitting(true)
      const orderPayload = {
        receiver_name: formData.receiver_name,
        receiver_phone: formData.receiver_phone,
        shipping_address: shippingAddress,
        latitude: formData.latitude,
        longitude: formData.longitude,
        note: formData.note,
        payment_method: formData.payment_method,
        ...(appliedVoucher ? { voucher_code: appliedVoucher.code } : {}),
      }
      const response = isBuyNowMode
        ? await api.post('/orders/buy-now', {
            ...orderPayload,
            product_id: buyNowIntent.product_id,
            quantity: buyNowIntent.quantity,
            idempotency_key: buyNowIntent.idempotency_key,
          })
        : await api.post('/orders', { ...orderPayload, cart_item_ids: selectedCartItemIds })
      submission.current = 'completed'
      notifyOrderPlaced()
      if (isBuyNowMode) sessionStorage.removeItem('buyNowIntent')
      else {
        sessionStorage.removeItem('checkoutCartItemIds')
        window.dispatchEvent(new Event('cartChanged'))
      }
      setCreatedOrder(response.data.data)
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể tạo đơn hàng.')
    } finally {
      if (submission.current !== 'completed') submission.current = 'idle'
      setIsSubmitting(false)
    }
  }

  return (
    <section className="checkout-redesign-page">
      <div className="container checkout-redesign-container">
        <nav className="checkout-redesign-breadcrumb" aria-label="breadcrumb">
          <Link to="/">Trang chủ</Link>
          <span>/</span>
          <Link to={isBuyNowMode ? `/products/${buyNowIntent.product_id}` : '/cart'}>{isBuyNowMode ? 'Sản phẩm' : 'Giỏ hàng'}</Link>
          <span>/</span>
          <strong>Thanh toán</strong>
        </nav>

        <div className="checkout-redesign-heading">
          <h1>{createdOrder ? 'Đơn hàng của bạn đã được ghi nhận' : 'Hoàn tất đơn hàng của bạn'}</h1>
          <p>{createdOrder ? 'Shop đã nhận đơn và bạn có thể theo dõi trạng thái trong trang chi tiết đơn hàng.' : 'Kiểm tra thông tin nhận hàng và lựa chọn phương thức thanh toán.'}</p>
        </div>

        <ol className="checkout-redesign-progress" aria-label="Tiến trình thanh toán">
          {['Giỏ hàng', 'Thanh toán', 'Hoàn tất'].map((label, index) => {
            const step = index + 1
            const isDone = step < checkoutProgressStep
            const isCurrent = step === checkoutProgressStep
            return <li className={`${isDone ? 'is-done' : ''}${isCurrent ? ' is-current' : ''}`} key={label} aria-current={isCurrent ? 'step' : undefined}>
              <span className="checkout-redesign-progress-mark" aria-hidden="true">{isDone ? '✓' : step}</span>
              <span>{label}</span>
            </li>
          })}
        </ol>

        {isLoading && <div className="alert alert-light">Đang tải checkout...</div>}
        {error && <div className="alert alert-danger">{error}</div>}

        {!isLoading && !isBuyNowMode && selectedCartItemIds.length === 0 && (
          <div className="cart-empty checkout-empty-state">
            <h2>Bạn chưa chọn sản phẩm để thanh toán</h2>
            <p>Hãy quay lại giỏ hàng và tích chọn sản phẩm muốn đặt.</p>
            <Link className="btn btn-primary-custom" to="/cart">
              Quay lại giỏ hàng
            </Link>
          </div>
        )}

        {!isLoading && isBuyNowMode && selectedItems.length === 0 && (
          <div className="cart-empty checkout-empty-state">
            <h2>Không thể tải sản phẩm cần mua</h2>
            <p>Vui lòng quay lại trang sản phẩm để kiểm tra lại số lượng và tồn kho.</p>
            <Link className="btn btn-primary-custom" to={`/products/${buyNowIntent.product_id}`}>Quay lại sản phẩm</Link>
          </div>
        )}

        {!isLoading && selectedCartItemIds.length > 0 && selectedItems.length === 0 && (
          <div className="cart-empty checkout-empty-state">
            <h2>Sản phẩm đã chọn không còn trong giỏ hàng</h2>
            <p>Có thể sản phẩm đã được xóa hoặc không thuộc giỏ hàng hiện tại.</p>
            <Link className="btn btn-primary-custom" to="/cart">
              Quay lại giỏ hàng
            </Link>
          </div>
        )}

        {!isLoading && createdOrder && (
          <div className="checkout-complete-card">
            <div className="checkout-complete-hero">
              <div className="checkout-complete-mark">✓</div>
              <span className="section-eyebrow">Hoàn tất đơn hàng</span>
              <h2>Đặt hàng thành công</h2>
              <p>Shop đã nhận đơn của bạn. Thông tin đơn hàng, thanh toán và trạng thái xử lý đã được lưu để bạn theo dõi lại bất cứ lúc nào.</p>
            </div>

            <div className="checkout-complete-ticket">
              <div>
                <span>Mã đơn hàng</span>
                <strong>{createdOrder.order_code || `DH${String(createdOrder.id).padStart(6, '0')}`}</strong>
              </div>
              <div>
                <span>Trạng thái</span>
                <strong>Chờ shop xác nhận</strong>
              </div>
            </div>

            <p className="alert alert-info" role="status">{createdOrder.payment_method === 'cod' ? 'Đã nhận đơn COD, chưa thu tiền. Bạn thanh toán khi nhận hàng.' : createdOrder.bank_transfer_config?.mode === 'live' ? 'Đơn chuyển khoản đang chờ thanh toán. Mở Chi tiết đơn hàng để quét VietQR; chỉ admin xác nhận sau khi thực nhận tiền.' : 'QR chuyển khoản thật đang tắt ở chế độ DEMO. Xem Chi tiết đơn hàng; không chuyển tiền thật.'}</p>

            <div className="checkout-complete-grid">
              <div>
                <span>Phương thức</span>
                <strong>{PAYMENT_METHOD_LABELS[createdOrder.payment_method]}</strong>
              </div>
              {Number(createdOrder.discount_amount || 0) > 0 && <div>
                <span>Mã giảm giá · {createdOrder.voucher_code}</span>
                <strong>−{formatCurrency(createdOrder.discount_amount)}</strong>
              </div>}
              {Number(createdOrder.shipping_discount_amount || 0) > 0 && <div>
                <span>Giảm phí vận chuyển</span>
                <strong>−{formatCurrency(createdOrder.shipping_discount_amount)}</strong>
              </div>}
              <div>
                <span>Tổng thanh toán</span>
                <strong>{formatCurrency(createdOrder.total_amount)}</strong>
              </div>
            </div>

            <div className="checkout-complete-next">
              <strong>Bước tiếp theo</strong>
              <div className="checkout-complete-next-list">
                <span>Shop kiểm tra đơn</span>
                <span>{createdOrder.payment_method === 'cod' ? 'Thanh toán COD khi nhận hàng' : 'Admin xác nhận sau khi thực nhận tiền'}</span>
                <span>Chuẩn bị sản phẩm</span>
                <span>Giao hàng</span>
              </div>
            </div>

            <div className="checkout-complete-actions">
              <Link to={`/orders/${createdOrder.id}`}>Xem chi tiết đơn</Link>
              <Link to="/products">Tiếp tục mua sắm</Link>
            </div>
          </div>
        )}

        {!isLoading && !createdOrder && selectedItems.length > 0 && (
          <div className="checkout-redesign-layout">
            <form className="checkout-redesign-form" onSubmit={handleSubmit}>
              <section className="checkout-redesign-section">
                <div className="checkout-redesign-section-title">
                  <span>01</span>
                  <h2>Thông tin nhận hàng</h2>
                </div>

                <div className="checkout-form-grid">
                  {savedAddresses.length > 0 && <div className="checkout-field full checkout-saved-address-field">
                    <label htmlFor="saved_address_id">Địa chỉ đã lưu</label>
                    <select id="saved_address_id" value={selectedAddressId} onChange={handleSavedAddressChange}>
                      <option value="manual">Nhập địa chỉ mới</option>
                      {savedAddresses.map((address) => <option value={String(address.id)} key={address.id}>{address.receiver_name} · {address.receiver_phone}{Number(address.is_default) === 1 ? ' · Mặc định' : ''}</option>)}
                    </select>
                  </div>}
                  {addressBookError && <p className="checkout-address-book-note" role="status">{addressBookError}</p>}
                  <div className="checkout-field">
                    <label htmlFor="receiver_name">Họ và tên</label>
                    <input id="receiver_name" name="receiver_name" value={formData.receiver_name} onChange={handleChange} placeholder="Nguyễn Văn A" required />
                  </div>
                  <div className="checkout-field">
                    <label htmlFor="receiver_phone">Số điện thoại</label>
                    <input id="receiver_phone" name="receiver_phone" value={formData.receiver_phone} onChange={handleChange} placeholder="09xxxxxxxx" required />
                  </div>
                  <div className="checkout-field full">
                    <label htmlFor="city">Tỉnh / Thành phố</label>
                    <input id="city" name="city" value={formData.city} onChange={handleChange} placeholder="Nhập tỉnh / thành phố" required />
                  </div>
                  <div className="checkout-field">
                    <label htmlFor="ward">Phường / Xã</label>
                    <input id="ward" name="ward" value={formData.ward} onChange={handleChange} placeholder="Nhập phường / xã" required />
                  </div>
                  <div className="checkout-field full">
                    <label htmlFor="address_detail">Địa chỉ cụ thể</label>
                    <input id="address_detail" name="address_detail" value={formData.address_detail} onChange={handleChange} placeholder="Số nhà, hẻm/ngõ, tên đường..." required />
                    <div className="checkout-map-picker-control">
                      <button type="button" className="checkout-map-picker-button" onClick={() => setLocationPickerOpen(true)} disabled={!coordinateStorageReady}>Chọn trên bản đồ</button>
                      <span className="checkout-map-picker-note">Địa chỉ gợi ý sẽ điền vào biểu mẫu; bạn có thể chỉnh sửa trước khi đặt hàng.</span>
                    </div>
                  </div>
                  <div className="checkout-field full">
                    <label htmlFor="note">Ghi chú cho shop</label>
                    <textarea id="note" name="note" rows="2" value={formData.note} onChange={handleChange} placeholder="Không bắt buộc; có thể ghi chỉ dẫn giao hàng"></textarea>
                  </div>
                </div>
              </section>

              <section className="checkout-redesign-section">
                <div className="checkout-redesign-section-title">
                  <span>02</span>
                  <h2>Phương thức thanh toán</h2>
                </div>

                <div className="checkout-payment-list">
                  <label className={`checkout-payment-option ${formData.payment_method === 'cod' ? 'is-selected' : ''}`}>
                    <input type="radio" name="payment_method" value="cod" checked={formData.payment_method === 'cod'} onChange={handleChange} />
                    <span className="checkout-redesign-payment-icon" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="M3 10.5 12 4l9 6.5v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/><path d="M8 10h.01M16 10h.01"/></svg></span>
                    <div>
                      <strong>{PAYMENT_METHOD_LABELS.cod}</strong>
                      <small>Thanh toán trực tiếp khi nhận sản phẩm.</small>
                    </div>
                  </label>
                  <label className={`checkout-payment-option ${formData.payment_method === 'bank_transfer' ? 'is-selected' : ''}`}>
                    <input type="radio" name="payment_method" value="bank_transfer" checked={formData.payment_method === 'bank_transfer'} onChange={handleChange} />
                    <span className="checkout-redesign-payment-icon" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="M3 9 12 4l9 5H3Z"/><path d="M5 10v8m4-8v8m6-8v8m4-8v8M3 20h18"/></svg></span>
                    <div>
                      <strong>{PAYMENT_METHOD_LABELS.bank_transfer}</strong>
                    <small>Thông tin thanh toán hiển thị sau khi đặt hàng.</small>
                    </div>
                  </label>
                </div>

              </section>

              <Link className="checkout-back-link" to={isBuyNowMode ? `/products/${buyNowIntent.product_id}` : '/cart'}>{isBuyNowMode ? '← Quay lại sản phẩm' : '← Quay lại giỏ hàng'}</Link>
            </form>

            <aside className="checkout-redesign-summary">
              <div className="checkout-summary-title">
                <div>
                  <h2>Đơn hàng của bạn</h2>
                  <p>{selectedItems.length} mặt hàng · {totalQuantity} sản phẩm</p>
                </div>
              </div>

              <div className="checkout-redesign-items">
                {selectedItems.map((item) => (
                  <div className="checkout-redesign-item" key={item.cart_item_id}>
                    <div className="checkout-redesign-thumb">
                      {item.image_url ? <img src={getImageSrc(item.image_url)} alt={item.name} /> : <span>LH</span>}
                    </div>
                    <div>
                      <strong>{item.name}</strong>
                      <span>Số lượng: {item.quantity}</span>
                    </div>
                    <b>{formatCurrency(item.subtotal)}</b>
                  </div>
                ))}
              </div>

              <form className="checkout-voucher-box" onSubmit={handleApplyVoucher}>
                <div className="checkout-voucher-heading">
                  <label htmlFor="checkout-voucher-code">Mã giảm giá</label>
                  <button className="checkout-voucher-picker-toggle" type="button" onClick={handleToggleVoucherPicker} aria-expanded={isVoucherPickerOpen}>
                    {isVoucherPickerOpen ? 'Ẩn ưu đãi' : 'Chọn mã giảm giá'}
                  </button>
                </div>
                <div className="checkout-voucher-controls">
                  <input id="checkout-voucher-code" value={voucherCode} onChange={handleVoucherCodeChange} placeholder="Nhập mã" autoComplete="off" />
                  <button type="submit" disabled={isCheckingVoucher || !voucherCode.trim()}>{isCheckingVoucher ? 'Đang kiểm tra…' : appliedVoucher ? 'Áp dụng lại' : 'Áp dụng'}</button>
                </div>
                {isVoucherPickerOpen && <div className="checkout-voucher-picker" aria-live="polite">
                  {isLoadingPublicVouchers ? <p className="checkout-voucher-picker-state">Đang tải mã ưu đãi…</p>
                    : publicVoucherError ? <p className="checkout-voucher-picker-state is-error" role="alert">{publicVoucherError}</p>
                      : publicVouchers.length === 0 && loyaltyVouchers.length === 0 ? <p className="checkout-voucher-picker-state">Hiện chưa có mã ưu đãi phù hợp.</p>
                        : <>
                        {loyaltyVouchers.length > 0 && <div className="checkout-loyalty-vouchers"><strong>Voucher của bạn</strong>{loyaltyVouchers.map(voucher => {
                          const inPeriod = voucher.is_active && new Date(voucher.starts_at) <= new Date() && new Date(voucher.expires_at) > new Date()
                          const eligible = inPeriod && selectedSubtotal >= Number(voucher.min_order_amount)
                          const checkoutVoucher = { ...voucher, eligible }
                          return <div className={`checkout-voucher-option ${eligible ? '' : 'is-ineligible'}`} key={`loyalty-${voucher.id}`}>
                            <div className="checkout-voucher-option__details"><strong>{voucher.code}</strong><span>{voucher.discount_type === 'free_shipping' ? `Giảm phí giao hàng${Number(voucher.max_discount_amount) > 0 ? ` · tối đa ${formatCurrency(voucher.max_discount_amount)}` : ''}` : voucher.discount_type === 'percent' ? `Giảm ${Number(voucher.discount_value)}%` : `Giảm ${formatCurrency(voucher.discount_value)}`}</span><small>Đơn tối thiểu {formatCurrency(voucher.min_order_amount)}</small>{!inPeriod && <small className="checkout-voucher-option__reason">Voucher chưa đến hạn hoặc đã hết hạn.</small>}{inPeriod && !eligible && <small className="checkout-voucher-option__reason">Đơn hàng chưa đạt giá trị tối thiểu.</small>}</div>
                            <button type="button" disabled={!eligible || isCheckingVoucher} onClick={() => handleSelectPublicVoucher(checkoutVoucher)}>{eligible ? 'Dùng mã' : 'Chưa đủ điều kiện'}</button>
                          </div>
                        })}</div>}
                        {publicVouchers.length > 0 && <div className="checkout-loyalty-vouchers"><strong>Mã công khai</strong>{publicVouchers.map((voucher) => (
                          <div className={`checkout-voucher-option ${voucher.eligible ? '' : 'is-ineligible'}`} key={voucher.code}>
                            <div className="checkout-voucher-option__details">
                              <strong>{voucher.code}</strong>
                              <span>{voucher.discount_type === 'free_shipping'
                                ? `Miễn phí vận chuyển${Number(voucher.max_discount_amount) > 0 ? ` · tối đa ${formatCurrency(voucher.max_discount_amount)}` : ''}`
                                : voucher.discount_type === 'percent'
                                ? `Giảm ${Number(voucher.discount_value)}%${Number(voucher.max_discount_amount) > 0 ? ` · tối đa ${formatCurrency(voucher.max_discount_amount)}` : ''}`
                                : `Giảm ${formatCurrency(voucher.discount_value)}`}</span>
                              <small>Đơn tối thiểu {formatCurrency(voucher.min_order_amount)}</small>
                              {!voucher.eligible && voucher.reason && <small className="checkout-voucher-option__reason">{voucher.reason}</small>}
                            </div>
                            <button type="button" disabled={!voucher.eligible || isCheckingVoucher} onClick={() => handleSelectPublicVoucher(voucher)}>
                              {voucher.eligible ? 'Dùng mã' : 'Chưa đủ điều kiện'}
                            </button>
                          </div>
                        ))}</div>}
                        </>}
                </div>}
                {voucherError && <p className="checkout-voucher-error" role="alert">{voucherError}</p>}
                {effectiveVoucher && <div className="checkout-voucher-success" role="status"><span>Đã áp dụng <strong>{effectiveVoucher.code}</strong></span><span>Tiết kiệm {formatCurrency(Number(effectiveVoucher.discount_amount || 0) + Number(effectiveVoucher.shipping_discount_amount || 0))}</span><button type="button" onClick={() => { setAppliedVoucher(null); setVoucherCode(''); setVoucherError(''); voucherRequestSequence.current += 1; setIsCheckingVoucher(false) }}>Gỡ mã</button></div>}
              </form>

              <div className="checkout-summary-lines">
                <div>
                  <span>Tạm tính</span>
                  <strong>{formatCurrency(selectedSubtotal)}</strong>
                </div>
                {voucherDiscount > 0 && <div className="checkout-voucher-discount-line">
                  <span>Giảm giá{effectiveVoucher?.code ? ` · ${effectiveVoucher.code}` : ''}</span>
                  <strong>−{formatCurrency(voucherDiscount)}</strong>
                </div>}
                <div>
                  <span>Phí vận chuyển</span>
                  <strong>{formatCurrency(shippingFee)}</strong>
                </div>
                {shippingVoucherDiscount > 0 && <div className="checkout-voucher-discount-line">
                  <span>Giảm phí vận chuyển</span>
                  <strong>−{formatCurrency(shippingVoucherDiscount)}</strong>
                </div>}
                <div className="total">
                  <span>Tổng thanh toán</span>
                  <strong>{formatCurrency(total)}</strong>
                </div>
              </div>

              <button className="checkout-redesign-submit" type="button" onClick={handleSubmit} disabled={isSubmitting}>
                {isSubmitting ? 'Đang đặt hàng...' : 'Đặt hàng →'}
              </button>

            </aside>
          </div>
        )}
      </div>
      {locationPickerOpen && <Suspense fallback={<div className="checkout-address-map-loading" role="status">Đang mở bản đồ…</div>}>
        <DeliveryLocationPicker
          initialPosition={formData.latitude != null && formData.longitude != null ? [Number(formData.latitude), Number(formData.longitude)] : null}
          onCancel={() => setLocationPickerOpen(false)}
          onConfirm={({ address, coordinates }) => {
            setSelectedAddressId('manual')
            setFormData((current) => applyMapAddressToCheckoutForm(current, address, coordinates, manualAddressFields))
            if (address?.replace_mapped_fields) setManualAddressFields(new Set())
            setLocationPickerOpen(false)
          }}
        />
      </Suspense>}
    </section>
  )
}

export default Checkout
