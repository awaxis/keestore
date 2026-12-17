import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QuestionApp } from './QuestionApp'
import '../styles.css'
import './question.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QuestionApp />
  </StrictMode>
)
