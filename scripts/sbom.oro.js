#!/usr/bin/env node
const fs = require('fs')
const path = require('path')

const NODE_MODULES = `${path.sep}node_modules${path.sep}`
const STORE = `${path.sep}node_modules${path.sep}.bun${path.sep}`
const NAMESPACED_INPUT = /^[a-z-]+:/i
const USAGE = [
    'Usage:',
    '  node scripts/sbom.oro.js node-modules <project dir> <output file>',
    '  node scripts/sbom.oro.js sourcemaps <dir> <output file>',
    '  node scripts/sbom.oro.js esbuild-metafile <metafile> <esbuild working dir> <output file>',
].join('\n')

const MODES = {
    'node-modules': { inputs: 1, collect: ([dir]) => fromNodeModules({ dir }) },
    'sourcemaps': { inputs: 1, collect: ([dir]) => fromSourceMaps({ dir }) },
    'esbuild-metafile': { inputs: 2, collect: ([metafile, workingDir]) => fromEsbuildMetafile({ metafile, workingDir }) },
}

function main() {
    const [, , modeName, ...args] = process.argv
    const mode = MODES[modeName]
    if (!mode || args.length !== mode.inputs + 1) {
        fail(USAGE)
    }
    const inputs = args.slice(0, mode.inputs).map((arg) => path.resolve(arg))
    const output = path.resolve(args[mode.inputs])
    const files = mode.collect(inputs)
    const roots = new Set(files.map((file) => packageRoot(realPath(file))).filter((root) => root !== undefined))
    const components = toComponents({ roots })
    if (components.length === 0) {
        fail(`sbom: no package found (${modeName} ${inputs.join(' ')})`)
    }
    fs.mkdirSync(path.dirname(output), { recursive: true })
    fs.writeFileSync(output, JSON.stringify(toCycloneDx({ components }), null, 2) + '\n')
    console.log(`sbom: ${components.length} packages (${modeName}) in ${output}`)
}

function fromNodeModules({ dir }) {
    const store = path.join(dir, 'node_modules', '.bun')
    if (!fs.existsSync(store)) {
        fail(`sbom: ${store} does not exist, so the install did not use the isolated linker`)
    }
    return readDirs(store).flatMap((entry) => {
        const modules = path.join(store, entry, 'node_modules')
        return readPackageNames(modules).map((name) => path.join(modules, name))
    })
}

function fromSourceMaps({ dir }) {
    return findFiles({ dir, suffix: '.map' }).flatMap((mapFile) => {
        const map = readJson(mapFile)
        const base = path.resolve(path.dirname(mapFile), map.sourceRoot ?? '')
        return (map.sources ?? []).map((source) => path.resolve(base, cleanSource(source)))
    })
}

function fromEsbuildMetafile({ metafile, workingDir }) {
    return Object.keys(readJson(metafile).inputs ?? {})
        .filter((input) => !NAMESPACED_INPUT.test(input))
        .map((input) => path.resolve(workingDir, input))
}

function cleanSource(source) {
    return source.replace(/^\0/, '').replace(/\?.*$/, '')
}

function packageRoot(file) {
    const index = file.lastIndexOf(NODE_MODULES)
    if (!file.includes(STORE) || index === -1) {
        return undefined
    }
    const parts = file.slice(index + NODE_MODULES.length).split(path.sep)
    const nameLength = parts[0].startsWith('@') ? 2 : 1
    if (parts[0].startsWith('.') || parts.length < nameLength) {
        return undefined
    }
    return path.join(file.slice(0, index + NODE_MODULES.length), ...parts.slice(0, nameLength))
}

function toComponents({ roots }) {
    const components = [...roots].map((root) => toComponent({ root }))
    const byPurl = new Map(components.map((component) => [component.purl, component]))
    return [...byPurl.values()].sort((a, b) => compare({ a: a.purl, b: b.purl }))
}

function toComponent({ root }) {
    const manifestFile = path.join(root, 'package.json')
    if (!fs.existsSync(manifestFile)) {
        fail(`sbom: no package.json in the package root ${root}`)
    }
    const { name, version: rawVersion } = readJson(manifestFile)
    if (typeof name !== 'string' || typeof rawVersion !== 'string' || name === '' || rawVersion === '') {
        fail(`sbom: no name or version in ${manifestFile}`)
    }
    const version = rawVersion.replace(/^v(?=\d)/, '')
    const purl = toPurl({ name, version })
    const [group, shortName] = name.startsWith('@') ? name.split('/') : [undefined, name]
    return {
        type: 'library',
        'bom-ref': purl,
        ...(group === undefined ? {} : { group }),
        name: shortName,
        version,
        purl,
    }
}

function toPurl({ name, version }) {
    const encodedName = name.split('/').map(encodeURIComponent).join('/')
    return `pkg:npm/${encodedName}@${encodeURIComponent(version)}`
}

function toCycloneDx({ components }) {
    return {
        bomFormat: 'CycloneDX',
        specVersion: '1.5',
        version: 1,
        components,
    }
}

function readDirs(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
}

function readPackageNames(modules) {
    if (!fs.existsSync(modules)) {
        return []
    }
    return readPackageEntries(modules).flatMap((name) => (name.startsWith('@')
        ? readPackageEntries(path.join(modules, name)).map((scoped) => `${name}/${scoped}`)
        : [name]))
}

function readPackageEntries(dir) {
    return fs.readdirSync(dir, { withFileTypes: true })
        .filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
        .map((entry) => entry.name)
}

function findFiles({ dir, suffix }) {
    return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
        .map((entry) => path.join(entry.parentPath, entry.name))
        .sort()
}

function realPath(file) {
    try {
        return fs.realpathSync(file)
    }
    catch {
        return file
    }
}

function compare({ a, b }) {
    if (a === b) {
        return 0
    }
    return a < b ? -1 : 1
}

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function fail(message) {
    console.error(message)
    process.exit(1)
}

main()
