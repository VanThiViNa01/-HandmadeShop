import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import api from '../services/api'

const POLLING_INTERVAL_MS = 5000

const getSavedUser = () => {
  try {
    const savedUser = localStorage.getItem('user')
    return savedUser ? JSON.parse(savedUser) : null
  } catch {
    return null
  }
}

const formatDateTime = (value) => {
  if (!value) return ''

  return new Date(value).toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
}

const getDayKey = (value) => {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}

const formatDay = (value) => {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' }).format(date)
}

const normalizeMessages = (items = []) => {
  const uniqueById = new Map()

  items.forEach((item) => {
    if (item?.id) {
      uniqueById.set(Number(item.id), item)
    }
  })

  return [...uniqueById.values()].sort((first, second) => {
    const firstTime = new Date(first.created_at || 0).getTime()
    const secondTime = new Date(second.created_at || 0).getTime()

    if (firstTime !== secondTime) return firstTime - secondTime
    return Number(first.id) - Number(second.id)
  })
}

function RequestChat({ requestId, requestCode, title = 'Trao đổi', adminView = false, compactWhenEmpty = false, onMessageSent }) {
  const customerConversation = Boolean(requestCode)
  const currentUser = getSavedUser()
  const [messages, setMessages] = useState([])
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isPolling, setIsPolling] = useState(false)
  const chatListRef = useRef(null)
  const composerRef = useRef(null)
  const isRequestActiveRef = useRef(false)
  const isPollingRequestRef = useRef(false)
  const requestIdRef = useRef(requestId)
  const requestSequenceRef = useRef(0)
  const shouldScrollAfterUpdateRef = useRef(false)

  const isNearChatBottom = useCallback(() => {
    const listElement = chatListRef.current
    if (!listElement) return true

    const distanceFromBottom = listElement.scrollHeight - listElement.scrollTop - listElement.clientHeight
    return distanceFromBottom < 90
  }, [])

  const scrollChatToBottom = useCallback((behavior = 'smooth') => {
    const listElement = chatListRef.current
    if (!listElement) return

    listElement.scrollTo({
      top: listElement.scrollHeight,
      behavior,
    })
  }, [])

  const loadMessages = useCallback(async ({ silent = false, forceScroll = false } = {}) => {
    if (!requestId) return

    const sequence = requestSequenceRef.current + 1
    requestSequenceRef.current = sequence
    const activeRequestId = requestId
    const shouldKeepBottom = forceScroll || isNearChatBottom()

    if (silent) {
      setIsPolling(true)
    }

    const response = await api.get(`/custom-requests/${requestId}/messages`)
    const isLatestRequest = requestIdRef.current === activeRequestId && requestSequenceRef.current === sequence

    if (!isLatestRequest || !isRequestActiveRef.current) {
      return
    }

    shouldScrollAfterUpdateRef.current = shouldKeepBottom
    setMessages((current) => normalizeMessages([...current, ...(response.data.data || [])]))
    if (!silent) {
      setError('')
    }
  }, [isNearChatBottom, requestId])

  useEffect(() => {
    let intervalId
    requestIdRef.current = requestId
    isRequestActiveRef.current = true
    isPollingRequestRef.current = false
    requestSequenceRef.current = 0
    shouldScrollAfterUpdateRef.current = true
    setMessages([])
    setError('')
    setIsLoading(true)

    const refreshMessages = (silent = true) => {
      if (document.hidden && silent) return
      if (isPollingRequestRef.current) return

      isPollingRequestRef.current = true

      loadMessages({ silent })
        .catch((requestError) => {
          if (!isRequestActiveRef.current || requestIdRef.current !== requestId) return
          if (!silent) {
            setError(requestError.response?.data?.message || 'Không thể tải nội dung trao đổi.')
          }
        })
        .finally(() => {
          if (!isRequestActiveRef.current || requestIdRef.current !== requestId) return
          if (!silent) {
            setIsLoading(false)
          }
          setIsPolling(false)
          isPollingRequestRef.current = false
        })
    }

    refreshMessages(false)
    intervalId = window.setInterval(() => refreshMessages(true), POLLING_INTERVAL_MS)

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        refreshMessages(true)
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      isRequestActiveRef.current = false
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [loadMessages, requestId])

  useEffect(() => {
    if (shouldScrollAfterUpdateRef.current) {
      scrollChatToBottom(isLoading ? 'auto' : 'smooth')
      shouldScrollAfterUpdateRef.current = false
    }
  }, [isLoading, messages, scrollChatToBottom])

  useEffect(() => {
    const disclosure = chatListRef.current?.closest('details')
    if (!disclosure) return undefined

    const handleDisclosureToggle = () => {
      if (disclosure.open) window.requestAnimationFrame(() => scrollChatToBottom('auto'))
    }
    disclosure.addEventListener('toggle', handleDisclosureToggle)
    return () => disclosure.removeEventListener('toggle', handleDisclosureToggle)
  }, [scrollChatToBottom])

  const getSenderLabel = (item) => {
    const isCurrentUser = Number(item.sender_id) === Number(currentUser?.id)

    if (isCurrentUser) {
      return adminView ? 'Bạn (Admin)' : 'Bạn'
    }

    if (item.sender_role === 'admin') {
      return 'Cửa hàng'
    }

    return adminView ? item.sender_name || 'Khách hàng' : 'Khách hàng'
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    setError('')

    const content = message.trim()
    if (!content) {
      setError('Vui lòng nhập nội dung tin nhắn.')
      return
    }

    if (isSubmitting) return

    try {
      setIsSubmitting(true)
      const response = await api.post(`/custom-requests/${requestId}/messages`, {
        message: content,
      })
      shouldScrollAfterUpdateRef.current = true
      setMessages((current) => normalizeMessages([...current, response.data.data]))
      setMessage('')
      if (customerConversation && composerRef.current) {
        composerRef.current.style.height = '44px'
        composerRef.current.style.overflowY = 'hidden'
      }

      if (onMessageSent) {
        await onMessageSent()
      }
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể gửi tin nhắn.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleComposerChange = (event) => {
    const textarea = event.currentTarget
    setMessage(textarea.value)
    if (!customerConversation) return
    textarea.style.height = 'auto'
    const nextHeight = Math.min(textarea.scrollHeight, 120)
    textarea.style.height = `${nextHeight}px`
    textarea.style.overflowY = textarea.scrollHeight > 120 ? 'auto' : 'hidden'
  }

  const handleComposerKeyDown = (event) => {
    if (!customerConversation) return
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    event.preventDefault()
    if (message.trim() && !isSubmitting) event.currentTarget.form?.requestSubmit()
  }

  return (
    <section className={`request-chat-card${requestCode ? ' request-chat-card-customer' : ''}`}>
      <div className="request-chat-header">
        {requestCode ? <>
          <span className="request-chat-brand-avatar" aria-hidden="true">LN</span>
          <div className="request-chat-brand-copy"><strong>Len Nhà Mình</strong><span>{requestCode}</span></div>
        </> : <h2>{title}</h2>}
        {(isPolling || messages.length > 0) && <span className="request-chat-count">{isPolling ? 'Đang cập nhật...' : `${messages.length} tin nhắn`}</span>}
      </div>

      {error && <div className={customerConversation ? 'request-chat-error' : 'alert alert-danger'} role="alert">{error}</div>}

      <div className={`request-chat-list${compactWhenEmpty && !isLoading && messages.length === 0 ? ' request-chat-list--compact-empty' : ''}`} ref={chatListRef}>
        {isLoading && <p className="chat-empty">Đang tải trao đổi...</p>}

        {requestCode && !isLoading && messages.length === 0 && (
          <div className="request-chat-empty">
            <span className="request-chat-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 8.7 8.7 0 0 1-3.5-.7L4 20l1.4-3.6A7.2 7.2 0 0 1 4 12c0-4.1 3.6-7.5 8-7.5s8 3.1 8 7Z"/><path d="M8 12h.01M12 12h.01M16 12h.01"/></svg></span>
            <strong>Bắt đầu cuộc trò chuyện</strong>
            <p>Bạn có thể trao đổi với shop về mẫu thiết kế, tiến độ hoặc yêu cầu đặt làm.</p>
          </div>
        )}
        {!requestCode && !compactWhenEmpty && !isLoading && messages.length === 0 && <p className="chat-empty">Chưa có nội dung trao đổi nào.</p>}

        {messages.map((item, index) => {
          const isCurrentUser = Number(item.sender_id) === Number(currentUser?.id)
          const dayKey = getDayKey(item.created_at)
          const previousDayKey = getDayKey(messages[index - 1]?.created_at)

          return (
            <Fragment key={item.id}>
              {customerConversation && dayKey && dayKey !== previousDayKey && <div className="request-chat-day"><span>{formatDay(item.created_at)}</span></div>}
              <article className={isCurrentUser ? 'chat-message chat-message-own' : 'chat-message'}>
                <strong>{getSenderLabel(item)}</strong>
                <p>{item.message}</p>
                <time>{formatDateTime(item.created_at)}</time>
              </article>
            </Fragment>
          )
        })}
      </div>

      <form className="request-chat-form" onSubmit={handleSubmit}>
        <textarea
          ref={composerRef}
          className="form-control request-chat-composer"
          rows={customerConversation ? '1' : '3'}
          value={message}
          onChange={handleComposerChange}
          onKeyDown={handleComposerKeyDown}
          placeholder={customerConversation ? 'Nhập tin nhắn của bạn...' : 'Nhập nội dung trao đổi...'}
          aria-label={customerConversation ? 'Nhập tin nhắn của bạn' : 'Nhập nội dung trao đổi'}
        ></textarea>
        <button className={`btn btn-primary-custom${customerConversation ? ' request-chat-send' : ''}`} type="submit" disabled={isSubmitting || (customerConversation && !message.trim())} aria-label={customerConversation ? 'Gửi tin nhắn' : undefined} title={customerConversation ? 'Gửi tin nhắn' : undefined}>
          {customerConversation ? (isSubmitting ? <span className="request-chat-send-loading" aria-hidden="true">…</span> : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m21 3-7.2 18-3.9-7.1L3 10l18-7Z"/><path d="M9.9 13.9 21 3"/></svg>) : (isSubmitting ? 'Đang gửi...' : 'Gửi')}
        </button>
      </form>
    </section>
  )
}

export default RequestChat
