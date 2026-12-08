'use strict'

function isUnresolvedSePayGroup(row) {
  return row.reviewStatus === 'open'
    || row.processingStatus === 'received'
    || (row.processingStatus === 'needs_review' && row.reviewStatus !== 'resolved')
    || row.processingStatus === 'failed'
}

function isNonBlockingNoCodeReview(row) {
  return row.transferType === 'in'
    && row.processingStatus === 'needs_review'
    && row.reviewStatus === 'open'
    && row.reviewReason === 'INVALID_OR_MISSING_CODE'
    && row.hasNoOrderCode === true
    && row.isUnlinked === true
}

function summarizeSePayEventGroups(groups) {
  return groups.reduce((summary, row) => {
    if (!isUnresolvedSePayGroup(row)) return summary
    summary.unresolvedCount += row.count
    if (isNonBlockingNoCodeReview(row)) summary.pendingNoCodeReviewCount += row.count
    else summary.blockingCount += row.count
    return summary
  }, { unresolvedCount: 0, blockingCount: 0, pendingNoCodeReviewCount: 0 })
}

module.exports = { isUnresolvedSePayGroup, isNonBlockingNoCodeReview, summarizeSePayEventGroups }
