import { expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { editorLoreDocument, EMPTY_LORE, safeLoreLink, validateLoreDocument } from '../lib/chronicles'
import { LoreContent } from '../components/LoreContent'

it.each(['javascript:alert(1)', 'data:text/html,attack', '//example.com', 'file:///etc/passwd', 'https://user:password@example.com', 'https://example.com\nattack', ' https://example.com'])('rejects unsafe link %s', value => {
  expect(safeLoreLink(value)).toBe(false)
})
it('accepts explicit HTTP(S) links and canonicalizes editor defaults', () => {
  expect(safeLoreLink('https://example.com/archive?q=1#record')).toBe(true)
  expect(safeLoreLink('http://localhost:5173/')).toBe(true)
  const normalized = editorLoreDocument({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Read', marks: [{ type: 'link', attrs: { href: 'https://example.com', target: '_blank', rel: 'noopener noreferrer', class: null } }] }] }] })
  expect(normalized.content![0].content![0].marks).toEqual([{ type: 'link', attrs: { href: 'https://example.com' } }])
})
it('rejects unsupported nodes, attributes, malformed nesting, and oversized/deep documents', () => {
  let deep: unknown = { type: 'paragraph' }
  for (let i = 0; i < 18; i++) deep = { type: 'blockquote', content: [deep] }
  for (const document of [
    null, { type: 'doc', onclick: 'attack', content: [{ type: 'paragraph' }] },
    { type: 'doc', content: [{ type: 'image', attrs: { src: 'https://example.com' } }] },
    { type: 'doc', content: [{ type: 'text', text: 'Not a block' }] },
    { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Attack', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] }] },
    { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(200001) }] }] },
    { type: 'doc', content: [{ type: 'paragraph', content: Array.from({ length: 5001 }, () => ({ type: 'hardBreak' })) }] },
    { type: 'doc', content: [deep] },
  ]) expect(() => validateLoreDocument(document)).toThrow()
  expect(() => validateLoreDocument(EMPTY_LORE)).not.toThrow()
})
it('renders formatted text and safe links without executing or interpreting raw markup', () => {
  const content = { type: 'doc', content: [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'The archive' }] },
    { type: 'paragraph', content: [{ type: 'text', text: '<script>alert(1)</script>', marks: [{ type: 'bold' }, { type: 'italic' }] }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'External record', marks: [{ type: 'link', attrs: { href: 'https://example.com' } }] }] },
    { type: 'orderedList', attrs: { start: 2 }, content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Second record' }] }] }] },
  ] }
  const view = render(<LoreContent content={content} />)
  expect(screen.getByRole('heading', { name: 'The archive' })).toBeVisible()
  expect(screen.getByText('<script>alert(1)</script>')).toBeVisible()
  expect(view.container.querySelector('script')).toBeNull()
  expect(view.container.querySelector('em strong')).not.toBeNull()
  expect(screen.getByRole('link', { name: 'External record' })).toHaveAttribute('rel', 'noopener noreferrer')
  expect(view.container.querySelector('ol')).toHaveAttribute('start', '2')
})
it('fails closed for invalid persisted content rather than rendering an unsafe link', () => {
  render(<LoreContent content={{ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Attack', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] }] }} />)
  expect(screen.getByRole('alert')).toHaveTextContent('cannot be displayed safely')
  expect(screen.queryByRole('link')).not.toBeInTheDocument()
})
