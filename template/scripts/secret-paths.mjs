import path from 'node:path'

// path.relative returns an absolute path across volumes and sometimes UNC hosts.
export function inside(parent, file, paths = path) {
  const relative = paths.relative(parent, file)
  return !paths.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + paths.sep)
}

export function deploymentSecret(parent, file, paths = path) {
  return file.endsWith('.json') && (!inside(parent, file, paths) ||
    /^[\w-]+\.secrets\.json$/.test(paths.relative(parent, file)))
}
