import { useEffect, useState } from 'react'
import { useEditor, EditorContent, useEditorState } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { editorLoreDocument, safeLoreLink, type LoreNode } from '../lib/chronicles'
import { Button } from './ui/button'
import { ErrorBox, Field } from './ui/shared'

export function LoreEditor({ initial, disabled, onChange, onDocumentError }: { initial: LoreNode; disabled: boolean; onChange: (value: LoreNode) => void; onDocumentError: (value: string) => void }) {
  const [error, setError] = useState('')
  const [link, setLink] = useState('')
  const editor = useEditor({
    content: initial,
    extensions: [StarterKit.configure({
      heading: { levels: [2, 3] }, code: false, codeBlock: false, horizontalRule: false, strike: false, underline: false,
      link: { openOnClick: false, isAllowedUri: safeLoreLink, HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer' } },
    })],
    editorProps: { attributes: { 'aria-label': 'Chronicle article content', role: 'textbox', 'aria-multiline': 'true', class: 'lore-prose lore-editor-surface' } },
    onUpdate: ({ editor }) => {
      try { onChange(editorLoreDocument(editor.getJSON())); setError(''); onDocumentError('') } catch (error) {
        const text = error instanceof Error ? error.message : 'Invalid document.'
        setError(text); onDocumentError(text)
      }
    },
  })
  const active = useEditorState({ editor, selector: ({ editor }) => ({
    bold: editor?.isActive('bold'), italic: editor?.isActive('italic'), h2: editor?.isActive('heading', { level: 2 }),
    h3: editor?.isActive('heading', { level: 3 }), bullet: editor?.isActive('bulletList'), ordered: editor?.isActive('orderedList'), quote: editor?.isActive('blockquote'),
  }) })
  // The editor is inert while saving; toggling editability does not replace its document.
  useEffect(() => { editor?.setEditable(!disabled, false) }, [editor, disabled])
  return <div className="lore-editor">
    <div className="lore-toolbar" role="toolbar" aria-label="Article formatting">
      <Button variant="outline" disabled={disabled || !editor} aria-pressed={active?.bold || false} onClick={() => editor?.chain().focus().toggleBold().run()}>Bold</Button>
      <Button variant="outline" disabled={disabled || !editor} aria-pressed={active?.italic || false} onClick={() => editor?.chain().focus().toggleItalic().run()}>Italic</Button>
      <Button variant="outline" disabled={disabled || !editor} aria-pressed={active?.h2 || false} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}>Heading</Button>
      <Button variant="outline" disabled={disabled || !editor} aria-pressed={active?.h3 || false} onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}>Subheading</Button>
      <Button variant="outline" disabled={disabled || !editor} aria-pressed={active?.bullet || false} onClick={() => editor?.chain().focus().toggleBulletList().run()}>Bullet list</Button>
      <Button variant="outline" disabled={disabled || !editor} aria-pressed={active?.ordered || false} onClick={() => editor?.chain().focus().toggleOrderedList().run()}>Numbered list</Button>
      <Button variant="outline" disabled={disabled || !editor} aria-pressed={active?.quote || false} onClick={() => editor?.chain().focus().toggleBlockquote().run()}>Quote</Button>
      <Button variant="ghost" disabled={disabled || !editor} onClick={() => editor?.chain().focus().undo().run()}>Undo</Button>
      <Button variant="ghost" disabled={disabled || !editor} onClick={() => editor?.chain().focus().redo().run()}>Redo</Button>
    </div>
    <EditorContent editor={editor} />
    <div className="form-grid lore-link-controls"><Field label="Link address" hint="Select text, then enter an HTTP(S) address."><input type="url" value={link} disabled={disabled} onChange={event => setLink(event.target.value)} placeholder="https://…" /></Field>
      <div className="actions"><Button disabled={disabled || !editor} variant="outline" onClick={() => {
        if (!safeLoreLink(link.trim())) { setError('Enter a valid HTTP(S) link.'); return }
        editor?.chain().focus().extendMarkRange('link').setLink({ href: link.trim() }).run(); setError('')
      }}>Apply link</Button><Button variant="ghost" disabled={disabled || !editor} onClick={() => editor?.chain().focus().unsetLink().run()}>Remove link</Button></div>
    </div><ErrorBox error={error} />
  </div>
}
