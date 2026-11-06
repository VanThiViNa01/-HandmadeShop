const API_ORIGIN = (import.meta.env.VITE_API_URL || 'http://localhost:3000/api').replace(/\/api\/?$/, '')

export const getImageSrc = (url) => {
  if (!url) return ''

  const value = String(url).trim().replaceAll('\\', '/')

  if (/^(https?:)?\/\//i.test(value) || value.startsWith('data:') || value.startsWith('blob:')) {
    return value
  }

  const uploadsIndex = value.toLowerCase().lastIndexOf('/uploads/')
  if (uploadsIndex >= 0) {
    return `${API_ORIGIN}${value.slice(uploadsIndex)}`
  }

  if (value.toLowerCase().startsWith('uploads/')) {
    return `${API_ORIGIN}/${value}`
  }

  if (value.startsWith('/')) {
    return `${API_ORIGIN}${value}`
  }

  return `${API_ORIGIN}/uploads/${value}`
}