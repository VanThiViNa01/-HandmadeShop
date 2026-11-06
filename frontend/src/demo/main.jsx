import React from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import '../index.css'
import './demo.css'
if (typeof __HANDMADE_DEMO__ !== 'undefined' && __HANDMADE_DEMO__ && location.hostname === '127.0.0.1' && location.port === '13307') {
  import('./HandmadeDemoApp.jsx').then(({ default: App }) => createRoot(document.getElementById('root')).render(<HashRouter><App /></HashRouter>))
} else {
  document.getElementById('root').textContent = 'Handmade DEMO đang tắt. Không kết nối API hoặc database.'
}
