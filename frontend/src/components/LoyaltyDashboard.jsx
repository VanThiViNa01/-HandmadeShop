import { useCallback, useEffect, useMemo, useState } from 'react'
import api from '../services/api'
import './LoyaltyDashboard.css'

const money = value => `${Number(value || 0).toLocaleString('vi-VN')}đ`
const EMPTY_LIST = Object.freeze([])
const date = value => {
  if (!value) return '—'
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? '—' : parsed.toLocaleDateString('vi-VN')
}
const points = value => Number(value || 0).toLocaleString('vi-VN')

const offerText = (offer, { shippingLabel = 'Phí vận chuyển' } = {}) => {
  if (offer.discount_type === 'free_shipping') {
    const cap = offer.max_discount_amount == null ? 'theo phí vận chuyển thực tế' : `tối đa ${money(offer.max_discount_amount)}`
    return `Giảm ${shippingLabel} ${cap}`
  }
  if (offer.discount_type === 'percent') return `Giảm ${Number(offer.discount_value)}%${offer.max_discount_amount != null ? `, tối đa ${money(offer.max_discount_amount)}` : ''}`
  return `Giảm ${money(offer.discount_value)}`
}

const OfferIcon = ({ type }) => type === 'free_shipping' ? <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 6.5h11v10H3zM14 10h4l3 3v3.5h-7z"/><circle cx="7.5" cy="18" r="1.7"/><circle cx="18" cy="18" r="1.7"/><path d="M16 10v3h4"/></svg> : <span aria-hidden="true">{type === 'percent' ? '%' : '₫'}</span>

