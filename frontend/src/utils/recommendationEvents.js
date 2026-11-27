export const notifyOrderCompleted = () => {
  window.dispatchEvent(new Event('orderCompleted'))
  try {
    window.localStorage.setItem('recommendationsOrderCompletedAt', String(Date.now()))
  } catch {
    // The current tab still refreshes through the event if storage is unavailable.
  }
}
