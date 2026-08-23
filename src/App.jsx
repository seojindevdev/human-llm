import { useState, useEffect, useRef } from 'react'
import './App.css'

function App() {
  const [history, setHistory] = useState([])
  const [status, setStatus] = useState(null)
  const [connected, setConnected] = useState(false)
  const [inputWord, setInputWord] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const wsRef = useRef(null)
  const chatEndRef = useRef(null)
  const inputWordRef = useRef('')

  useEffect(() => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const wsUrl = `${protocol}//${window.location.hostname}:3000`  
    const ws = new WebSocket(wsUrl)
    wsRef.current = ws

    ws.onopen = () => {
      setConnected(true)
    }

    ws.onclose = () => {
      setConnected(false)
    }

    ws.onerror = () => {
      setConnected(false)
    }

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data)
        if (data.type === 'INIT' || data.type === 'STATE_UPDATE') {
          setHistory(data.history || [])
          if (data.status) {
            setStatus(data.status)
          }
        } else if (data.type === 'ERROR') {
          setErrorMessage(data.message)
          setTimeout(() => setErrorMessage(''), 4000)
        }
      } catch (e) {
        console.error('Failed to parse WS message:', e)
      }
    }

    return () => {
      ws.close()
    }
  }, [])

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [history])

  const handleSubmit = () => {
    const trimmed = inputWordRef.current.trim()
    if (!trimmed) return

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'ADD_WORD',
          word: trimmed
        })
      )
      inputWordRef.current = ''
      setInputWord('')
    } else {
      setErrorMessage('서버에 연결되어 있지 않습니다.')
    }
  }

  const isLastUser = status?.isLastUser
  const cooldown = status?.cooldownRemaining || 0
  const canSubmit = connected && status?.canSubmit

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (!connected) return

      if (e.key === 'Enter') {
        if (canSubmit) handleSubmit()
        return
      }
      if (e.key === 'Backspace') {
        e.preventDefault()
        inputWordRef.current = inputWordRef.current.slice(0, -1)
        setInputWord(inputWordRef.current)
        return
      }
      // 출력 가능한 문자만 허용 (스페이스 제외) - 항상 타이핑 가능
      if (e.key.length === 1 && e.key !== ' ') {
        e.preventDefault()
        if (inputWordRef.current.length < 30) {
          inputWordRef.current = inputWordRef.current + e.key
          setInputWord(inputWordRef.current)
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [connected, canSubmit])

  // 제출 불가 상태에서 Enter 눌렀을 때 안내 메시지
  const handleEnterHint = () => {
    if (!canSubmit && inputWord) {
      if (isLastUser) {
        setErrorMessage('다른 유저가 입력할 차례입니다.')
      } else if (cooldown > 0) {
        setErrorMessage(`쿨타임 ${cooldown}초 후에 제출할 수 있습니다.`)
      }
      setTimeout(() => setErrorMessage(''), 2000)
    }
  }

  return (
    <div className="llm-container">
      <header className="app-header">
        <h1>Human LLM</h1>
        <span className={`badge ${connected ? 'online' : 'offline'}`}>
          {connected ? '● Connected' : '○ Disconnected'}
        </span>
      </header>

      <main className="chat-window">
        <div className="story-stream">
          {history.length === 0 && !inputWord ? (
            <span className="empty-state">단어를 입력하세요.</span>
          ) : (
            <>
              {history.map((item) => (
                <span key={item.id} className="word-chip">
                  {item.word}
                </span>
              ))}
              {inputWord && (
                <span className="word-chip typing">
                  {inputWord}
                </span>
              )}
            </>
          )}
          <span className="cursor">▌</span>
          <div ref={chatEndRef} />
        </div>
      </main>

      <footer className="controls-section">
        {errorMessage && (
          <div className="error-toast">{errorMessage}</div>
        )}

        {isLastUser ? (
          <div className="status-hint warning">다른 유저가 입력해야 합니다. (타이핑은 미리 준비 가능)</div>
        ) : cooldown > 0 ? (
          <div className="status-hint cooldown">쿨타임 대기: {cooldown}초 (타이핑은 미리 준비 가능)</div>
        ) : canSubmit ? (
          <div className="status-hint">단어를 입력하고 Enter를 누르세요. 먼저 Enter를 누른 사람이 임자!</div>
        ) : null}
      </footer>
    </div>
  )
}

export default App
