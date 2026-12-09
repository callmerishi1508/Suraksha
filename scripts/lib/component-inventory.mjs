import { createHash } from 'node:crypto'

export function componentInventory({ lockBytes, versions, generatedAt, version }) {
  const lock = JSON.parse(lockBytes)
  if (
    lock.lockfileVersion !== 3 ||
    !lock.packages ||
    lock.packages['']?.version !== version ||
    !versions.electron ||
    !versions.chrome ||
    !versions.node
  )
    throw new Error(
      'Component inventory requires the current lockfile and actual Electron runtime versions.',
    )
  const packages = Object.entries(lock.packages)
    .filter(([path]) => path !== '')
    .map(([path, item]) => {
      if (!path.startsWith('node_modules/') || typeof item.version !== 'string')
        throw new Error('Unexpected lockfile package.')
      return {
        lockPath: path,
        name: path.split('node_modules/').at(-1),
        version: item.version,
        declaredLicense: typeof item.license === 'string' ? item.license : null,
        integrity: item.integrity ?? null,
        development: Boolean(item.dev),
        optional: Boolean(item.optional),
      }
    })
    .sort((a, b) => a.lockPath.localeCompare(b.lockPath))
  return {
    format: 'suraksha-component-inventory-v1',
    generatedAt,
    product: 'SURAKSHA',
    version,
    runtimeVersions: versions,
    lockfileSha256: createHash('sha256').update(lockBytes).digest('hex'),
    lockPackageCount: packages.length,
    packages,
    scope: 'Actual Electron runtime version report plus build-lock dependency/license declarations',
    limitations: [
      'Not a complete SPDX/CycloneDX SBOM, license clearance or vulnerability assessment.',
      'Lockfile presence does not establish installation or redistribution; platform-optional and build-only entries are included.',
      'Application node_modules are not shipped; compiled frontend assets may embed dependency code and fonts.',
      'Electron/Chromium/Node vendored subcomponents require upstream SBOM/license review.',
      'The independently selected external FFmpeg executable and semantic model weights are not bundled or inventoried here.',
      'Declared licenses are package metadata, not independently verified legal terms.',
    ],
  }
}
