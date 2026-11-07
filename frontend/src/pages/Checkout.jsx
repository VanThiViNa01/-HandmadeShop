import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import api from '../services/api'
import CheckoutProgress from '../components/CheckoutProgress'
import { PAYMENT_METHOD_LABELS } from '../constants/payment'
import { getImageSrc } from '../utils/imageUrl'
import { addressToCheckoutForm, formatCheckoutShippingAddress } from '../utils/addressBook'
import './CheckoutAddress.css'

const formatCurrency = (value) => Number(value || 0).toLocaleString('vi-VN') + 'đ'
const SHIPPING_FEE = 30000

const cityOptions = ['TP. Hồ Chí Minh', 'Hà Nội', 'Đà Nẵng', 'Cần Thơ', 'Bình Dương', 'Đồng Nai', 'Khác']

const districtOptionsByCity = {
  'TP. Hồ Chí Minh': ['Quận 1', 'Quận 3', 'Quận 5', 'Quận 7', 'Quận 10', 'Quận Bình Thạnh', 'Quận Gò Vấp', 'Quận Phú Nhuận', 'Thành phố Thủ Đức', 'Huyện Bình Chánh'],
  'Hà Nội': ['Quận Ba Đình', 'Quận Hoàn Kiếm', 'Quận Đống Đa', 'Quận Hai Bà Trưng', 'Quận Cầu Giấy', 'Quận Thanh Xuân', 'Quận Hà Đông', 'Quận Tây Hồ', 'Huyện Đông Anh', 'Huyện Gia Lâm'],
  'Đà Nẵng': ['Quận Hải Châu', 'Quận Thanh Khê', 'Quận Sơn Trà', 'Quận Ngũ Hành Sơn', 'Quận Liên Chiểu', 'Quận Cẩm Lệ', 'Huyện Hòa Vang'],
  'Cần Thơ': ['Quận Ninh Kiều', 'Quận Bình Thủy', 'Quận Cái Răng', 'Quận Ô Môn', 'Quận Thốt Nốt', 'Huyện Phong Điền', 'Huyện Cờ Đỏ'],
  'Bình Dương': ['Thành phố Thủ Dầu Một', 'Thành phố Dĩ An', 'Thành phố Thuận An', 'Thành phố Tân Uyên', 'Thị xã Bến Cát', 'Huyện Bắc Tân Uyên', 'Huyện Dầu Tiếng'],
  'Đồng Nai': ['Thành phố Biên Hòa', 'Thành phố Long Khánh', 'Huyện Nhơn Trạch', 'Huyện Long Thành', 'Huyện Trảng Bom', 'Huyện Vĩnh Cửu', 'Huyện Thống Nhất'],
}

