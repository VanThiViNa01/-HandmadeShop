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
    loadCategories().catch((requestError) => {
      setError(requestError.response?.data?.message || 'Không thể tải danh mục.')
    })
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
  }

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
      <div className="admin-page-heading">
        <span>Danh mục</span>
        <h1>Quản lý danh mục</h1>
        <p>Tổ chức nhóm sản phẩm handmade bằng len trong cửa hàng.</p>
      </div>

      {message && <div className="alert alert-success">{message}</div>}
      {error && <div className="alert alert-danger">{error}</div>}

      <div className="admin-two-column">
        <form className="admin-form-card" onSubmit={handleSubmit}>
          <h2>{formData.id ? 'Sửa danh mục' : 'Thêm danh mục'}</h2>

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

        <div className="admin-table-card">
          <h2>Danh sách danh mục</h2>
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
                {categories.map((category) => (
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
                        {category.status}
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
          {categories.length === 0 && <p>Chưa có danh mục nào.</p>}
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

export default AdminCategories
