import { useEffect, useMemo, useState } from 'react'
import ConfirmDialog from '../components/ConfirmDialog'
import api from '../services/api'
import { getImageSrc } from '../utils/imageUrl'

const initialForm = {
  id: null,
  category_id: '',
  name: '',
  description: '',
  price: '',
  stock_quantity: '',
  status: 'active',
  image_url: '',
}

const formatCurrency = (value) => {
  return Number(value || 0).toLocaleString('vi-VN') + 'đ'
}

const PRODUCTS_PER_PAGE = 6

function AdminProducts() {
  const [categories, setCategories] = useState([])
  const [products, setProducts] = useState([])
  const [formData, setFormData] = useState(initialForm)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [keyword, setKeyword] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [currentPage, setCurrentPage] = useState(1)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isUploadingImage, setIsUploadingImage] = useState(false)
  const [confirmAction, setConfirmAction] = useState(null)

  const fetchData = async () => {
    const [categoryResponse, productResponse] = await Promise.all([
      api.get('/categories'),
      api.get('/products/admin-list'),
    ])

    setCategories(categoryResponse.data.data || [])
    setProducts(productResponse.data.data || [])
  }

  useEffect(() => {
    const loadInitialData = async () => {
      try {
        const [categoryResponse, productResponse] = await Promise.all([
          api.get('/categories'),
          api.get('/products/admin-list'),
        ])

        setCategories(categoryResponse.data.data || [])
        setProducts(productResponse.data.data || [])
      } catch (requestError) {
        setError(
          requestError.response?.data?.message ||
            'Không thể tải dữ liệu quản lý sản phẩm.',
        )
      }
    }

    loadInitialData()
  }, [])

  const handleChange = (event) => {
    const { name, value } = event.target
    setFormData((current) => ({
      ...current,
      [name]: value,
    }))
  }

  const handleKeywordChange = (event) => {
    setKeyword(event.target.value)
    setCurrentPage(1)
  }

  const handleStatusFilterChange = (event) => {
    setStatusFilter(event.target.value)
    setCurrentPage(1)
  }

  const handleImageUpload = async (event) => {
    const file = event.target.files?.[0]
    if (!file) return

    const uploadData = new FormData()
    uploadData.append('image', file)

    try {
      setMessage('')
      setError('')
      setIsUploadingImage(true)

      const response = await api.post('/products/upload-image', uploadData)


      setFormData((current) => ({
        ...current,
        image_url: response.data.data?.image_url || '',
      }))
      setMessage('Upload ảnh sản phẩm thành công.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể upload ảnh sản phẩm.')
    } finally {
      setIsUploadingImage(false)
      event.target.value = ''
    }
  }

  const resetForm = () => {
    setFormData(initialForm)
  }

  const handleEdit = (product) => {
    setFormData({
      id: product.id,
      category_id: product.category_id,
      name: product.name,
      description: product.description || '',
      price: product.price,
      stock_quantity: product.stock_quantity,
      status: product.status,
      image_url: product.image_url || '',
    })
    setMessage('')
    setError('')
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    setMessage('')
    setError('')

    if (!formData.category_id || !formData.name.trim()) {
      setError('Vui lòng chọn danh mục và nhập tên sản phẩm.')
      return
    }

    try {
      setIsSubmitting(true)

      const payload = {
        category_id: formData.category_id,
        name: formData.name.trim(),
        description: formData.description.trim(),
        price: formData.price,
        stock_quantity: formData.stock_quantity,
        status: formData.status,
        image_url: formData.image_url.trim(),
      }

      if (formData.id) {
        await api.put(`/products/${formData.id}`, payload)
        setMessage('Cập nhật sản phẩm thành công.')
      } else {
        await api.post('/products', payload)
        setMessage('Thêm sản phẩm thành công.')
      }

      resetForm()
      await fetchData()
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          'Không thể lưu sản phẩm. Vui lòng thử lại.',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleHide = async (productId) => {
    try {
      setMessage('')
      setError('')
      await api.delete(`/products/${productId}`)
      setMessage('Ẩn sản phẩm thành công.')
      setConfirmAction(null)
      await fetchData()
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          'Không thể ẩn sản phẩm. Vui lòng thử lại.',
      )
    }
  }

  const handlePermanentDelete = async (productId) => {
    try {
      setMessage('')
      setError('')
      await api.delete(`/products/${productId}/permanent`)
      setMessage('Xóa sản phẩm thành công.')
      setConfirmAction(null)
      await fetchData()
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          'Không thể xóa sản phẩm. Vui lòng thử lại.',
      )
    }
  }

  const productStats = useMemo(() => {
    return products.reduce(
      (stats, product) => {
        stats.total += 1
        stats.sold += Number(product.total_sold || 0)
        stats.favorites += Number(product.favorite_count || 0)
        if (product.status === 'active') stats.active += 1
        if (product.status === 'out_of_stock' || Number(product.stock_quantity || 0) < 1) stats.outOfStock += 1
        return stats
      },
      { total: 0, active: 0, outOfStock: 0, sold: 0, favorites: 0 },
    )
  }, [products])

  const filteredProducts = useMemo(() => {
    const searchText = keyword.trim().toLowerCase()

    return products.filter((product) => {
      const matchesStatus = statusFilter === 'all' || product.status === statusFilter
      const searchableText = (String(product.name || '') + ' ' + String(product.category_name || '')).toLowerCase()
      const matchesKeyword = !searchText || searchableText.includes(searchText)
      return matchesStatus && matchesKeyword
    })
  }, [keyword, products, statusFilter])

  const pageCount = Math.max(1, Math.ceil(filteredProducts.length / PRODUCTS_PER_PAGE))
  const activePage = Math.min(currentPage, pageCount)

  const paginatedProducts = useMemo(() => {
    const startIndex = (activePage - 1) * PRODUCTS_PER_PAGE
    return filteredProducts.slice(startIndex, startIndex + PRODUCTS_PER_PAGE)
  }, [activePage, filteredProducts])

  const getStatusLabel = (status) => {
    if (status === 'active') return 'Hiển thị'
    if (status === 'out_of_stock') return 'Hết hàng'
    if (status === 'inactive') return 'Đang ẩn'
    return status || 'Không rõ'
  }


  return (
    <section className="admin-page admin-products-redesign">
        <div className="admin-heading admin-products-hero">
          <div>
            <span className="section-eyebrow">Admin</span>
            <h1>Quản lý sản phẩm</h1>
            <p>Theo dõi tồn kho, số lượng đã bán và cập nhật sản phẩm handmade.</p>
          </div>
          <div className="admin-products-hero-actions">
            <button type="button" onClick={resetForm}>Thêm sản phẩm mới</button>
          </div>
        </div>

        <div className="admin-product-stats">
          <article>
            <span>Tổng sản phẩm</span>
            <strong>{productStats.total}</strong>
          </article>
          <article>
            <span>Đang hiển thị</span>
            <strong>{productStats.active}</strong>
          </article>
          <article>
            <span>Hết hàng</span>
            <strong>{productStats.outOfStock}</strong>
          </article>
          <article>
            <span>Đã bán</span>
            <strong>{productStats.sold}</strong>
          </article>
          <article>
            <span>Yêu thích</span>
            <strong>{productStats.favorites}</strong>
          </article>
        </div>

        {message && <div className="alert alert-success">{message}</div>}
        {error && <div className="alert alert-danger">{error}</div>}

        <div className="admin-products-layout">
          <div className="admin-product-form-panel">
            <form className="admin-form-card admin-product-form-card" onSubmit={handleSubmit}>
              <div className="admin-card-title-row">
                <div>
                  <span>{formData.id ? 'Đang chỉnh sửa' : 'Sản phẩm mới'}</span>
                  <h2>{formData.id ? 'Sửa sản phẩm' : 'Thêm sản phẩm'}</h2>
                </div>
                {formData.id && <button type="button" onClick={resetForm}>Hủy sửa</button>}
              </div>

              <div className="mb-3">
                <label className="form-label" htmlFor="category_id">
                  Danh mục
                </label>
                <select
                  className="form-select"
                  id="category_id"
                  name="category_id"
                  value={formData.category_id}
                  onChange={handleChange}
                >
                  <option value="">Chọn danh mục</option>
                  {categories.map((category) => (
                    <option value={category.id} key={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="mb-3">
                <label className="form-label" htmlFor="name">
                  Tên sản phẩm
                </label>
                <input
                  className="form-control"
                  id="name"
                  name="name"
                  value={formData.name}
                  onChange={handleChange}
                />
              </div>

              <div className="mb-3">
                <label className="form-label" htmlFor="description">
                  Mô tả
                </label>
                <textarea
                  className="form-control"
                  id="description"
                  name="description"
                  rows="3"
                  value={formData.description}
                  onChange={handleChange}
                ></textarea>
              </div>

              <div className="row">
                <div className="col-md-6 mb-3">
                  <label className="form-label" htmlFor="price">
                    Giá
                  </label>
                  <input
                    className="form-control"
                    id="price"
                    name="price"
                    type="number"
                    min="0"
                    value={formData.price}
                    onChange={handleChange}
                  />
                </div>
                <div className="col-md-6 mb-3">
                  <label className="form-label" htmlFor="stock_quantity">
                    Tồn kho
                  </label>
                  <input
                    className="form-control"
                    id="stock_quantity"
                    name="stock_quantity"
                    type="number"
                    min="0"
                    value={formData.stock_quantity}
                    onChange={handleChange}
                  />
                </div>
              </div>


              <div className="mb-3">
                <label className="form-label" htmlFor="product_image_file">
                  Tải ảnh từ máy
                </label>
                <input
                  accept="image/jpeg,image/png,image/webp"
                  className="form-control"
                  disabled={isUploadingImage}
                  id="product_image_file"
                  type="file"
                  onChange={handleImageUpload}
                />

                {formData.image_url && (
                  <div className="admin-upload-preview">
                    <img src={getImageSrc(formData.image_url)} alt="Ảnh sản phẩm đã chọn" />
                    <span>{isUploadingImage ? 'Đang upload...' : formData.image_url}</span>
                  </div>
                )}
              </div>

              <div className="mb-4">
                <label className="form-label" htmlFor="status">
                  Trạng thái
                </label>
                <select
                  className="form-select"
                  id="status"
                  name="status"
                  value={formData.status}
                  onChange={handleChange}
                >
                  <option value="active">Hiển thị</option>
                  <option value="inactive">Ẩn</option>
                  <option value="out_of_stock">Hết hàng</option>
                </select>
              </div>

              <div className="admin-form-actions">
                <button className="btn btn-primary-custom" type="submit" disabled={isSubmitting}>
                  {isSubmitting ? 'Đang lưu...' : 'Lưu sản phẩm'}
                </button>
                <button className="btn btn-outline-custom" type="button" onClick={resetForm}>
                  Làm mới
                </button>
              </div>
            </form>
          </div>

          <div className="admin-product-list-panel">
            <div className="admin-table-card admin-product-table-card">
              <div className="admin-product-table-head">
                <div>
                  <span>Kho sản phẩm</span>
                  <h2>Danh sách sản phẩm</h2>
                </div>
                <div className="admin-product-tools">
                  <input
                    type="search"
                    placeholder="Tìm sản phẩm..."
                    value={keyword}
                    onChange={handleKeywordChange}
                  />
                  <select value={statusFilter} onChange={handleStatusFilterChange}>
                    <option value="all">Tất cả trạng thái</option>
                    <option value="active">Hiển thị</option>
                    <option value="out_of_stock">Hết hàng</option>
                    <option value="inactive">Đang ẩn</option>
                  </select>
                </div>
              </div>
              <div className="table-responsive">
                <table className="table align-middle">
                  <thead>
                    <tr>
                      <th>Sản phẩm</th>
                      <th>Giá</th>
                      <th>Tồn</th>
                      <th>Đã bán</th>
                      <th>Yêu thích</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedProducts.map((product) => (
                      <tr key={product.id}>
                        <td>
                          <div className="admin-product-info-cell">
                            <div className="admin-thumb">
                              {product.image_url ? (
                                <img src={getImageSrc(product.image_url)} alt={product.name} />
                              ) : (
                                <span>LH</span>
                              )}
                            </div>
                            <div>
                              <strong>{product.name}</strong>
                              <small>{product.category_name}</small>
                              <em className={`admin-product-status ${product.status}`}>{getStatusLabel(product.status)}</em>
                            </div>
                          </div>
                        </td>
                        <td>{formatCurrency(product.price)}</td>
                        <td><strong className={Number(product.stock_quantity || 0) < 1 ? 'admin-stock-empty' : ''}>{product.stock_quantity}</strong></td>
                        <td>
                          <strong>{Number(product.total_sold || 0)}</strong>
                          {product.is_best_seller && <small className="admin-best-seller-note">Bán chạy</small>}
                        </td>
                        <td><strong>{Number(product.favorite_count || 0)}</strong></td>
                        <td>
                          <div className="admin-row-actions">
                            <button type="button" onClick={() => handleEdit(product)}>
                              Sửa
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmAction({
                                type: 'hide',
                                id: product.id,
                                title: 'Ẩn sản phẩm này?',
                                message: `Sản phẩm "${product.name}" sẽ không còn hiển thị ở trang bán hàng.`,
                                confirmLabel: 'Ẩn sản phẩm',
                              })}
                            >
                              Ẩn
                            </button>
                            <button
                              className="admin-danger-action"
                              type="button"
                              onClick={() => setConfirmAction({
                                type: 'delete',
                                id: product.id,
                                title: 'Xóa vĩnh viễn sản phẩm?',
                                message: `Chỉ xóa được "${product.name}" khi sản phẩm chưa phát sinh giỏ hàng hoặc đơn hàng.`,
                                confirmLabel: 'Xóa vĩnh viễn',
                                tone: 'danger',
                              })}
                            >
                              Xóa
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {filteredProducts.length === 0 && <p>Không có sản phẩm phù hợp.</p>}
              {filteredProducts.length > 0 && (
                <div className="admin-products-pagination">
                  <span>
                    Hiển thị {(activePage - 1) * PRODUCTS_PER_PAGE + 1}-
                    {Math.min(activePage * PRODUCTS_PER_PAGE, filteredProducts.length)} / {filteredProducts.length}
                  </span>
                  <div>
                    <button
                      type="button"
                      disabled={activePage === 1}
                      onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                    >
                      Trước
                    </button>
                    {Array.from({ length: pageCount }, (_, index) => index + 1).map((page) => (
                      <button
                        className={page === activePage ? 'active' : ''}
                        type="button"
                        key={page}
                        onClick={() => setCurrentPage(page)}
                      >
                        {page}
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={activePage === pageCount}
                      onClick={() => setCurrentPage((page) => Math.min(pageCount, page + 1))}
                    >
                      Sau
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
        <ConfirmDialog
          open={Boolean(confirmAction)}
          title={confirmAction?.title}
          message={confirmAction?.message}
          confirmLabel={confirmAction?.confirmLabel}
          tone={confirmAction?.tone || 'primary'}
          onCancel={() => setConfirmAction(null)}
          onConfirm={() => {
            if (confirmAction?.type === 'delete') {
              handlePermanentDelete(confirmAction.id)
              return
            }
            handleHide(confirmAction.id)
          }}
        />
    </section>
  )
}

export default AdminProducts
