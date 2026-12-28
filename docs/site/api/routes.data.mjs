import { readFile } from 'node:fs/promises'

const spec = '../public/openapi.json'

/** The routes that take a named token, for the table in `index.md`. */
export default {
  watch: [spec],
  async load() {
    const { paths } = JSON.parse(
      await readFile(new URL(spec, import.meta.url), 'utf8')
    )
    return Object.entries(paths)
      .flatMap(([path, operations]) =>
        Object.entries(operations)
          .filter(([, operation]) => operation['x-flare-scope'])
          .map(([method, operation]) => ({
            method: method.toUpperCase(),
            path,
            scope: operation['x-flare-scope'],
            summary: operation.summary,
          }))
      )
      .sort((a, b) => a.scope.localeCompare(b.scope))
  },
}