export default function LoyaltyDashboard() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [pending, setPending] = useState(null)
  const [message, setMessage] = useState('')
  const [confirmReward, setConfirmReward] = useState(null)

  const load = useCallback(async () => {
    try {
      const response = await api.get('/loyalty')
      setData(response.data?.data || null)
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Chưa thể tải điểm thưởng lúc này.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    api.get('/loyalty')
      .then(response => { if (active) setData(response.data?.data || null) })
      .catch(requestError => { if (active) setError(requestError.response?.data?.message || 'Chưa thể tải điểm thưởng lúc này.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])
  useEffect(() => {
    if (!confirmReward) return undefined
    const onKeyDown = event => { if (event.key === 'Escape' && !pending) setConfirmReward(null) }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [confirmReward, pending])

  const redeem = async reward => {
    setPending(reward.id); setError(''); setMessage('')
    try {
      await api.post('/loyalty/redemptions', { reward_id: reward.id, idempotency_key: crypto.randomUUID() })
      setMessage(`Đã đổi ${reward.name}. Voucher đã được thêm vào ví của bạn.`)
      setConfirmReward(null)
      await load()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Chưa thể đổi điểm lúc này.')
    } finally {
      setPending(null)
    }
  }

  const copy = async code => {
    try { await navigator.clipboard.writeText(code); setMessage(`Đã sao chép mã ${code}.`) }
    catch { setError('Không thể sao chép mã. Bạn có thể chọn và sao chép thủ công.') }
  }

  const availablePoints = Number(data?.account?.available_points || 0)
  const rewards = Array.isArray(data?.rewards) ? data.rewards : EMPTY_LIST
  const vouchers = Array.isArray(data?.vouchers) ? data.vouchers : EMPTY_LIST
  const transactions = Array.isArray(data?.transactions) ? data.transactions : EMPTY_LIST
  const nextReward = useMemo(() => rewards.filter(reward => Number(reward.points_cost) > availablePoints)
    .sort((a, b) => Number(a.points_cost) - Number(b.points_cost))[0], [rewards, availablePoints])
  const progress = nextReward ? Math.min(100, Math.round((availablePoints / Number(nextReward.points_cost)) * 100)) : rewards.length ? 100 : 0
  const voucherStatus = voucher => {
    if (Number(voucher.is_used)) return ['Đã sử dụng', 'used']
    if (Number(voucher.is_expired)) return ['Hết hạn', 'expired']
    if (!Number(voucher.is_active)) return ['Đã tắt', 'inactive']
    return ['Còn hạn', 'active']
  }

  return <section className="loyalty-card" aria-labelledby="loyalty-title">
    <header className="loyalty-heading">
      <div><span className="loyalty-kicker">Ưu đãi dành riêng cho bạn</span><h2 id="loyalty-title">Tích điểm & Đổi thưởng</h2><p>Tích lũy điểm qua đơn hàng hoàn tất và đổi lấy voucher dành riêng cho bạn.</p></div>
      <div className="loyalty-points-card"><span className="loyalty-points-mark" aria-hidden="true">✧</span><span className="loyalty-points-label">Điểm khả dụng</span><strong>{points(availablePoints)}</strong><small>điểm</small></div>
    </header>

    {message && <p className="loyalty-message" role="status">{message}</p>}
    {error && <p className="loyalty-error" role="alert">{error}<button type="button" onClick={() => { setLoading(true); setError(''); load() }}>Thử lại</button></p>}
    {loading ? <div className="loyalty-loading" role="status">Đang tải ưu đãi…</div> : data && <>
      <div className="loyalty-totals" aria-label="Tổng kết điểm thưởng">
        <div><span>Tổng điểm đã tích</span><strong>{points(data.account?.total_earned_points)}</strong></div>
        <div><span>Tổng điểm đã sử dụng</span><strong>{points(data.account?.total_redeemed_points)}</strong></div>
      </div>

      {data.membership?.enabled && <section className="loyalty-membership" aria-labelledby="loyalty-membership-title">
        <div className="loyalty-membership-current">
          <span className={`loyalty-tier-emblem tier-${data.membership.current_tier.tier_key}`} aria-hidden="true">{({member:'♧',silver:'◇',gold:'✦',diamond:'✧'})[data.membership.current_tier.tier_key]}</span>
          <div><span className="loyalty-section-eyebrow">Hạng thành viên</span><h3 id="loyalty-membership-title">{data.membership.current_tier.tier_name}</h3>
            <p>Hệ số tích điểm <strong>x{Number(data.membership.current_tier.tier_multiplier).toLocaleString('vi-VN')}</strong></p></div>
          <div className="loyalty-membership-totals"><span>Điểm khả dụng <strong>{points(availablePoints)}</strong></span><span>Tổng điểm tích lũy <strong>{points(data.membership.total_earned_points)}</strong></span></div>
        </div>
        <div className="loyalty-tier-progress">
          {data.membership.next_tier ? <><div><strong>Còn {points(data.membership.points_to_next)} điểm để lên {data.membership.next_tier.tier_name}</strong><span>{points(data.membership.total_earned_points)} / {points(data.membership.next_tier.min_points)} điểm tích lũy</span></div>
            <div className="loyalty-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(data.membership.progress_percent)} aria-label="Tiến độ lên hạng"><span style={{width:`${data.membership.progress_percent}%`}}/></div></>
            : <div><strong>Bạn đã đạt hạng cao nhất</strong><span>Kim cương · hệ số x{Number(data.membership.current_tier.tier_multiplier).toLocaleString('vi-VN')}</span></div>}
        </div>
        <div className="loyalty-tier-list" aria-label="Quyền lợi các hạng thành viên">{data.membership.tiers.map(tier=><div key={tier.tier_key} className={tier.tier_key===data.membership.current_tier.tier_key?'is-current':''}>
          <span className={`loyalty-tier-emblem tier-${tier.tier_key}`} aria-hidden="true">{({member:'♧',silver:'◇',gold:'✦',diamond:'✧'})[tier.tier_key]}</span><span><strong>{tier.tier_name}</strong><small>{points(tier.min_points)} điểm tích lũy trở lên</small></span><b>x{Number(tier.tier_multiplier).toLocaleString('vi-VN')}</b>
        </div>)}</div>
      </section>}

      <section className="loyalty-progress" aria-label="Tiến độ đổi thưởng">
        <div className="loyalty-progress-copy"><span className="loyalty-progress-icon" aria-hidden="true">↗</span><div><strong>{nextReward ? `Mục tiêu tiếp theo: ${nextReward.name}` : rewards.length ? 'Bạn đã đủ điểm đổi các phần thưởng hiện có' : 'Phần thưởng đang được cập nhật'}</strong><span>{nextReward ? `Còn ${points(Number(nextReward.points_cost) - availablePoints)} điểm` : rewards.length ? 'Chọn phần quà bạn yêu thích bên dưới' : 'Vui lòng quay lại sau.'}</span></div><b>{nextReward ? `${points(availablePoints)} / ${points(nextReward.points_cost)}` : rewards.length ? '100%' : '—'}</b></div>
        <div className="loyalty-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={progress} aria-label="Tiến độ đến phần thưởng tiếp theo"><span style={{ width: `${progress}%` }} /></div>
      </section>

      <section className="loyalty-guide" aria-labelledby="loyalty-guide-title">
        <h3 id="loyalty-guide-title">Cách tích điểm và đổi thưởng</h3>
        <div><p><span aria-hidden="true">01</span><strong>Tích điểm</strong>Đơn hàng đã hoàn tất và thanh toán đủ sẽ được xét tích điểm trên tiền hàng; phí vận chuyển không tính vào điểm.</p><p><span aria-hidden="true">02</span><strong>Đổi ưu đãi</strong>Chọn phần thưởng phù hợp với số điểm hiện có. Voucher sau khi đổi sẽ được lưu trong ví của bạn.</p><p><span aria-hidden="true">03</span><strong>Sử dụng voucher</strong>Sao chép mã còn hạn và áp dụng tại bước thanh toán theo điều kiện hiển thị.</p></div>
      </section>

      <div className="loyalty-section-title"><div><span className="loyalty-section-eyebrow">Quà dành cho bạn</span><h3>Đổi điểm lấy ưu đãi</h3></div><span>{rewards.length} phần thưởng</span></div>
      {rewards.length ? <div className="loyalty-rewards">{rewards.map(reward => {
        const cost = Number(reward.points_cost)
        const shortfall = Math.max(0, cost - availablePoints)
        return <article className="loyalty-reward" key={reward.id}>
          <span className={`loyalty-reward-icon is-${reward.discount_type}`} aria-hidden="true"><OfferIcon type={reward.discount_type} /></span>
          <div className="loyalty-reward-body"><strong>{reward.name}</strong><span className="loyalty-reward-offer">{offerText(reward)}</span><small>Đơn tối thiểu {money(reward.min_order_amount)}</small><small>Hiệu lực {Number(reward.voucher_validity_days)} ngày sau khi đổi</small></div>
          <button type="button" onClick={() => setConfirmReward(reward)} disabled={pending != null || shortfall > 0} aria-label={shortfall ? `Cần thêm ${points(shortfall)} điểm để đổi ${reward.name}` : `Đổi ${reward.name} với ${points(cost)} điểm`}>{shortfall ? `Thiếu ${points(shortfall)} điểm` : `Đổi ${points(cost)} điểm`}</button>
        </article>
      })}</div> : <p className="loyalty-empty">Hiện chưa có phần thưởng. Vui lòng quay lại sau.</p>}

      <div className="loyalty-section-title"><div><span className="loyalty-section-eyebrow">Mã ưu đãi của bạn</span><h3>Ví voucher</h3></div><span>{vouchers.length} mã</span></div>
      {vouchers.length ? <div className="loyalty-wallet">{vouchers.map(voucher => {
        const [statusText, statusKey] = voucherStatus(voucher)
        return <article key={voucher.id} className={`loyalty-voucher is-${statusKey}`}>
          <span className={`loyalty-voucher-icon is-${voucher.discount_type}`} aria-hidden="true"><OfferIcon type={voucher.discount_type} /></span>
          <div className="loyalty-voucher-details"><code>{voucher.code}</code><strong>{offerText(voucher)}</strong><span>Đơn tối thiểu {money(voucher.min_order_amount)}</span>{voucher.starts_at && <span>Bắt đầu: {date(voucher.starts_at)}</span>}<span>Hạn dùng: {date(voucher.expires_at)}</span></div>
          <div className="loyalty-voucher-actions"><span className={`loyalty-voucher-status is-${statusKey}`}>{statusText}</span><button type="button" onClick={() => copy(voucher.code)} disabled={statusKey !== 'active'}>Sao chép mã</button></div>
        </article>
      })}</div> : <p className="loyalty-empty">Voucher bạn đổi sẽ xuất hiện tại đây.</p>}

      <details className="loyalty-history"><summary>Lịch sử điểm và đổi thưởng</summary>
        {transactions.length ? <ul>{transactions.map(item => <li key={`tx-${item.id}`}><span>{item.transaction_type === 'earn' ? `Đơn ${item.order_code_snapshot || ''}` : 'Đổi voucher'} · {date(item.created_at)}</span><strong className={item.points_delta > 0 ? 'is-positive' : 'is-negative'}>{item.points_delta > 0 ? '+' : ''}{item.points_delta} điểm</strong></li>)}</ul> : <p>Chưa có giao dịch điểm.</p>}
      </details>
    </>}

    {confirmReward && <div className="loyalty-confirm-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !pending) setConfirmReward(null) }}>
      <section className="loyalty-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="loyalty-confirm-title">
        <span className="loyalty-confirm-kicker">Đổi điểm thưởng</span><h3 id="loyalty-confirm-title">Xác nhận đổi {confirmReward.name}?</h3>
        <p>{offerText(confirmReward)} · Đơn tối thiểu {money(confirmReward.min_order_amount)}. Voucher có hiệu lực {Number(confirmReward.voucher_validity_days)} ngày kể từ khi đổi.</p>
        <div className="loyalty-confirm-cost"><span>Số điểm cần dùng</span><strong>{points(confirmReward.points_cost)} điểm</strong></div>
        <div className="loyalty-confirm-actions"><button type="button" onClick={() => setConfirmReward(null)} disabled={pending}>Để sau</button><button type="button" onClick={() => redeem(confirmReward)} disabled={pending}>{pending ? 'Đang đổi…' : 'Xác nhận đổi điểm'}</button></div>
      </section>
    </div>}
  </section>
}
