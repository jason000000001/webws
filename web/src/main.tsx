import './polyfills'
import React from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { App } from './App'
import { wa } from './protocol/client'
import { db } from './protocol/db'
import { accounts } from './protocol/accounts'
import { useUi } from './state/store'

// Debug handle for inspection from the browser console / automation
;(window as any).__webws = { wa, db, accounts, useUi }

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

