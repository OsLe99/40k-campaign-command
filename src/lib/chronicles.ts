import type { JSONContent } from '@tiptap/core'
import type { Tables } from '../types/database.generated'

export const LORE_CATEGORIES = ['Army History', 'Battle Chronicle', 'Character Biography', 'Military Dispatch', 'Campaign History', 'Personal Account', 'Other'] as const
export const LORE_VISIBILITIES = ['Private', 'Campaign Members', 'Public'] as const
export type LoreRow = Tables<'army_lore_entries'>
export type LoreNode = {
  type: 'doc' | 'paragraph' | 'heading' | 'bulletList' | 'orderedList' | 'listItem' | 'blockquote' | 'text' | 'hardBreak'
  text?: string
  attrs?: { level?: number; start?: number }
  marks?: { type: 'bold' | 'italic' | 'link'; attrs?: { href: string } }[]
  content?: LoreNode[]
}
export const EMPTY_LORE: LoreNode = { type: 'doc', content: [{ type: 'paragraph' }] }
export function safeLoreLink(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048 || /\s/.test(value) || [...value].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return false
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password
  } catch { return false }
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid chronicle document.')
  return value as Record<string, unknown>
}
function only(value: Record<string, unknown>, keys: string[]) {
  if (Object.keys(value).some(key => !keys.includes(key))) throw new Error('Unsupported chronicle attributes.')
}
export function validateLoreDocument(input: unknown): LoreNode {
  let count = 0
  function visit(value: unknown, depth: number): LoreNode {
    if (depth > 16 || ++count > 5000) throw new Error('Chronicle is too complex.')
    const node = object(value)
    only(node, ['type', 'content', 'text', 'marks', 'attrs'])
    const type = node.type
    if (typeof type !== 'string' || !['doc', 'paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'blockquote', 'text', 'hardBreak'].includes(type) || (type === 'doc') !== (depth === 0)) throw new Error('Unsupported chronicle block.')
    const attrs = node.attrs === undefined ? {} : object(node.attrs)
    only(attrs, type === 'heading' ? ['level'] : type === 'orderedList' ? ['start'] : [])
    if (type === 'heading' && ![2, 3].includes(Number(attrs.level))) throw new Error('Use heading level 2 or 3.')
    if (type === 'orderedList' && attrs.start !== undefined && (!Number.isInteger(attrs.start) || Number(attrs.start) < 1 || Number(attrs.start) > 9999)) throw new Error('Invalid list numbering.')
    if (type === 'text' ? typeof node.text !== 'string' || !node.text : node.text !== undefined || node.marks !== undefined) throw new Error('Invalid chronicle text.')
    if (node.marks !== undefined) {
      if (!Array.isArray(node.marks) || node.marks.length > 3) throw new Error('Invalid text formatting.')
      const seen = new Set()
      for (const value of node.marks) {
        const mark = object(value)
        only(mark, ['type', 'attrs'])
        if (!['bold', 'italic', 'link'].includes(String(mark.type)) || seen.has(mark.type)) throw new Error('Unsupported text formatting.')
        seen.add(mark.type)
        const attrs = mark.attrs === undefined ? {} : object(mark.attrs)
        only(attrs, mark.type === 'link' ? ['href'] : [])
        if (mark.type === 'link' && !safeLoreLink(attrs.href)) throw new Error('Links must use a valid HTTP or HTTPS address.')
      }
    }
    if (['text', 'hardBreak'].includes(type)) {
      if (node.content !== undefined) throw new Error('Invalid inline content.')
    } else {
      if (node.content !== undefined && !Array.isArray(node.content)) throw new Error('Invalid chronicle blocks.')
      const children = (node.content || []) as unknown[]
      if (['doc', 'bulletList', 'orderedList', 'listItem', 'blockquote'].includes(type) && !children.length) throw new Error('Missing chronicle blocks.')
      if (type === 'listItem' && object(children[0]).type !== 'paragraph') throw new Error('A list item needs a paragraph.')
      for (const child of children) {
        const childType = object(child).type
        const allowed = ['paragraph', 'heading'].includes(type) ? ['text', 'hardBreak'] : ['bulletList', 'orderedList'].includes(type) ? ['listItem'] : ['paragraph', 'heading', 'bulletList', 'orderedList', 'blockquote']
        if (!allowed.includes(String(childType))) throw new Error('Invalid chronicle nesting.')
        visit(child, depth + 1)
      }
    }
    return node as LoreNode
  }
  const document = visit(input, 0)
  if (new Blob([JSON.stringify(document)]).size > 200000) throw new Error('Chronicle content exceeds 200 KB.')
  return document
}
// Tiptap adds harmless HTML defaults to link/list attributes. Persist only
// the canonical subset understood by both PostgreSQL and the React renderer.
export function editorLoreDocument(input: JSONContent): LoreNode {
  let count = 0
  function canonical(node: JSONContent, depth: number): unknown {
    if (depth > 16 || ++count > 5000) throw new Error('Chronicle is too complex.')
    return {
      type: node.type,
      ...(node.text !== undefined ? { text: node.text } : {}),
      ...(node.type === 'heading' ? { attrs: { level: node.attrs?.level } } : {}),
      ...(node.type === 'orderedList' ? { attrs: { start: node.attrs?.start || 1 } } : {}),
      ...(node.content ? { content: node.content.map(child => canonical(child, depth + 1)) } : {}),
      ...(node.marks ? { marks: node.marks.map(mark => ({ type: mark.type, ...(mark.type === 'link' ? { attrs: { href: mark.attrs?.href } } : {}) })) } : {}),
    }
  }
  return validateLoreDocument(canonical(input, 0))
}
export function loreText(node: LoreNode): string {
  return node.type === 'text' ? node.text || '' : (node.content || []).map(loreText).join(' ')
}
