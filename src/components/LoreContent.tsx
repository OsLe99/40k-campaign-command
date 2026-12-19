import type { ReactNode } from 'react'
import { validateLoreDocument, type LoreNode } from '../lib/chronicles'
import { ErrorBox } from './ui/shared'

function renderNode(node: LoreNode, key: number): ReactNode {
  const children = node.content?.map(renderNode)
  switch (node.type) {
    case 'doc': return <div key={key}>{children}</div>
    case 'paragraph': return <p key={key}>{children || <br />}</p>
    case 'heading': return node.attrs?.level === 3 ? <h3 key={key}>{children}</h3> : <h2 key={key}>{children}</h2>
    case 'bulletList': return <ul key={key}>{children}</ul>
    case 'orderedList': return <ol key={key} start={node.attrs?.start || 1}>{children}</ol>
    case 'listItem': return <li key={key}>{children}</li>
    case 'blockquote': return <blockquote key={key}>{children}</blockquote>
    case 'hardBreak': return <br key={key} />
    case 'text': {
      let text: ReactNode = node.text
      for (const mark of node.marks || []) {
        if (mark.type === 'bold') text = <strong>{text}</strong>
        if (mark.type === 'italic') text = <em>{text}</em>
        if (mark.type === 'link') text = <a href={mark.attrs!.href} target="_blank" rel="noopener noreferrer">{text}</a>
      }
      return <span key={key}>{text}</span>
    }
  }
}
export function LoreContent({ content }: { content: unknown }) {
  let document: LoreNode
  try { document = validateLoreDocument(content) } catch {
    return <ErrorBox error="This chronicle uses invalid or unsupported content and cannot be displayed safely." />
  }
  return <div className="lore-prose">{renderNode(document, 0)}</div>
}