const wardOptionsByDistrict = {
  'Quận Hải Châu': ['Phường Hải Châu I', 'Phường Hải Châu II', 'Phường Thạch Thang', 'Phường Thanh Bình', 'Phường Thuận Phước', 'Phường Nam Dương', 'Phường Bình Hiên'],
  'Quận Thanh Khê': ['Phường Thanh Khê Đông', 'Phường Thanh Khê Tây', 'Phường Xuân Hà', 'Phường Tam Thuận', 'Phường Chính Gián', 'Phường Tân Chính'],
  'Quận Sơn Trà': ['Phường An Hải Bắc', 'Phường An Hải Đông', 'Phường An Hải Tây', 'Phường Mân Thái', 'Phường Nại Hiên Đông', 'Phường Phước Mỹ'],
  'Quận Ngũ Hành Sơn': ['Phường Mỹ An', 'Phường Khuê Mỹ', 'Phường Hòa Hải', 'Phường Hòa Quý'],
  'Quận Liên Chiểu': ['Phường Hòa Khánh Bắc', 'Phường Hòa Khánh Nam', 'Phường Hòa Minh', 'Phường Hòa Hiệp Bắc', 'Phường Hòa Hiệp Nam'],
  'Quận Cẩm Lệ': ['Phường Khuê Trung', 'Phường Hòa Thọ Đông', 'Phường Hòa Thọ Tây', 'Phường Hòa An', 'Phường Hòa Phát', 'Phường Hòa Xuân'],
  'Huyện Hòa Vang': ['Xã Hòa Châu', 'Xã Hòa Phước', 'Xã Hòa Tiến', 'Xã Hòa Phong', 'Xã Hòa Khương', 'Xã Hòa Sơn'],
  'Quận 1': ['Phường Bến Nghé', 'Phường Bến Thành', 'Phường Cầu Kho', 'Phường Cầu Ông Lãnh', 'Phường Đa Kao', 'Phường Nguyễn Thái Bình'],
  'Quận 3': ['Phường Võ Thị Sáu', 'Phường 1', 'Phường 2', 'Phường 3', 'Phường 4', 'Phường 5'],
  'Quận Bình Thạnh': ['Phường 1', 'Phường 2', 'Phường 3', 'Phường 5', 'Phường 7', 'Phường 11', 'Phường 14', 'Phường 25'],
  'Thành phố Thủ Đức': ['Phường Linh Trung', 'Phường Linh Xuân', 'Phường Hiệp Bình Chánh', 'Phường Thảo Điền', 'Phường An Phú', 'Phường Bình Thọ'],
  'Quận Ba Đình': ['Phường Phúc Xá', 'Phường Trúc Bạch', 'Phường Vĩnh Phúc', 'Phường Cống Vị', 'Phường Liễu Giai', 'Phường Kim Mã'],
  'Quận Hoàn Kiếm': ['Phường Chương Dương', 'Phường Cửa Đông', 'Phường Cửa Nam', 'Phường Hàng Bạc', 'Phường Hàng Bài', 'Phường Tràng Tiền'],
  'Quận Cầu Giấy': ['Phường Dịch Vọng', 'Phường Dịch Vọng Hậu', 'Phường Mai Dịch', 'Phường Nghĩa Đô', 'Phường Nghĩa Tân', 'Phường Yên Hòa'],
  'Quận Ninh Kiều': ['Phường Cái Khế', 'Phường An Hòa', 'Phường Thới Bình', 'Phường An Nghiệp', 'Phường Tân An', 'Phường Xuân Khánh'],
  'Thành phố Thủ Dầu Một': ['Phường Phú Cường', 'Phường Phú Hòa', 'Phường Hiệp Thành', 'Phường Chánh Nghĩa', 'Phường Phú Lợi'],
  'Thành phố Biên Hòa': ['Phường Tân Phong', 'Phường Trảng Dài', 'Phường Long Bình', 'Phường Bửu Long', 'Phường Hố Nai', 'Phường Tam Hiệp'],
}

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
  const [formData, setFormData] = useState({
    receiver_name: '',
    receiver_phone: '',
    city: '',
    district: '',
    ward: '',
    address_detail: '',
    note: '',
    payment_method: 'cod',
  })
  const [isLoading, setIsLoading] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [createdOrder, setCreatedOrder] = useState(null)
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
      setSavedAddresses(addresses)
      const preferred = addresses.find((address) => Boolean(Number(address.is_default)))
      if (preferred) {
        setSelectedAddressId(String(preferred.id))
        setFormData((current) => ({ ...current, ...addressToCheckoutForm(preferred) }))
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
  const total = selectedSubtotal + (selectedItems.length > 0 ? SHIPPING_FEE : 0)
  const districtSuggestions = districtOptionsByCity[formData.city] || []
  const wardSuggestions = wardOptionsByDistrict[formData.district] || []
  const isShippingInfoComplete = [
    formData.receiver_name,
    formData.receiver_phone,
    formData.city,
    formData.district,
    formData.ward,
    formData.address_detail,
  ].every((value) => value.trim())
  const checkoutStep = createdOrder ? 4 : isShippingInfoComplete && formData.payment_method ? 3 : 2

  const handleChange = (event) => {
    const { name, value } = event.target
    if (['receiver_name', 'receiver_phone', 'city', 'district', 'ward', 'address_detail'].includes(name)) setSelectedAddressId('manual')
    setFormData((current) => {
      if (name === 'city') {
        return { ...current, city: value, district: '', ward: '' }
      }

      if (name === 'district') {
        return { ...current, district: value, ward: '' }
      }

      return { ...current, [name]: value }
    })
  }

  const getShippingAddress = () => (
    formatCheckoutShippingAddress(formData)
  )

  const handleSavedAddressChange = (event) => {
    const selectedId = event.target.value
    setSelectedAddressId(selectedId)
    if (selectedId === 'manual') {
      setFormData((current) => ({ ...current, receiver_name: '', receiver_phone: '', city: '', district: '', ward: '', address_detail: '' }))
      return
    }
    const address = savedAddresses.find((item) => String(item.id) === selectedId)
    if (address) setFormData((current) => ({ ...current, ...addressToCheckoutForm(address) }))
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
        note: formData.note,
        payment_method: formData.payment_method,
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
    <section className="checkout-page checkout-clean-page">
      <div className="container checkout-clean-container">
        <nav className="checkout-breadcrumb" aria-label="breadcrumb">
          <Link to="/">Trang chủ</Link>
          <span>/</span>
          <Link to={isBuyNowMode ? `/products/${buyNowIntent.product_id}` : '/cart'}>{isBuyNowMode ? 'Sản phẩm' : 'Giỏ hàng'}</Link>
          <span>/</span>
          <strong>Thanh toán</strong>
        </nav>

        <div className="checkout-clean-heading">
          <span className="section-eyebrow">Thanh toán</span>
          <h1>{createdOrder ? 'Đơn hàng của bạn đã được ghi nhận' : 'Hoàn tất đơn hàng của bạn'}</h1>
          <p>{createdOrder ? 'Shop đã nhận đơn và bạn có thể theo dõi trạng thái trong trang chi tiết đơn hàng.' : 'Kiểm tra thông tin nhận hàng và lựa chọn phương thức thanh toán.'}</p>
        </div>

        <CheckoutProgress currentStep={checkoutStep} />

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
          <div className="checkout-clean-layout">
            <form className="checkout-clean-form" onSubmit={handleSubmit}>
              <section className="checkout-clean-card">
                <div className="checkout-card-title">
                  <span>02</span>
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
                    <input id="city" name="city" list="checkout-city-options" value={formData.city} onChange={handleChange} placeholder="Nhập hoặc chọn tỉnh / thành phố" required />
                    <datalist id="checkout-city-options">{cityOptions.map((city) => <option value={city} key={city} />)}</datalist>
                  </div>
                  <div className="checkout-field">
                    <label htmlFor="district">Quận / Huyện</label>
                    <input id="district" name="district" list="checkout-district-options" value={formData.district} onChange={handleChange} placeholder="Nhập hoặc chọn quận / huyện" required />
                    <datalist id="checkout-district-options">
                      {districtSuggestions.map((district) => (
                        <option value={district} key={district} />
                      ))}
                    </datalist>
                  </div>
                  <div className="checkout-field">
                    <label htmlFor="ward">Phường / Xã</label>
                    <input id="ward" name="ward" list="checkout-ward-options" value={formData.ward} onChange={handleChange} placeholder="Nhập hoặc chọn phường / xã" required />
                    <datalist id="checkout-ward-options">
                      {wardSuggestions.map((ward) => (
                        <option value={ward} key={ward} />
                      ))}
                    </datalist>
                  </div>
                  <div className="checkout-field full">
                    <label htmlFor="address_detail">Địa chỉ cụ thể</label>
                    <input id="address_detail" name="address_detail" value={formData.address_detail} onChange={handleChange} placeholder="Số nhà, tên đường..." required />
                  </div>
                  <div className="checkout-field full">
                    <label htmlFor="note">Ghi chú cho shop</label>
                    <textarea id="note" name="note" rows="2" value={formData.note} onChange={handleChange} placeholder="Không bắt buộc"></textarea>
                  </div>
                </div>
              </section>

              <section className="checkout-clean-card">
                <div className="checkout-card-title">
                  <span>03</span>
                  <h2>Phương thức thanh toán</h2>
                </div>

                <div className="checkout-payment-list">
                  <label className={`checkout-payment-option ${formData.payment_method === 'cod' ? 'is-selected' : ''}`}>
                    <input type="radio" name="payment_method" value="cod" checked={formData.payment_method === 'cod'} onChange={handleChange} />
                    <span>COD</span>
                    <div>
                      <strong>{PAYMENT_METHOD_LABELS.cod}</strong>
                      <small>Thanh toán trực tiếp khi nhận sản phẩm.</small>
                    </div>
                  </label>
                  <label className={`checkout-payment-option ${formData.payment_method === 'bank_transfer' ? 'is-selected' : ''}`}>
                    <input type="radio" name="payment_method" value="bank_transfer" checked={formData.payment_method === 'bank_transfer'} onChange={handleChange} />
                    <span>CK</span>
                    <div>
                      <strong>{PAYMENT_METHOD_LABELS.bank_transfer}</strong>
                    <small>Thông tin thanh toán hiển thị sau khi đặt hàng.</small>
                    </div>
                  </label>
                </div>

              </section>

              <Link className="checkout-back-link" to={isBuyNowMode ? `/products/${buyNowIntent.product_id}` : '/cart'}>{isBuyNowMode ? '← Quay lại sản phẩm' : '← Quay lại giỏ hàng'}</Link>
            </form>

            <aside className="checkout-clean-summary">
              <div className="checkout-summary-title">
                <div>
                  <h2>Đơn hàng của bạn</h2>
                  <p>{selectedItems.length} mặt hàng · {totalQuantity} sản phẩm</p>
                </div>
              </div>

              <div className="checkout-clean-items">
                {selectedItems.map((item) => (
                  <div className="checkout-clean-item" key={item.cart_item_id}>
                    <div className="checkout-clean-thumb">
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

              <div className="checkout-summary-lines">
                <div>
                  <span>Tạm tính</span>
                  <strong>{formatCurrency(selectedSubtotal)}</strong>
                </div>
                <div>
                  <span>Phí vận chuyển</span>
                  <strong>{formatCurrency(SHIPPING_FEE)}</strong>
                </div>
                <div className="total">
                  <span>Tổng thanh toán</span>
                  <strong>{formatCurrency(total)}</strong>
                </div>
              </div>

              <button className="checkout-place-order" type="button" onClick={handleSubmit} disabled={isSubmitting}>
                {isSubmitting ? 'Đang đặt hàng...' : 'Đặt hàng →'}
              </button>

            </aside>
          </div>
        )}
      </div>
    </section>
  )
}

export default Checkout
