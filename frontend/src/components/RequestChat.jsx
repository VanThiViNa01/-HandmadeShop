import { useCallback, useEffect, useRef, useState } from 'react'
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

function RequestChat({ requestId, title = 'Trao đổi', adminView = false, compactWhenEmpty = false, onMessageSent }) {
  const currentUser = getSavedUser()
  const [messages, setMessages] = useState([])
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isPolling, setIsPolling] = useState(false)
  const chatListRef = useRef(null)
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

      if (onMessageSent) {
        await onMessageSent()
      }
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Không thể gửi tin nhắn.')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <section className="request-chat-card">
      <div className="request-chat-header">
        <h2>{title}</h2>
        {(isPolling || messages.length > 0) && <span>{isPolling ? 'Đang cập nhật...' : `${messages.length} tin nhắn`}</span>}
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      <div className={`request-chat-list${compactWhenEmpty && !isLoading && messages.length === 0 ? ' request-chat-list--compact-empty' : ''}`} ref={chatListRef}>
        {isLoading && <p className="chat-empty">Đang tải trao đổi...</p>}

        {!compactWhenEmpty && !isLoading && messages.length === 0 && (
          <p className="chat-empty">Chưa có nội dung trao đổi nào.</p>
        )}

        {messages.map((item) => {
          const isCurrentUser = Number(item.sender_id) === Number(currentUser?.id)

          return (
            <article
              className={isCurrentUser ? 'chat-message chat-message-own' : 'chat-message'}
              key={item.id}
            >
              <strong>{getSenderLabel(item)}</strong>
              <p>{item.message}</p>
              <time>{formatDateTime(item.created_at)}</time>
            </article>
          )
        })}
      </div>

      <form className="request-chat-form" onSubmit={handleSubmit}>
        <textarea
          className="form-control"
          rows="3"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          placeholder="Nhập nội dung trao đổi..."
        ></textarea>
        <button className="btn btn-primary-custom" type="submit" disabled={isSubmitting}>
          {isSubmitting ? 'Đang gửi...' : 'Gửi'}
        </button>
      </form>
    </section>
  )
}

export default RequestChat
