/** Packages that take megabytes of memory, so they load when first used. */
const LOADED_ON_USE =
  /node_modules\/(@aws-sdk|@simplewebauthn|archiver|file-type|nodemailer)\//

/**
 * Fails the build when starting Flare would load one of these packages. A
 * single static import on the way is enough to bring one back, and nothing
 * else would show it. What runs at every start is what the entry files import
 * and the workers that lib/startup loads.
 */
export function checkStartImports(
  entrypoints: string[],
  { inputs }: Bun.BuildMetafile
) {
  const importedBy = new Map(entrypoints.map((entry) => [entry, '']))
  for (const file of importedBy.keys()) {
    if (LOADED_ON_USE.test(file)) {
      const chain = [file]
      while (importedBy.get(chain[0])) chain.unshift(importedBy.get(chain[0])!)
      throw new Error(
        `Load this package with import() where it is used, so that starting Flare doesn't load it:\n  ${chain.join('\n  ')}`
      )
    }
    const startsMore =
      entrypoints.includes(file) || file === 'lib/startup/index.ts'
    for (const { kind, path, entryPoint } of inputs[file]?.imports ?? []) {
      // `path` of a dynamic import is the chunk it became.
      const imported = entryPoint ?? path
      if (kind === 'dynamic-import' && !startsMore) continue
      if (!importedBy.has(imported)) importedBy.set(imported, file)
    }
  }
}
