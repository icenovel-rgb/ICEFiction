/**
 * IPC 핸들러 — 렌더러의 window.api 호출을 main 서비스로 잇는다.
 *
 * 렌더러는 파일시스템에 직접 접근하지 않는다(contextIsolation). 모든 IO는 여기를 거친다 —
 * 보안 + Mac 이식성(BLUEPRINT §5). 서재/책장은 LibraryService, 열린 책은 ProjectService.
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  AssetImportKind,
  DocType,
  SaveDocRequest,
  SearchAllOptions
} from '../shared/types'
import { webReferenceUrl } from './lib/bookReferences'
import { libraryService } from './services/library'
import { projectService } from './services/project'
import { updateService } from './services/update'

export function registerIpc(): void {
  // ── 서재(책장) ──
  ipcMain.handle('library:get', async () => libraryService.info())

  ipcMain.handle('library:choose', async () => {
    const win = BrowserWindow.getFocusedWindow()
    const res = await dialog.showOpenDialog(win!, {
      title: '서재로 사용할 폴더 선택 (모든 책이 이 안에 보관됩니다)',
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || res.filePaths.length === 0) return null
    await libraryService.setLibraryDir(res.filePaths[0])
    return libraryService.info()
  })

  ipcMain.handle('library:createBook', async (_e, title: string) =>
    libraryService.createBook(title)
  )

  ipcMain.handle('library:openBook', async (_e, id: string) => libraryService.openBook(id))

  ipcMain.handle('library:renameBook', async (_e, id: string, newTitle: string) =>
    libraryService.renameBook(id, newTitle)
  )

  ipcMain.handle('library:deleteBook', async (_e, id: string) => libraryService.deleteBook(id))

  ipcMain.handle('library:setCover', async (_e, id: string) => {
    const win = BrowserWindow.getFocusedWindow()
    const res = await dialog.showOpenDialog(win!, {
      title: '표지 이미지 선택',
      properties: ['openFile'],
      filters: [{ name: '이미지', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] }]
    })
    if (res.canceled || res.filePaths.length === 0) return libraryService.info()
    return libraryService.setBookCover(id, res.filePaths[0])
  })

  ipcMain.handle('library:setCoverData', async (_e, id: string, base64Png: string) =>
    libraryService.setBookCoverData(id, base64Png)
  )

  ipcMain.handle('library:removeCover', async (_e, id: string) =>
    libraryService.removeBookCover(id)
  )

  ipcMain.handle('library:reorder', async (_e, orderedIds: string[]) =>
    libraryService.reorderBooks(orderedIds)
  )

  ipcMain.handle('library:reveal', async () => {
    await shell.openPath(await libraryService.libraryDir())
  })

  // ── 업데이트 확인(§9.1) ──
  ipcMain.handle('app:version', async () => app.getVersion())

  ipcMain.handle('update:check', async () => updateService.check(app.getVersion()))

  // 다운로드는 **기본 브라우저**로 넘긴다 — 앱이 설치 파일을 직접 받아 실행하지 않는다.
  // 무엇을 받는지 사용자가 브라우저에서 보고 판단하게 두는 편이 안전하다.
  ipcMain.handle('os:openExternal', async (_e, url: string) => {
    if (!/^https:\/\/(github\.com|api\.github\.com|objects\.githubusercontent\.com|icenovel\.com)\//i.test(url)) {
      throw new Error(`허용되지 않는 링크입니다: ${url}`)
    }
    await shell.openExternal(url)
  })

  // ── 열린 책 ──
  ipcMain.handle('project:refreshTree', async () => projectService.buildTree())

  ipcMain.handle('doc:read', async (_e, path: string) => projectService.readDoc(path))

  ipcMain.handle('doc:save', async (_e, req: SaveDocRequest) => projectService.saveDoc(req))

  ipcMain.handle('doc:create', async (_e, dir: string, type: DocType, title: string) =>
    projectService.createDoc(dir, type, title)
  )

  ipcMain.handle('doc:createFolder', async (_e, dir: string, name: string) =>
    projectService.createFolder(dir, name)
  )

  ipcMain.handle('doc:trash', async (_e, path: string) => projectService.trashEntry(path))

  ipcMain.handle('doc:rename', async (_e, path: string, newName: string) =>
    projectService.renameEntry(path, newName)
  )

  // 문서(챕터) 표지 — 제목까지 얹은 완성본은 렌더러가 캔버스로 만들어 넘긴다(§7.6).
  // 프론트매터(cover/cover_art) 기록은 렌더러가 자동 저장으로 한다 — main이 같은 파일을
  // 동시에 고치면 편집 중인 본문과 경합한다.
  ipcMain.handle('doc:setCover', async (_e, docPath: string, base64Png: string) =>
    projectService.saveDocCover(docPath, base64Png)
  )

  ipcMain.handle('doc:removeCover', async (_e, docPath: string) =>
    projectService.removeDocCover(docPath)
  )

  ipcMain.handle('os:reveal', async (_e, path: string) => {
    shell.showItemInFolder(projectService.resolve(path))
  })

  ipcMain.handle('os:openProjectFolder', async () => {
    const root = projectService.rootDir
    if (root) await shell.openPath(root)
  })

  ipcMain.handle('assets:ingest', async (_e, absPaths: string[], targetDir?: string) =>
    projectService.ingest(absPaths, targetDir)
  )

  ipcMain.handle('assets:list', async () => projectService.listAssets())
  ipcMain.handle('assets:references', async () => projectService.listBookReferences())
  ipcMain.handle('assets:openLink', async (_e, target: string) => {
    const url = webReferenceUrl(target)
    if (!url) throw new Error('웹 주소를 확인하세요.')
    await shell.openExternal(url.href)
  })

  ipcMain.handle('assets:trash', async (_e, relPath: string) => projectService.trashAsset(relPath))

  ipcMain.handle('assets:openReferenceFolder', async () => {
    const error = await shell.openPath(await projectService.referenceFolder())
    if (error) throw new Error('참고 자료 폴더를 열 수 없습니다.')
  })

  ipcMain.handle('assets:openDocument', async (_e, relPath: string) => {
    const abs = await projectService.resolveAssetDocument(relPath)
    if (abs.toLowerCase().endsWith('.pdf')) {
      await showPdf(abs)
      return
    }
    const error = await shell.openPath(abs)
    if (error) throw new Error('파일을 열 수 없습니다. 연결된 기본 앱을 확인하세요.')
  })

  // PDF를 별도 창(Chromium 내장 PDF 뷰어)으로 연다 — 커스텀 스킴 <iframe>은 렌더 안 되므로 file:// 로.
  ipcMain.handle('pdf:open', async (_e, relPath: string) => {
    const abs = await projectService.resolveAssetDocument(relPath)
    if (!abs.toLowerCase().endsWith('.pdf')) throw new Error('PDF 파일을 선택하세요.')
    await showPdf(abs)
  })

  ipcMain.handle('md:convertEmbeds', async () => projectService.convertLegacyEmbeds())

  ipcMain.handle('search:all', async (_e, query: string, opts?: SearchAllOptions) =>
    projectService.searchAll(query, opts)
  )

  ipcMain.handle(
    'search:replaceAll',
    async (_e, query: string, replacement: string, opts?: SearchAllOptions) =>
      projectService.replaceAll(query, replacement, opts)
  )

  ipcMain.handle('assets:import', async (_e, kind?: AssetImportKind) => {
    const win = BrowserWindow.getFocusedWindow()
    const image = { name: '사진과 이미지', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'] }
    const file = {
      name: '참고 문서와 미디어',
      extensions: ['pdf', 'epub', 'txt', 'md', 'markdown', 'csv', 'json', 'log', 'docx', 'hwpx', 'mp4', 'webm', 'mov', 'mkv', 'm4v', 'mp3', 'wav']
    }
    const res = await dialog.showOpenDialog(win!, {
      title: kind === 'image' ? '삽입할 사진 선택' : '자료 파일 추가',
      properties: ['openFile', 'multiSelections'],
      filters: kind === 'image'
        ? [image]
        : kind === 'file'
          ? [file]
          : [{ name: '지원하는 파일', extensions: [...image.extensions, ...file.extensions] }, image, file]
    })
    if (res.canceled || res.filePaths.length === 0) return []
    const r = await projectService.ingest(res.filePaths)
    return r.imported
  })

}

async function showPdf(absPath: string): Promise<void> {
  const win = new BrowserWindow({
    width: 940,
    height: 1000,
    title: basename(absPath),
    autoHideMenuBar: true,
    backgroundColor: '#525659',
    webPreferences: { plugins: true }
  })
  try {
    await win.loadURL(pathToFileURL(absPath).toString())
  } catch (error) {
    if (!win.isDestroyed()) win.destroy()
    throw error
  }
}
