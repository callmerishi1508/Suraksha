export const WINDOWS_NODE_MAJOR = 24
export const PROJECT_ELECTRON_VERSION = '44.5.1'

function majorVersion(version) {
  const match = /^(\d+)(?:\.|$)/.exec(String(version))
  return match ? Number(match[1]) : NaN
}

export function assertWindowsReleaseEnvironment({
  platform = process.platform,
  nodeVersion = process.versions.node,
  electronVersion,
} = {}) {
  if (platform !== 'win32' || majorVersion(nodeVersion) !== WINDOWS_NODE_MAJOR)
    throw new Error(
      `Build the Windows desktop using Windows Node ${WINDOWS_NODE_MAJOR} and the project-local Windows Electron installation.`,
    )
  if (electronVersion !== PROJECT_ELECTRON_VERSION)
    throw new Error(
      `Expected the verified project-local Electron ${PROJECT_ELECTRON_VERSION} Windows runtime.`,
    )
}

export function assertReleaseInputs({ packageJson, lockfile, versions, schemaVersion } = {}) {
  if (
    !packageJson ||
    typeof packageJson.version !== 'string' ||
    !lockfile ||
    lockfile.lockfileVersion !== 3 ||
    !lockfile.packages ||
    lockfile.packages['']?.version !== packageJson.version ||
    !versions ||
    typeof versions.electron !== 'string' ||
    typeof versions.chrome !== 'string' ||
    typeof versions.node !== 'string' ||
    versions.electron !== PROJECT_ELECTRON_VERSION ||
    majorVersion(versions.node) !== WINDOWS_NODE_MAJOR ||
    !Number.isSafeInteger(schemaVersion) ||
    schemaVersion < 1
  )
    throw new Error(
      'Release inputs require the current package/lockfile, actual Electron runtime versions and a valid schema version.',
    )
}
