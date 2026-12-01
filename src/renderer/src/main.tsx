import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { copySelectedSecrets } from './secretCopy'
import './styles.css'

copySelectedSecrets()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
