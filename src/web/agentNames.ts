export function connectionNames(agents: readonly { id: string; name: string }[]) {
  const grouped = new Map<string, string[]>()
  for (const { id, name } of agents) {
    if (!grouped.has(name)) grouped.set(name, [])
    grouped.get(name)!.push(id)
  }
  const names = new Map<string, string>()
  for (const [name, ids] of grouped) {
    if (ids.length === 1) {
      names.set(ids[0], name)
      continue
    }
    // Some stores use long, identical ID prefixes. Show a part that actually differs.
    let start = 0
    while (start < ids[0].length && ids.every((id) => id[start] === ids[0][start])) start++
    const tags = ids.map((id) => id.slice(start, start + 6))
    const unique = new Set(tags).size === ids.length && !tags.includes('')
    ids.forEach((id, i) => names.set(id, name + ' · ' + (unique ? tags[i] : id)))
  }
  return names
}
