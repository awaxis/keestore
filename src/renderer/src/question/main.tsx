import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QuestionApp } from './QuestionApp'
import { NoticeApp } from './NoticeApp'
import '../styles.css'
import './question.css'

// The same page serves KeeStore's notifications, in a window of their own.
const notice = location.hash === '#notice'
if (notice) document.body.classList.add('notice-page')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {notice ? <NoticeApp /> : <QuestionApp />}
  </StrictMode>
)
