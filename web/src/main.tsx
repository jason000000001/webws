import './polyfills'
import React from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { App } from './App'
import { wa } from './protocol/client'
import { db } from './protocol/db'
import { accounts } from './protocol/accounts'
import { useUi } from './state/store'
import { setRelayTunnel } from './protocol/calls'
import { createGatewayRelayDialer } from './state/relayTunnel'
import { useCall } from './state/calls'

// Media relays of mobile-identity sessions only speak UDP; browsers reach them through
// the backend's UDP relay gateway.
setRelayTunnel(createGatewayRelayDialer())

// Debug handle for inspection from the browser console / automation
;(window as any).__webws = { wa, db, accounts, useUi, useCall }

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

