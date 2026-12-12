import { autocompletion, type Completion } from '@codemirror/autocomplete'
import type { Extension } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { encodeEmbedUrl, posixDir, relPosix, toStandardEmbed } from '../../../shared/mdEmbed'
import { useStore } from '../state/store'
import { openConfirm, openPrompt } from '../ui/dialogs'

const markdownLink = (label: string, url: string): string =>
  `[${label.replace(/[\\[\]]/g, '\\$&')}](<${url}>)`

async function insert(view: EditorView, kind: 'image' | 'link' | 'file', from: number, to: number): Promise<void> {
  const path = useStore.getState().activePath
  if (!path) return
  const original = view.state.doc
  let content: string
  if (kind === 'link') {
    const address = await openPrompt({ title: '링크 삽입', placeholder: 'https://', confirmLabel: '다음' })
    if (!address) return
    const url = URL.parse(address)
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      await openConfirm({ title: '웹 주소를 확인하세요', message: 'http:// 또는 https://로 시작하는 주소를 입력하세요.', confirmLabel: '확인' })
      return
    }
    const label = await openPrompt({ title: '링크에 표시할 글자', defaultValue: url.hostname, confirmLabel: '삽입' })
    if (label === null) return
    content = markdownLink(label || url.hostname, url.href)
  } else {
    const files = await useStore.getState().importAssets(kind)
    if (!files.length) return
    content = files.map((file) => kind === 'image'
      ? toStandardEmbed(file, path)
      : markdownLink(file.split('/').at(-1) ?? file, encodeEmbedUrl(relPosix(posixDir(path), file)))
    ).join('\n')
  }
  if (useStore.getState().activePath !== path || view.state.doc !== original) return
  view.dispatch({ changes: { from, to, insert: content }, selection: { anchor: from + content.length } })
  view.focus()
}

const commands: { label: string; detail: string; kind: 'image' | 'link' | 'file' }[] = [
  { label: '/사진', detail: '이미지 파일 삽입', kind: 'image' },
  { label: '/링크', detail: '웹 주소 삽입', kind: 'link' },
  { label: '/파일', detail: '참고 파일 삽입', kind: 'file' }
]

const options: Completion[] = commands.map(({ label, detail, kind }) => ({
  label,
  detail,
  apply: (view, _completion, from, to) => {
    void insert(view, kind, from, to).catch(() => openConfirm({
      title: '자료를 삽입할 수 없습니다',
      confirmLabel: '확인'
    }))
  }
}))

export function slashMenu(): Extension {
  return autocompletion({
    override: [(context) => {
      const token = context.matchBefore(/\/[^\s/]*$/)
      if (!token) return null
      const previous = context.state.sliceDoc(Math.max(0, token.from - 1), token.from)
      if (previous && !/\s/.test(previous)) return null
      return { from: token.from, options, validFor: /^\/[^\s/]*$/ }
    }]
  })
}
