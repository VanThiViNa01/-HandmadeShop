import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import 'bootstrap/dist/css/bootstrap.min.css'
import './index.css'
import App from './App.jsx'

if (window.location.pathname === '/' && !document.querySelector('link[data-home-hero-preload]')) {
  const heroPreload = document.createElement('link')
  heroPreload.rel = 'preload'
  heroPreload.as = 'image'
  heroPreload.href = '/images/home-hero-main-new.webp'
  heroPreload.fetchPriority = 'high'
  heroPreload.dataset.homeHeroPreload = 'true'
  document.head.appendChild(heroPreload)
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
