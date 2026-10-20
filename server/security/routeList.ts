import type { Express } from 'express'

/**
 * Every route the app registers, as method + full path, read from Express's own router stack.
 * Express 4 keeps a mounted path only as a regular expression, so the mount prefix is recovered from the expression's source text.
 */
export function listRoutes(app: Express): Array<{ method: string; path: string }> {
  const out: Array<{ method: string; path: string }> = []

  const mountPath = (layer: any): string => {
    if (layer.regexp?.fast_slash) return ''
    let source: string = layer.regexp?.source ?? ''
    // A mounted layer's expression looks like ^\/api\/auth\/?(?=\/|$); take off the anchor and the trailing "end of segment" part.
    if (source.startsWith('^')) source = source.slice(1)
    const tail = source.indexOf('\\/?(?=')
    if (tail >= 0) source = source.slice(0, tail)
    // Named parameters appear as (?:([^\/]+?)); swap them for :name in order.
    let keyIndex = 0
    const parameter = '(?:([^\\/]+?))'
    while (source.includes(parameter)) source = source.replace(parameter, `:${layer.keys?.[keyIndex++]?.name ?? 'param'}`)
    return source.split('\\/').join('/')
  }

  const walk = (stack: any[], prefix: string) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const method of Object.keys(layer.route.methods)) out.push({ method: method.toUpperCase(), path: prefix + layer.route.path })
      } else if (layer.name === 'router' && layer.handle?.stack) {
        walk(layer.handle.stack, prefix + mountPath(layer))
      }
    }
  }
  walk((app as any)._router.stack, '')
  return out
}
