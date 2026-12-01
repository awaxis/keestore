const { createHash } = require('node:crypto')
const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const hashes = require('../src/main/native/koffi-sha256.json')

/** Names of electron-builder's architectures. */
const ARCHS = { 1: 'x64', 3: 'arm64' }

/** Run by electron-builder: the package must have the koffi library that KeeStore accepts to load. */
exports.default = async function afterPack({ appOutDir, electronPlatformName, arch, packager }) {
  const resources =
    electronPlatformName === 'darwin' ? join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents', 'Resources') : join(appOutDir, 'resources')
  const path = join(resources, 'native', 'koffi.node')
  const target = `${electronPlatformName}-${ARCHS[arch]}`
  if (!existsSync(path)) throw new Error(`No koffi library for ${target}: npm ci installs only that of the system it runs on.`)
  if (createHash('sha256').update(readFileSync(path)).digest('hex') !== hashes[target]) throw new Error(`The koffi library is not the expected one for ${target}.`)
}
