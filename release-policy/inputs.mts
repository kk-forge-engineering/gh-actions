type Options = {json: string; changelog: string; files: string[]; rootIndex: string; isPrevious?: boolean};
type Part = {paths: string[]; dependsOn: string[]; exclude: string[]};

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid release inputs. Expected an object');
  }
  return Object.fromEntries(Object.entries(value));
}

function isName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_@.+-]+$/.test(value) && value !== '.' && value !== '..';
}

function isFile(value: unknown): value is string {
  return typeof value === 'string' && value.split('/').every(isName);
}

function isPath(value: unknown): value is string {
  return typeof value === 'string' && isFile(value.endsWith('/') ? value.slice(0, -1) : value);
}

function list(value: unknown, field: string) {
  const valid = field === 'dependsOn' ? isName : isPath;
  if (!Array.isArray(value) || !value.every(valid) || (field === 'paths' && !value.length)) {
    throw new Error('Invalid release input list ' + field);
  }
  if (new Set(value).size !== value.length) {
    throw new Error('Duplicate release input in ' + field);
  }
  return value;
}

function parse(json: string) {
  const graph = new Map<string, Part>();
  const journals = new Map<string, string>();
  const entries = object(JSON.parse(json));
  // JSON.parse keeps only the last value of each key. Count keys outside strings before accepting the graph.
  const keys = json.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1;
  let fields = Object.keys(entries).length;
  for (const [name, value] of Object.entries(entries)) {
    const part = object(value);
    const {paths, dependsOn = [], exclude = [], changelog, ...extra} = part;
    fields += Object.keys(part).length;
    if (!isName(name) || Object.keys(extra).length) {
      throw new Error('Invalid release input name or unexpected fields');
    }
    graph.set(name, {
      paths: list(paths, 'paths'),
      dependsOn: list(dependsOn, 'dependsOn'),
      exclude: list(exclude, 'exclude'),
    });
    if (changelog !== undefined) {
      if (!isFile(changelog)) {
        throw new Error('Invalid changelog for ' + name);
      }
      if (journals.has(changelog)) {
        throw new Error('Duplicate changelog ' + changelog);
      }
      journals.set(changelog, name);
    }
  }
  if (keys !== fields) {
    throw new Error('Duplicate release input key');
  }
  return {graph, journals};
}

function validateIndex(journals: Map<string, string>, {files, rootIndex}: Options) {
  const tracked = new Set(files);
  for (const path of journals.keys()) {
    if (!tracked.has(path)) {
      throw new Error('Missing changelog ' + path);
    }
  }
  if (journals.size === 1) {
    return;
  }
  if (!tracked.has('CHANGELOG.md') || journals.has('CHANGELOG.md')) {
    throw new Error('Provide a separate root CHANGELOG.md index');
  }
  const linked = new Set<string>();
  for (const [, target] of rootIndex.matchAll(/(?<![!\\])\[[^[\]\n]+\]\(([^()\n]+)\)/g)) {
    const path = target.replace(/^\.\//, '');
    if (path.endsWith('CHANGELOG.md') && !journals.has(path)) {
      throw new Error('Unknown journal in CHANGELOG.md');
    }
    linked.add(path);
  }
  for (const path of journals.keys()) {
    if (!linked.has(path)) {
      throw new Error('Link ' + path + ' from CHANGELOG.md');
    }
  }
}

function validateRoots(graph: Map<string, Part>, files: string[]) {
  const paths = [...graph.values()].flatMap(part => part.paths);
  for (const file of files) {
    const marker = /^((?:apps|packages)\/[^/]+\/)(?:.*\/)?(?:package\.json|go\.mod|VERSION|Cargo\.toml)$/s.exec(file);
    if (marker) {
      const root = marker[1];
      if (!paths.some(path => path.startsWith(root))) {
        throw new Error('Declare release inputs for ' + root);
      }
    }
  }
}

function matches(paths: string[], file: string) {
  return paths.some(path => path.endsWith('/') ? file.startsWith(path) : file === path);
}

export function inputFilter(options: Options): (path: string) => boolean {
  const {graph, journals} = parse(options.json);
  const selected = journals.get(options.changelog);
  if (!selected && options.isPrevious) {
    return () => false;
  }
  if (!selected) {
    throw new Error('Unknown changelog for the selected release');
  }
  validateIndex(journals, options);
  validateRoots(graph, options.files);

  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(name: string) {
    if (visited.has(name)) {
      return;
    }
    const part = graph.get(name);
    if (!part) {
      throw new Error('Unknown dependency ' + name);
    }
    if (visiting.has(name)) {
      throw new Error('Dependency cycle at ' + name);
    }
    visiting.add(name);
    part.dependsOn.forEach(visit);
    visiting.delete(name);
    visited.add(name);
  }

  visit(selected);
  const inputs = [...graph].filter(([name]) => visited.has(name)).map(([, part]) => part);
  for (const name of journals.values()) {
    visit(name);
  }
  for (const name of graph.keys()) {
    if (!visited.has(name)) {
      throw new Error('No release uses ' + name);
    }
  }
  return file => inputs.some(part => matches(part.paths, file) && !matches(part.exclude, file));
}
