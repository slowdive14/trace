import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import RootErrorBoundary from './components/RootErrorBoundary.tsx'
import { installResume } from './services/resume.ts'

// 화면들보다 먼저 듣고 있어야, 돌아온 직후의 읽기가 다시 연결되기를 기다린다
installResume()

// 최상위 경계가 없으면 렌더 중 오류 하나에 트리 전체가 사라져 백지화면이 된다.
// 최소한 무슨 일이 났는지 보이고 다시 시도할 수단은 남긴다.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </StrictMode>,
)
