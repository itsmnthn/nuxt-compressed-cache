import { defineTask } from 'nitro/task'
import { useCompressedCacheConfig } from '../config'
import { pruneCompressedCache } from '../server-utils'

/**
 * Reads a number from the `cleanup` options, which arrives as a string from an env override.
 * Unset (`undefined` or `''`) and invalid values use the default, an invalid value also warns.
 *
 * @returns The number, or `undefined` for the default.
 */
export function parseCleanupNumber({ name, value }: { name: string, value: unknown }): number | undefined {
  if (value === undefined || value === '') {
    return undefined
  }

  // a blank string would read as `0`, which for `olderThan` removes everything, so only a written number counts
  const number = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim()
      ? Number(value)
      : Number.NaN
  if (Number.isFinite(number) && number >= 0) {
    return number
  }

  console.warn(`[compressed-cache] ignoring invalid cleanup.${name} ${JSON.stringify(value)}, using the default instead`)
  return undefined
}

/** Removes expired entries, or ones older than `cleanup.olderThan`, from the module's configured storage and prefix. */
export default defineTask({
  meta: { name: 'compressed-cache:prune', description: 'Prune expired compressed cache entries' },
  async run() {
    const { cleanup } = useCompressedCacheConfig()
    const { olderThan, batchSize, batchDelay } = cleanup || {}

    return {
      result: await pruneCompressedCache({
        olderThan: parseCleanupNumber({ name: 'olderThan', value: olderThan }),
        batchSize: parseCleanupNumber({ name: 'batchSize', value: batchSize }),
        batchDelay: parseCleanupNumber({ name: 'batchDelay', value: batchDelay }),
      }),
    }
  },
})
