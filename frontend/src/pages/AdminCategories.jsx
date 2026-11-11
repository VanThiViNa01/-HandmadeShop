/* oxlint-disable react(set-state-in-effect) */
import { useEffect, useState } from 'react'
import ConfirmDialog from '../components/ConfirmDialog'
import api from '../services/api'
import { getImageSrc } from '../utils/imageUrl'

const initialForm = {
  id: null,
  name: '',
  description: '',
  image_url: '',
  status: 'active',
}

function AdminCategories() {
  const [categories, setCategories] = useState([])
  const [formData, setFormData] = useState(initialForm)
  const [searchTerm, setSearchTerm] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [isFormOpen, setIsFormOpen] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isUploadingImage, setIsUploadingImage] = useState(false)
  const [confirmAction, setConfirmAction] = useState(null)

  const loadCategories = async () => {
    const response = await api.get('/categories')
    setCategories(response.data.data || [])
  }

  useEffect(() => {
    // oxlint-disable-next-line react(set-state-in-effect)
    loadCategories()
      .catch((requestError) => {
        setError(requestError.response?.data?.message || 'Không thể tải danh mục.')
      })
      .finally(() => setIsLoading(false))
  }, [])

  const handleChange = (event) => {
    const { name, value } = event.target
    setFormData((current) => ({ ...current, [name]: value }))
  }

  const handleImageUpload = async (event) => {
    const file = event.target.files?.[0]
    if (!file) return

    const uploadData = new FormData()
    uploadData.append('image', file)

    try {
      setError('')
      setMessage('')
      setIsUploadingImage(true)
      const response = await api.post('/categories/upload-image', uploadData)
      const imageUrl = response.data.data?.image_url || ''
      setFormData((current) => ({ ...current, image_url: imageUrl }))
      setMessage('Tải ảnh danh mục thành công.')
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể tải ảnh danh mục.')
    } finally {
      setIsUploadingImage(false)
      event.target.value = ''
    }
  }

  const resetForm = () => {
    setFormData(initialForm)
    setIsFormOpen(false)
  }

  const handleEdit = (category) => {
    setFormData({
      id: category.id,
      name: category.name,
      description: category.description || '',
      image_url: category.image_url || '',
      status: category.status || 'active',
    })
    setMessage('')
    setError('')
    setIsFormOpen(true)
  }

  const handleRetry = async () => {
    setError('')
    setIsLoading(true)
    try {
      await loadCategories()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể tải danh mục.')
    } finally {
      setIsLoading(false)
    }
  }

  const normalizedSearch = searchTerm.trim().toLocaleLowerCase('vi')
  const filteredCategories = categories.filter((category) => {
    const matchesSearch = !normalizedSearch || [category.name, category.slug, category.description]
      .some((value) => String(value || '').toLocaleLowerCase('vi').includes(normalizedSearch))
    const matchesStatus = statusFilter === 'all' || category.status === statusFilter
    return matchesSearch && matchesStatus
  })
  const activeCount = categories.filter((category) => category.status === 'active').length
  const inactiveCount = categories.length - activeCount

  const handleSubmit = async (event) => {
    event.preventDefault()
    setMessage('')
    setError('')

    if (!formData.name.trim()) {
      setError('Vui lòng nhập tên danh mục.')
      return
    }

    try {
      setIsSubmitting(true)
      const payload = {
        name: formData.name.trim(),
        description: formData.description.trim(),
        image_url: formData.image_url,
        status: formData.status,
      }

      if (formData.id) {
        await api.put(`/categories/${formData.id}`, payload)
        setMessage('Cập nhật danh mục thành công.')
      } else {
        await api.post('/categories', payload)
        setMessage('Thêm danh mục thành công.')
      }

      resetForm()
      await loadCategories()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể lưu danh mục.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleHide = async (categoryId) => {
    try {
      setError('')
      setMessage('')
      await api.delete(`/categories/${categoryId}`)
      setMessage('Ẩn danh mục thành công.')
      setConfirmAction(null)
      await loadCategories()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể ẩn danh mục.')
    }
  }

  const handlePermanentDelete = async (categoryId) => {
    try {
      setError('')
      setMessage('')
      await api.delete(`/categories/${categoryId}/permanent`)
      setMessage('Xóa danh mục thành công.')
      setConfirmAction(null)
      await loadCategories()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể xóa danh mục.')
    }
  }

  return (
    <section className="admin-page admin-categories-page">
      <div className="categories-heading">
        <div className="admin-page-heading">
          <span>QUẢN LÝ CỬA HÀNG</span>
          <h1>Danh mục sản phẩm</h1>
          <p>Sắp xếp các nhóm sản phẩm để khách dễ tìm thấy món đồ mình yêu thích.</p>
        </div>
        <button
          className="btn btn-primary-custom categories-add-button"
          type="button"
          onClick={() => {
            if (isFormOpen && !formData.id) resetForm()
            else {
              setFormData(initialForm)
              setMessage('')
              setError('')
              setIsFormOpen(true)
            }
          }}
        >
          {isFormOpen && !formData.id ? 'Đóng biểu mẫu' : '+ Thêm danh mục'}
        </button>
      </div>

      {message && <div className="alert alert-success">{message}</div>}
      {error && <div className="alert alert-danger">{error}</div>}

      <div className="categories-overview" aria-label="Tổng quan danh mục">
        <div className="categories-overview-item">
          <span>Tổng danh mục</span>
          <strong>{categories.length}</strong>
          <small>Nhóm sản phẩm trong cửa hàng</small>
        </div>
        <div className="categories-overview-item is-active">
          <span>Đang hiển thị</span>
          <strong>{activeCount}</strong>
          <small>Khách hàng có thể xem</small>
        </div>
        <div className="categories-overview-item is-muted">
          <span>Đang ẩn</span>
          <strong>{inactiveCount}</strong>
          <small>Chưa hiển thị ở cửa hàng</small>
        </div>
      </div>

      {isFormOpen && (
        <form className="admin-form-card categories-form-card" onSubmit={handleSubmit}>
          <div className="categories-form-heading">
            <div>
              <span>{formData.id ? 'CẬP NHẬT NHÓM SẢN PHẨM' : 'TẠO NHÓM SẢN PHẨM'}</span>
              <h2>{formData.id ? 'Chỉnh sửa danh mục' : 'Thêm danh mục mới'}</h2>
            </div>
            <button className="categories-close-button" type="button" onClick={resetForm} aria-label="Đóng biểu mẫu">×</button>
          </div>

          <div className="mb-3">
            <label className="form-label" htmlFor="name">Tên danh mục</label>
            <input
              className="form-control"
              id="name"
              name="name"
              value={formData.name}
              onChange={handleChange}
            />
          </div>

          <div className="mb-3">
            <label className="form-label" htmlFor="description">Mô tả</label>
            <textarea
              className="form-control"
              id="description"
              name="description"
              rows="3"
              value={formData.description}
              onChange={handleChange}
            />
          </div>

          <div className="mb-3">
            <label className="form-label" htmlFor="category_image_file">Ảnh danh mục</label>
            <input
              accept="image/jpeg,image/png,image/webp"
              className="form-control"
              disabled={isUploadingImage}
              id="category_image_file"
              type="file"
              onChange={handleImageUpload}
            />
            {formData.image_url && (
              <div className="admin-upload-preview">
                <img src={getImageSrc(formData.image_url)} alt="Ảnh danh mục" />
                <span>{formData.image_url}</span>
              </div>
            )}
          </div>

          <div className="mb-4">
            <label className="form-label" htmlFor="status">Trạng thái</label>
            <select
              className="form-select"
              id="status"
              name="status"
              value={formData.status}
              onChange={handleChange}
            >
              <option value="active">Hiển thị</option>
              <option value="inactive">Ẩn</option>
            </select>
          </div>

          <div className="admin-form-actions">
            <button className="btn btn-primary-custom" type="submit" disabled={isSubmitting || isUploadingImage}>
              {isSubmitting ? 'Đang lưu...' : 'Lưu danh mục'}
            </button>
            <button className="btn btn-outline-custom" type="button" onClick={resetForm}>
              Làm mới
            </button>
          </div>
        </form>
      )}

      <div className="admin-table-card categories-list-card">
        <div className="categories-list-heading">
          <div>
            <span>KHÔNG GIAN SẢN PHẨM</span>
            <h2>Danh sách danh mục <small>{filteredCategories.length}</small></h2>
          </div>
          <div className="categories-filters">
            <label className="categories-search">
              <span className="visually-hidden">Tìm danh mục</span>
              <input
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                placeholder="Tìm tên, slug..."
              />
              <span aria-hidden="true">⌕</span>
            </label>
            <div className="categories-status-filter" role="group" aria-label="Lọc theo trạng thái">
              {[
                ['all', 'Tất cả'],
                ['active', 'Đang hiển thị'],
                ['inactive', 'Đang ẩn'],
              ].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={statusFilter === value ? 'active' : ''}
                  onClick={() => setStatusFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
        {!isLoading && categories.length > 0 && (
          <div className="table-responsive">
            <table className="table align-middle">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Ảnh</th>
                  <th>Tên danh mục</th>
                  <th>Slug</th>
                  <th>Trạng thái</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {filteredCategories.map((category) => (
                  <tr key={category.id}>
                    <td>{category.id}</td>
                    <td>
                      <div className="admin-thumb">
                        {category.image_url ? (
                          <img src={getImageSrc(category.image_url)} alt={category.name} />
                        ) : (
                          <span>{category.name?.charAt(0) || 'L'}</span>
                        )}
                      </div>
                    </td>
                    <td>
                      <strong>{category.name}</strong>
                      <small>{category.description || 'Chưa có mô tả'}</small>
                    </td>
                    <td>{category.slug}</td>
                    <td>
                      <span className={`admin-status-badge ${category.status}`}>
                        {category.status === 'active' ? 'Đang hiển thị' : 'Đang ẩn'}
                      </span>
                    </td>
                    <td>
                      <div className="admin-row-actions">
                        <button type="button" onClick={() => handleEdit(category)}>Sửa</button>
                        <button
                          type="button"
                          onClick={() => setConfirmAction({
                            type: 'hide',
                            id: category.id,
                            title: 'Ẩn danh mục này?',
                            message: `Danh mục "${category.name}" sẽ không còn hiển thị ở trang bán hàng.`,
                            confirmLabel: 'Ẩn danh mục',
                          })}
                        >
                          Ẩn
                        </button>
                        <button
                          className="admin-danger-action"
                          type="button"
                          onClick={() => setConfirmAction({
                            type: 'delete',
                            id: category.id,
                            title: 'Xóa vĩnh viễn danh mục?',
                            message: `Chỉ xóa được "${category.name}" khi danh mục chưa có sản phẩm.`,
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
        )}
          {isLoading && <div className="categories-empty-state">Đang tải danh mục...</div>}
          {!isLoading && error && categories.length === 0 && (
            <div className="categories-empty-state">
              <p>Chưa thể tải danh sách danh mục.</p>
              <button type="button" onClick={handleRetry}>Thử tải lại</button>
            </div>
          )}
          {!isLoading && !error && filteredCategories.length === 0 && (
            <div className="categories-empty-state">
              <p>{categories.length ? 'Không tìm thấy danh mục phù hợp.' : 'Chưa có danh mục nào.'}</p>
              {searchTerm || statusFilter !== 'all' ? (
                <button type="button" onClick={() => { setSearchTerm(''); setStatusFilter('all') }}>Xóa bộ lọc</button>
              ) : null}
            </div>
          )}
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

export default AdminCategories
