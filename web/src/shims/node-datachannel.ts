// Browser stub for `node-datachannel` (a native Node addon). baileys-voip loads
// it lazily for its default Node relay dialer; in the browser the RTCPeerConnection
// dialer is used instead, so a load reaching here is a programming error.
function unavailable(): never {
  throw new Error('node-datachannel 在浏览器中不可用：请使用浏览器中继拨号器')
}

export default unavailable
export const dataChannel = unavailable
