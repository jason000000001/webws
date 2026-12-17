// Shim for `fs/promises` / `node:fs/promises` backed by memfs
import * as memfs from 'memfs'

const memfsAny = memfs as any
const realFs = memfsAny.fs ?? memfsAny
const p = realFs.promises

export const { open, readFile, writeFile, mkdir, readdir, rename, stat, unlink, rm, rmdir, access, appendFile, copyFile, mkdtemp } = p
export default p
