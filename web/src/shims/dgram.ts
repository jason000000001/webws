// Browser stub for `node:dgram`. baileys-voip's plain-UDP relay dialer is Node
// only; in the browser the media relay is reached through RTCPeerConnection or
// our UDP tunnel, so nothing here is ever called.
export function createSocket(): never {
  throw new Error('node:dgram 在浏览器中不可用')
}

export default createSocket
