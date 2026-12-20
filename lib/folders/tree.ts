/** Includes the root. The caller supplies only this account's folders. */
export function folderTreeIds(
  root: string,
  folders: readonly { id: string; parentId: string | null }[]
) {
  const children = new Map<string, string[]>()
  for (const { id, parentId } of folders) {
    if (!parentId) continue
    const siblings = children.get(parentId) ?? []
    siblings.push(id)
    children.set(parentId, siblings)
  }
  const ids = new Set([root])
  // Set iteration visits newly added children without recursion or duplicates.
  for (const id of ids) {
    for (const child of children.get(id) ?? []) ids.add(child)
  }
  return ids
}
