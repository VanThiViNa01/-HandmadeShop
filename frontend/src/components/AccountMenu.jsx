import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import './AccountMenu.css'

const getInitials = (name = '') => name
  .trim()
  .split(/\s+/)
  .filter(Boolean)
  .slice(-2)
  .map((part) => part[0]?.toLocaleUpperCase('vi-VN'))
  .join('') || 'KH'

function AccountMenu({ user, onLogout }) {
  const [isOpen, setIsOpen] = useState(false)
  const rootRef = useRef(null)
  const triggerRef = useRef(null)
  const menuId = 'customer-account-menu'

  useEffect(() => {
    if (!isOpen) return undefined

    const closeOutside = (event) => {
      if (!rootRef.current?.contains(event.target)) setIsOpen(false)
    }
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') {
        setIsOpen(false)
        triggerRef.current?.focus()
      }
    }

    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [isOpen])

  const closeMenu = () => setIsOpen(false)
  const handleMenuKeyDown = (event) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const items = [...event.currentTarget.querySelectorAll('[role="menuitem"]')]
    if (!items.length) return
    event.preventDefault()
    const currentIndex = items.indexOf(document.activeElement)
    const nextIndex = event.key === 'Home' ? 0
      : event.key === 'End' ? items.length - 1
        : currentIndex < 0 ? (event.key === 'ArrowUp' ? items.length - 1 : 0)
          : event.key === 'ArrowDown' ? (currentIndex + 1) % items.length
          : (currentIndex - 1 + items.length) % items.length
    items[nextIndex].focus()
  }

  return (
    <div className="account-menu" ref={rootRef}>
      <button
        className="account-menu__trigger"
        type="button"
        ref={triggerRef}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={menuId}
        onClick={() => setIsOpen((open) => !open)}
      >
        <span className="account-menu__avatar" aria-hidden="true">{getInitials(user?.full_name)}</span>
        <span className="account-menu__name">{user?.full_name || 'Khách hàng'}</span>
        <svg className="account-menu__chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 5.75 4.5 4.5 4.5-4.5" /></svg>
      </button>

      {isOpen && (
        <nav className="account-menu__dropdown" id={menuId} role="menu" aria-label="Menu tài khoản" onKeyDown={handleMenuKeyDown}>
          <Link to="/account" role="menuitem" onClick={closeMenu}><span aria-hidden="true">◉</span>Tài khoản của tôi</Link>
          <Link to="/orders" role="menuitem" onClick={closeMenu}><span aria-hidden="true">▣</span>Đơn hàng</Link>
          <Link to="/my-custom-requests" role="menuitem" onClick={closeMenu}><span aria-hidden="true">✦</span>Yêu cầu handmade</Link>
          <Link to="/favorites" role="menuitem" onClick={closeMenu}><span aria-hidden="true">♡</span>Yêu thích</Link>
          <button type="button" role="menuitem" onClick={() => { closeMenu(); onLogout() }}><span aria-hidden="true">↪</span>Đăng xuất</button>
        </nav>
      )}
    </div>
  )
}

export default AccountMenu
