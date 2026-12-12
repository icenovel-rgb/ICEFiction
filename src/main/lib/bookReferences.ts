import { extname } from 'node:path'
import { markdownLanguage } from '@codemirror/lang-markdown'
import { embedToRootRel } from '../../shared/mdEmbed'
import type { BookReference } from '../../shared/types'

const imageExtension = /\.(?:png|jpe?g|gif|webp|svg|bmp)$/i

/** 본문과 자료 목록에서 여는 웹 주소의 범위를 동일하게 제한한다. */
export function webReferenceUrl(value: string): URL | undefined {
  try {
    const url = new URL(value)
    if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) {
      return url
    }
  } catch {
    return undefined
  }
  return undefined
}

/** Markdown 구문 트리를 사용해 코드 블록이나 예제 속 주소는 수집하지 않는다. */
export function bookReferences(body: string, source: string, images: string[]): BookReference[] {
  const tree = markdownLanguage.parser.parse(body)
  const definitions = new Map<string, string>()
  const result = new Map<string, BookReference>()
  const keyOf = (label: string): string => label.replace(/^\[|\]$/g, '').trim().toLowerCase().replace(/\s+/g, ' ')
  const raw = (node: { from: number; to: number } | null): string => node ? body.slice(node.from, node.to) : ''
  const destination = (value: string): string =>
    value.trim().replace(/^<|>$/g, '').replace(/\\([()[\]<>])/g, '$1').replace(/&amp;/g, '&')

  function add(value: string, label: string, image: boolean, rootRelative = false): void {
    const target = destination(value)
    if (!target || target.startsWith('#')) return
    const web = webReferenceUrl(target)
    if (web) {
      result.set(web.href, { source, target: web.href, label: label || target, kind: image ? 'image' : 'link' })
      return
    }
    if (/^(?:[a-z][a-z0-9+.-]*:|[/\\]{2})/i.test(target)) return
    const path = embedToRootRel(target.split(/[?#]/, 1)[0], rootRelative || target.startsWith('/'), source)
    if (!path || path === '..' || path.startsWith('../')) return
    const kind = image || imageExtension.test(path) ? 'image' : extname(path) ? 'file' : 'link'
    result.set(path, { source, target, label: label || path.split('/').at(-1)!, kind, localPath: path })
  }

  tree.iterate({
    enter(cursor) {
      if (cursor.name !== 'LinkReference') return
      const node = cursor.node
      const id = keyOf(raw(node.getChild('LinkLabel')))
      const target = raw(node.getChild('URL'))
      if (id && target && !definitions.has(id)) definitions.set(id, target)
      return false
    }
  })
  tree.iterate({
    enter(cursor) {
      const node = cursor.node
      if (cursor.name === 'LinkReference') return false
      if (cursor.name === 'URL') {
        const target = raw(node)
        if (/^https?:\/\//i.test(target)) add(target, '', false)
        else if (/^www\./i.test(target)) add(`https://${target}`, target, false)
      }
      if (cursor.name !== 'Link' && cursor.name !== 'Image') return
      const image = cursor.name === 'Image'
      const snippet = raw(node)
      if (image && snippet.startsWith('![[') && snippet.endsWith(']]')) {
        const [target, label = ''] = snippet.slice(3, -2).split('|')
        add(target, label, true, true)
        return false
      }
      const marks = node.getChildren('LinkMark')
      const label = marks.length >= 2 ? body.slice(marks[0].to, marks[1].from) : ''
      const id = keyOf(raw(node.getChild('LinkLabel'))) || keyOf(label)
      add(raw(node.getChild('URL')) || definitions.get(id) || '', label, image)
      // 링크 이름을 장식하는 이미지도 자체 자료로 수집한다.
      for (const child of node.getChildren('Image')) {
        add(raw(child.getChild('URL')), '', true)
      }
      return false
    }
  })
  for (const path of images) add(path, '', true, true)
  return [...result.values()]
}
