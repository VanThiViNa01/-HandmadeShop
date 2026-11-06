function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Xác nhận',
  cancelLabel = 'Quay lại',
  tone = 'primary',
  isLoading = false,
  reasonLabel = '',
  reasonPlaceholder = '',
  reasonValue = '',
  reasonRequired = false,
  onReasonChange,
  onConfirm,
  onCancel,
}) {
  if (!open) return null

  const isReasonMissing = reasonRequired && onReasonChange && !reasonValue.trim()

  return (
    <div className="confirm-dialog-backdrop" role="presentation" onMouseDown={onCancel}>
      <section
        aria-modal="true"
        className={`confirm-dialog confirm-dialog-${tone}`}
        role="dialog"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <span className="confirm-dialog-mark">{tone === 'danger' ? '!' : '✓'}</span>
        <h2>{title}</h2>
        <p>{message}</p>
        {onReasonChange && (
          <label className="confirm-dialog-reason">
            <span>{reasonLabel || 'Lý do'}</span>
            <textarea
              value={reasonValue}
              onChange={(event) => onReasonChange(event.target.value)}
              placeholder={reasonPlaceholder || 'Nhập lý do...'}
              rows="4"
            />
          </label>
        )}
        <div className="confirm-dialog-actions">
          <button className="btn btn-outline-custom" type="button" onClick={onCancel} disabled={isLoading}>
            {cancelLabel}
          </button>
          <button className={`btn ${tone === 'danger' ? 'btn-danger-soft' : 'btn-primary-custom'}`} type="button" onClick={onConfirm} disabled={isLoading || isReasonMissing}>
            {isLoading ? 'Đang xử lý...' : confirmLabel}
          </button>
        </div>
      </section>
    </div>
  )
}

export default ConfirmDialog
