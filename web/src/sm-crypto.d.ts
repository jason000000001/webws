declare module 'sm-crypto' {
  export const sm2: {
    doEncrypt(msg: string | number[] | Uint8Array, publicKey: string, cipherMode?: number): string
  }
  const smCrypto: {
    sm2: typeof sm2
    sm3?: any
    sm4?: any
  }
  export default smCrypto
}
