/**
 * 참고 문서 목록과 이미지·동영상 갤러리. 자료는 작품의 assets/에서 읽는다.
 */
import { useEffect, useState } from 'react'
import type { BookReference } from '../../../shared/types'
import { toStandardEmbed } from '../../../shared/mdEmbed'
import { assetUrl } from '../lib/media'
import { useStore } from '../state/store'
import { trashAssetWithConfirm } from '../ui/assetTrash'
import { openConfirm } from '../ui/dialogs'
import { useLightbox } from '../ui/lightbox'

export function AssetsPanel(): React.ReactElement {
  const assets = useStore((s) => s.assets)
  const loadAssets = useStore((s) => s.loadAssets)
  const importAssets = useStore((s) => s.importAssets)
  const tree = useStore((s) => s.tree)
  const selectDoc = useStore((s) => s.selectDoc)
  const refreshTree = useStore((s) => s.refreshTree)
  const openLightbox = useLightbox((s) => s.open)
  const [filter, setFilter] = useState<'all' | 'documents' | 'used'>('all')
  const [references, setReferences] = useState<BookReference[]>([])
  const [query, setQuery] = useState('')
  const [tidyMsg, setTidyMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const search = query.trim().normalize('NFC').toLowerCase()
  const shown = filter === 'used' ? [] : assets.filter(
    (asset) =>
      (filter !== 'documents' || asset.kind === 'other') &&
      asset.path.normalize('NFC').toLowerCase().includes(search)
  )
  const media = shown.filter((asset) => asset.kind !== 'other')
  const stored = new Set(assets.map((asset) => asset.path))
  const used = references.filter((ref) =>
    (filter === 'used' || !ref.localPath || !stored.has(ref.localPath)) &&
    (filter !== 'documents' || ref.kind === 'file') &&
    [ref.label, ref.target, ref.source].some((value) => value.normalize('NFC').toLowerCase().includes(search))
  )

  useEffect(() => {
    let current = true
    void window.api.listBookReferences().then((items) => {
      if (current) setReferences(items)
    }).catch(() => {
      if (current) setError('원고와 기획의 자료 링크를 읽을 수 없습니다.')
    })
    return () => { current = false }
  }, [tree])

  async function openDocument(path: string): Promise<void> {
    setError(null)
    try {
      await window.api.openAssetDocument(path)
    } catch {
      setError(
        /\.pdf$/i.test(path)
          ? 'PDF를 열 수 없습니다. 파일이 자료 폴더에 있는지 확인하세요.'
          : '파일을 열 수 없습니다. 자료 폴더의 파일과 연결된 기본 앱을 확인하세요.'
      )
    }
  }

  async function openFolder(): Promise<void> {
    setError(null)
    try {
      await window.api.openReferenceFolder()
    } catch {
      setError('참고 자료 폴더를 열 수 없습니다.')
    }
  }

  async function openUsed(ref: BookReference): Promise<void> {
    setError(null)
    try {
      if (!ref.localPath) {
        await window.api.openReferenceLink(ref.target)
      } else if (ref.kind === 'image') {
        openLightbox([{ path: ref.localPath, kind: 'image' }], 0)
      } else if (/^(?:manuscript|characters|world|notes|style)\/.*\.md$/i.test(ref.localPath)) {
        await selectDoc(ref.localPath)
      } else if (ref.kind === 'file') {
        const item = assets.find((asset) => asset.path === ref.localPath && asset.kind === 'video')
        if (item) openLightbox([item], 0)
        else await window.api.openAssetDocument(ref.localPath)
      } else {
        await window.api.revealInOs(ref.localPath)
      }
    } catch {
      setError('자료를 열 수 없습니다. 링크나 파일 위치를 확인하세요.')
    }
  }

  async function onTidyLinks(): Promise<void> {
    const yes = await openConfirm({
      title: '이미지 링크 호환 정리',
      message:
        '옛 방식(![[..]])으로 넣은 이미지 링크를 다른 프로그램에서도 열리는 표준 마크다운으로 바꿉니다.\n원본은 snapshots 폴더에 자동 백업됩니다.',
      confirmLabel: '정리'
    })
    if (!yes) return
    const r = await window.api.convertLegacyEmbeds()
    await refreshTree()
    setTidyMsg(
      r.files === 0
        ? '바꿀 옛 링크가 없습니다.'
        : `${r.files}개 문서의 링크 ${r.embeds}개를 표준으로 바꿨습니다.`
    )
    setTimeout(() => setTidyMsg(null), 4000)
  }

  return (
    <div className="assets">
      <div className="assets-toolbar">
        <button className="assets-add" onClick={() => void importAssets()}>
          + 파일 추가
        </button>
        <div className="assets-tools">
          <span className="assets-count" aria-live="polite">{shown.length + used.length}개</span>
          <button onClick={() => void onTidyLinks()} title="옛 이미지 링크를 표준 마크다운으로 정리">
            ⇄
          </button>
          <button onClick={() => void Promise.all([loadAssets(), refreshTree()]).catch(() => setError('자료를 새로고침할 수 없습니다.'))} title="새로고침">
            ⟳
          </button>
          <button onClick={() => void openFolder()} title="참고 자료 폴더 열기" aria-label="참고 자료 폴더 열기">
            📁
          </button>
        </div>
      </div>
      <div className="assets-filter">
        <div className="assets-filter-options" role="group" aria-label="자료 유형">
          <button aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>전체</button>
          <button aria-pressed={filter === 'documents'} onClick={() => setFilter('documents')}>참고 문서</button>
          <button aria-pressed={filter === 'used'} onClick={() => setFilter('used')}>본문에 사용</button>
        </div>
        <input
          type="search"
          aria-label="자료 검색"
          placeholder="파일명, 링크, 문서 검색"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {error && <div className="assets-error" role="alert">{error}</div>}
      {tidyMsg && <div className="assets-tidymsg">{tidyMsg}</div>}
      {shown.length + used.length === 0 ? (
        <div className="assets-empty">
          {search ? '검색과 일치하는 자료가 없습니다.' : '표시할 자료가 없습니다.'}
          <br />
          {!search && <span>PDF, EPUB, 이미지 등을 끌어놓거나 파일을 추가하세요.</span>}
        </div>
      ) : (
        <div className="assets-grid">
          {used.map((ref) => (
            <div className="asset-cell asset-document asset-reference" key={`${ref.source}:${ref.localPath ?? ref.target}`}>
              <button className="asset-document-open" onClick={() => void openUsed(ref)} title={ref.target}>
                <span className="asset-format">{ref.kind === 'image' ? '사진' : ref.kind === 'link' ? '링크' : '파일'}</span>
                <span className="asset-document-label">{ref.label}<small>{ref.target}</small></span>
              </button>
              <button className="asset-origin" onClick={() => void selectDoc(ref.source).catch(() => setError('자료를 사용한 문서를 열 수 없습니다.'))} title={ref.source}>
                {ref.source}
              </button>
            </div>
          ))}
          {shown.map((asset) => {
            const document = asset.kind === 'other'
            return (
              <div key={asset.path} className={document ? 'asset-cell asset-document' : 'asset-cell'}>
                {document ? (
                  <button className="asset-document-open" onClick={() => void openDocument(asset.path)} title={asset.name}>
                    <span className="asset-format">{asset.name.slice(asset.name.lastIndexOf('.') + 1).toUpperCase()}</span>
                    <span className="asset-document-label">
                      {asset.name}
                      <small>{asset.path.slice(0, asset.path.lastIndexOf('/'))}</small>
                    </span>
                  </button>
                ) : (
                  <button
                    className="asset-tile"
                    onClick={() => openLightbox(media, media.findIndex((item) => item.path === asset.path))}
                    title={asset.name}
                  >
                    {asset.kind === 'image' ? (
                      <img
                        src={assetUrl(asset.path)}
                        alt={asset.name}
                        loading="lazy"
                        draggable
                        onDragStart={(event) => {
                          event.dataTransfer.setData('application/x-ice-asset', asset.path)
                          event.dataTransfer.setData(
                            'text/plain',
                            toStandardEmbed(asset.path, useStore.getState().activePath)
                          )
                        }}
                      />
                    ) : (
                      <div className="asset-badge">▶</div>
                    )}
                    <span className="asset-name">{asset.name}</span>
                  </button>
                )}
                <button
                  className="asset-trash"
                  onClick={() => void trashAssetWithConfirm(asset.path)}
                  title="휴지통으로 옮기기"
                  aria-label={`${asset.name} 휴지통으로 옮기기`}
                >
                  🗑
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
