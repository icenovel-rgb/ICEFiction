/**
 * ProjectService — "마크다운 폴더 = 프로젝트"의 파일 계층(BLUEPRINT §4).
 *
 * 한 번에 프로젝트 하나만 연다. 진실의 원천은 폴더의 .md 파일이며, 이 서비스는 그것을 스캔·파싱·
 * 원자적 저장한다. 렌더러에는 항상 **프로젝트 루트 기준 상대·POSIX 경로**만 넘긴다(이식성 — §6.11).
 */
import { promises as fs } from 'node:fs'
import { basename, dirname, extname, join, posix, relative, sep } from 'node:path'
import type {
  BookReference,
  DocContent,
  DocType,
  IngestResult,
  ProjectManifest,
  ProjectSummary,
  ReplaceAllResult,
  ReplaceFileResult,
  SaveDocRequest,
  SearchAllOptions,
  SearchAllResult,
  SearchFileResult,
  SearchMatch,
  TreeNode
} from '../../shared/types'
import { writeFileAtomic } from '../lib/atomic'
import { bookReferences } from '../lib/bookReferences'
import { parseDoc, stringifyDoc } from '../lib/frontmatter'
import { encodeEmbedUrl, posixDir, relPosix } from '../../shared/mdEmbed'
import { escapeForRegex, replaceInText } from '../../shared/replaceText'

const SCHEMA_VERSION = 1
const MANIFEST = 'icefiction.json'

/** 바인더에 노출하는 최상위 섹션과 그 안 문서의 기본 타입.
 *  세계관 하위 카테고리(장소·세력 등)는 기본 제공하지 않는다 — 사용자가 폴더로 자유 구성한다. */
const SECTIONS: { dir: string; type: DocType }[] = [
  { dir: 'manuscript', type: 'chapter' },
  { dir: 'characters', type: 'character' },
  { dir: 'world', type: 'world' },
  { dir: 'notes', type: 'note' },
  { dir: 'style', type: 'style' } // 문체 방 — AI가 항상 이 문체로 쓰게 하는 하네스(§7.2a)
]

/**
 * 되돌릴 거리를 남겨 두는 곳 — 책 전체 바꾸기(§6.9) 직전 원본. 점으로 시작하므로
 * 바인더·자료 갤러리·AI 목차가 모두 건너뛴다(scanDir·listAssets·collectMd의 공통 규칙).
 */
const BACKUP_DIR = '.backups'

/** 문서 표지(챕터 표지 §7.6) — 완성본은 여기에, 글자 없는 원본 아트는 그 아래 숨김 폴더에. */
const COVER_DIR = 'assets/covers'
const COVER_ART_DIR = '.art'

/** 문체 방 — 지침은 style/ 직속 .md, 참고 원고는 style/samples/ 아래. */
const STYLE_DIR = 'style'
const STYLE_SAMPLES = 'samples'
/** 전체 검색 상한 — 흔한 글자(예: "다") 검색이 결과 수천 건으로 UI를 짓누르는 것을 막는다. */
const SEARCH_MAX_PER_FILE = 50
const SEARCH_MAX_TOTAL = 500

/** 자료 확장자 → assets 하위 폴더(§6.10). */
const ASSET_BUCKET: Record<string, string> = {
  '.png': 'images',
  '.jpg': 'images',
  '.jpeg': 'images',
  '.gif': 'images',
  '.webp': 'images',
  '.svg': 'images',
  '.mp4': 'video',
  '.webm': 'video',
  '.mov': 'video',
  '.mkv': 'video',
  '.mp3': 'refs',
  '.wav': 'refs',
  '.pdf': 'refs'
}

/** 상대 POSIX 경로 → 절대경로. `..` 탈출을 막아 프로젝트 밖 쓰기를 차단한다. */
function toAbs(root: string, relPath: string): string {
  const norm = posix.normalize(relPath.replace(/\\/g, '/')).replace(/^\/+/, '')
  if (norm === '..' || norm.startsWith('../')) {
    throw new Error(`프로젝트 밖 경로 접근 차단: ${relPath}`)
  }
  return join(root, norm)
}

/** 절대경로 → 프로젝트 루트 기준 상대 POSIX 경로. */
function toRel(root: string, abs: string): string {
  return relative(root, abs).split(sep).join('/')
}

export class ProjectService {
  private root: string | null = null
  get rootDir(): string | null {
    return this.root
  }

  /** 새 프로젝트 폴더를 표준 구조로 초기화하고 연다. */
  async create(dir: string, title: string): Promise<ProjectSummary> {
    for (const d of [
      'manuscript',
      'characters',
      'world', // 카테고리 없이 빈 폴더 — 사용자가 직접 카테고리(폴더)를 만든다
      'notes',
      `${STYLE_DIR}/${STYLE_SAMPLES}`, // 문체 방 — 지침은 style/, 참고 원고는 style/samples/
      'assets/images',
      'assets/video',
      'assets/refs',
      'trash',
      'snapshots'
    ]) {
      await fs.mkdir(join(dir, d), { recursive: true })
    }
    const manifest: ProjectManifest = {
      schemaVersion: SCHEMA_VERSION,
      title,
      createdAt: new Date().toISOString(),
      sections: SECTIONS.map((s) => s.dir)
    }
    await writeFileAtomic(join(dir, MANIFEST), JSON.stringify(manifest, null, 2))
    // 첫 챕터 씨앗 — 빈 화면 대신 바로 쓸 거리를 준다.
    // 여기가 `/` 명령을 처음 만나는 자리다(빈 문서 안내는 씨앗 때문에 안 보인다) → 한 줄로 알려 준다.
    await writeFileAtomic(
      join(dir, 'manuscript', '01-첫-장.md'),
      stringifyDoc(
        { type: 'chapter', title: '첫 장', status: 'draft', order: 1 },
        '여기서부터 시작하세요.\n\n' +
          '「/」를 누르면 사진, 링크, 파일을 삽입할 수 있습니다. ' +
          '이 안내 문단은 지우고 쓰세요.\n'
      )
    )
    await ensureStyleRoom(dir)
    this.root = dir
    return this.summary()
  }

  /** 기존 프로젝트 폴더를 연다. 매니페스트가 없으면 폴더를 감싸 새로 만든다(관대). */
  async open(dir: string): Promise<ProjectSummary> {
    const manifestPath = join(dir, MANIFEST)
    try {
      await fs.access(manifestPath)
    } catch {
      // 매니페스트 없는 폴더도 열 수 있게 최소 구조를 생성(기존 원고 폴더 반입 대비).
      const manifest: ProjectManifest = {
        schemaVersion: SCHEMA_VERSION,
        title: basename(dir),
        createdAt: new Date().toISOString(),
        sections: SECTIONS.map((s) => s.dir)
      }
      await writeFileAtomic(manifestPath, JSON.stringify(manifest, null, 2))
      for (const s of SECTIONS) await fs.mkdir(join(dir, s.dir), { recursive: true })
    }
    // 문체 방은 나중에 추가된 섹션이라 옛 책에는 없다 — 열 때마다 보강한다(있으면 그대로 둔다).
    await ensureStyleRoom(dir)
    this.root = dir
    return this.summary()
  }

  private async readManifest(): Promise<ProjectManifest> {
    const root = this.requireRoot()
    const raw = await fs.readFile(join(root, MANIFEST), 'utf8')
    return JSON.parse(raw) as ProjectManifest
  }

  private requireRoot(): string {
    if (!this.root) throw new Error('열린 프로젝트가 없습니다')
    return this.root
  }

  async summary(): Promise<ProjectSummary> {
    const root = this.requireRoot()
    return {
      manifest: await this.readManifest(),
      absolutePath: root,
      tree: await this.buildTree()
    }
  }

  /** 바인더 트리 = 섹션별 재귀 스캔. trash/snapshots/assets/.ice·숨김파일 제외. */
  async buildTree(): Promise<TreeNode[]> {
    const root = this.requireRoot()
    const out: TreeNode[] = []
    for (const section of SECTIONS) {
      const abs = join(root, section.dir)
      let exists = true
      try {
        await fs.access(abs)
      } catch {
        exists = false
      }
      out.push({
        path: section.dir,
        name: section.dir,
        isDir: true,
        type: 'folder',
        children: exists ? await this.scanDir(abs, section.type) : []
      })
    }
    return out
  }

  private async scanDir(abs: string, defaultType: DocType): Promise<TreeNode[]> {
    const root = this.requireRoot()
    const entries = await fs.readdir(abs, { withFileTypes: true })
    const nodes: TreeNode[] = []
    for (const e of entries) {
      if (e.name.startsWith('.')) continue // .thumbs 등 숨김 제외
      const childAbs = join(abs, e.name)
      const relPath = toRel(root, childAbs)
      if (e.isDirectory()) {
        // 하위 폴더 = 사용자 카테고리(원고에선 부/Part). 안의 문서는 섹션 기본 타입을 이어받는다.
        nodes.push({
          path: relPath,
          name: e.name,
          isDir: true,
          type: defaultType === 'chapter' ? 'part' : 'folder',
          children: await this.scanDir(childAbs, defaultType)
        })
      } else if (extname(e.name).toLowerCase() === '.md') {
        nodes.push(await this.fileNode(childAbs, relPath, defaultType))
      }
    }
    nodes.sort(sortNodes)
    return nodes
  }

  private async fileNode(abs: string, relPath: string, fallback: DocType): Promise<TreeNode> {
    let title = basename(relPath, '.md')
    let status: TreeNode['status']
    let order: number | undefined
    let synopsis: string | undefined
    let aliases: string[] | undefined
    let image: string | undefined
    let cover: string | undefined
    let type = fallback
    try {
      const { frontmatter } = parseDoc(await fs.readFile(abs, 'utf8'))
      if (frontmatter.title) title = frontmatter.title
      if (frontmatter.status) status = frontmatter.status
      if (frontmatter.order != null) order = frontmatter.order
      if (frontmatter.synopsis) synopsis = frontmatter.synopsis
      if (frontmatter.aliases && frontmatter.aliases.length > 0) aliases = frontmatter.aliases
      if (frontmatter.type) type = frontmatter.type
      // 갤러리 표지 = 첨부 이미지의 첫 장(캐릭터 얼굴 레퍼런스 등, §6.10).
      const first = (frontmatter.images ?? []).find((p) => IMAGE_EXT.has(extname(p).toLowerCase()))
      if (first) image = first
      // 문서 표지(챕터 표지 §7.6)가 있으면 갤러리에서 이것을 먼저 쓴다.
      if (frontmatter.cover && IMAGE_EXT.has(extname(frontmatter.cover).toLowerCase())) {
        cover = frontmatter.cover
      }
    } catch {
      // 파싱 실패해도 파일명으로 노드는 만든다(견고성).
    }
    return {
      path: relPath,
      name: title,
      isDir: false,
      type,
      status,
      order,
      synopsis,
      aliases,
      image,
      cover
    }
  }

  /**
   * 문서 표지 파일의 프로젝트 상대 경로(§7.6).
   *  · 완성본(제목 포함) `assets/covers/<문서명>.png`
   *  · 원본 아트(글자 없음) `assets/covers/.art/<문서명>.png`
   *
   * 아트를 **점(.)으로 시작하는 폴더**에 두는 이유: scanDir·listAssets가 숨김 항목을 이미 건너뛰므로
   * 자료 갤러리와 AI 전체 목차(§7.5)가 조판용 중간 산출물로 더럽혀지지 않는다(.thumbs와 같은 관례).
   */
  coverPathsFor(docRelPath: string): { cover: string; art: string } {
    const stem = sanitize(basename(docRelPath, extname(docRelPath)))
    return { cover: `${COVER_DIR}/${stem}.png`, art: `${COVER_DIR}/${COVER_ART_DIR}/${stem}.png` }
  }

  /** 제목까지 얹은 문서 표지를 저장한다(base64 PNG). 반환 = 루트 기준 상대 경로. */
  async saveDocCover(docRelPath: string, base64Png: string): Promise<string> {
    const root = this.requireRoot()
    const { cover } = this.coverPathsFor(docRelPath)
    const data = Buffer.from(base64Png.replace(/^data:image\/png;base64,/, ''), 'base64')
    if (data.length < 100) throw new Error('표지 이미지 데이터가 비어 있습니다')
    const abs = toAbs(root, cover)
    await fs.mkdir(dirname(abs), { recursive: true })
    await writeFileAtomic(abs, data)
    return cover
  }

  /** 문서 표지·원본 아트 파일을 지운다(프론트매터 해제는 렌더러가 저장하며 한다). */
  async removeDocCover(docRelPath: string): Promise<void> {
    const root = this.requireRoot()
    const { cover, art } = this.coverPathsFor(docRelPath)
    for (const rel of [cover, art]) {
      await fs.rm(toAbs(root, rel), { force: true })
    }
  }

  async readDoc(relPath: string): Promise<DocContent> {
    const root = this.requireRoot()
    const raw = await fs.readFile(toAbs(root, relPath), 'utf8')
    const { frontmatter, body } = parseDoc(raw)
    return { path: relPath, frontmatter, body }
  }

  /**
   * 책 전체 검색(§6.9) — 4개 섹션의 .md를 매번 스캔해 제목+본문 부분일치를 찾는다.
   *
   * 인덱스(FTS5) 대신 실시간 스캔인 이유(설계 결정 D1, prompt_plan.md): FTS5 기본 토크나이저는
   * 한국어 부분일치가 안 되고, better-sqlite3 네이티브 모듈은 양 OS 빌드 부담이며, 책 한 권
   * 규모(수백 파일)는 스캔으로 충분히 빠르다. "진실은 항상 .md" 원칙에도 부합.
   *
   * 매치 탐색은 이스케이프한 정규식으로 한다 — toLowerCase() 비교는 일부 유니코드에서 길이가
   * 변해 오프셋이 어긋날 수 있다(원문 오프셋이 에디터 selection에 그대로 쓰이므로 어긋나면 안 됨).
   */
  async searchAll(query: string, opts: SearchAllOptions = {}): Promise<SearchAllResult> {
    const root = this.requireRoot()
    if (!query.trim()) return { files: [], totalMatches: 0, truncated: false }
    // 바꾸기와 **같은 규칙**을 써야 한다(shared/replaceText.ts) — 갈라지면 "3건 찾았는데 2건만 바뀜"이 난다.
    const escaped = escapeForRegex(query)
    const flags = opts.caseSensitive ? 'g' : 'gi'
    const titleProbe = new RegExp(escaped, opts.caseSensitive ? '' : 'i')
    const files: SearchFileResult[] = []
    let totalMatches = 0
    let truncated = false
    for (const section of SECTIONS) {
      if (truncated) break
      for (const abs of await this.collectMd(join(root, section.dir))) {
        let frontmatter: ReturnType<typeof parseDoc>['frontmatter']
        let body: string
        try {
          ;({ frontmatter, body } = parseDoc(await fs.readFile(abs, 'utf8')))
        } catch {
          continue // 파싱 실패 문서는 건너뛴다(견고성 — fileNode와 동일 태도)
        }
        const relPath = toRel(root, abs)
        const title = frontmatter.title || basename(relPath, '.md')
        const matches: SearchMatch[] = []
        let fileTruncated = false
        const re = new RegExp(escaped, flags)
        let line = 1
        let countedTo = 0 // 줄 번호는 직전 매치 위치부터 이어 세어 O(n)으로 유지
        for (let m = re.exec(body); m; m = re.exec(body)) {
          if (matches.length >= SEARCH_MAX_PER_FILE) {
            fileTruncated = true
            break
          }
          for (let i = countedTo; i < m.index; i++) if (body.charCodeAt(i) === 10) line++
          countedTo = m.index
          matches.push(makeSearchMatch(body, m.index, m[0].length, line))
          totalMatches++
          if (m.index === re.lastIndex) re.lastIndex++ // 빈 매치 무한루프 방지(방어)
          if (totalMatches >= SEARCH_MAX_TOTAL) {
            truncated = true
            break
          }
        }
        const titleMatch = titleProbe.test(title)
        if (titleMatch || matches.length > 0) {
          files.push({
            path: relPath,
            section: section.dir,
            title,
            titleMatch,
            matches,
            truncated: fileTruncated
          })
        }
        if (truncated) break
      }
    }
    return { files, totalMatches, truncated }
  }

  /**
   * 책 전체 바꾸기(§6.9) — 찾은 모든 문서의 **본문**에서 낱말을 바꾼다.
   *
   * "임시이름"으로 써 두고 나중에 진짜 이름으로 고치는 일은 소설에서 가장 흔한 대량 수정이다.
   * 예전엔 일부러 뺐었다(결정 D2) — 여러 파일을 한 번에 고치면 Ctrl+Z로 되돌릴 수 없기 때문이다.
   * 이제 앱이 **되돌릴 거리를 대신 남긴다**: 바꾸기 직전 원본을 `.backups/replace-<시각>/`에
   * 그대로 복사해 둔다(점으로 시작하는 폴더라 바인더·자료·AI 목차에 뜨지 않는다).
   *
   * 바꾸는 곳은 본문뿐이다. 제목·줄거리 같은 **프론트매터는 건드리지 않는다** — 문서의 이름이
   * 소리 없이 바뀌면 바인더가 통째로 달라 보이고, 그건 사용자가 시킨 일이 아니다.
   */
  async replaceAll(
    query: string,
    replacement: string,
    opts: SearchAllOptions = {}
  ): Promise<ReplaceAllResult> {
    const root = this.requireRoot()
    if (!query.trim()) return { files: [], totalReplaced: 0, backupDir: null }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const backupRel = `${BACKUP_DIR}/replace-${stamp}`
    const files: ReplaceFileResult[] = []
    let totalReplaced = 0

    for (const section of SECTIONS) {
      for (const abs of await this.collectMd(join(root, section.dir))) {
        let raw: string
        try {
          raw = await fs.readFile(abs, 'utf8')
        } catch {
          continue
        }
        let frontmatter: ReturnType<typeof parseDoc>['frontmatter']
        let body: string
        try {
          ;({ frontmatter, body } = parseDoc(raw))
        } catch {
          continue // 파싱 실패 문서는 건너뛴다(searchAll과 같은 태도)
        }
        const { text, count } = replaceInText(body, query, replacement, opts.caseSensitive)
        if (count === 0) continue

        const relPath = toRel(root, abs)
        // ① 먼저 원본을 백업한다 — 백업이 실패하면 **바꾸지 않는다**(안전망 없는 치환 금지).
        await writeFileAtomic(join(root, backupRel, relPath), raw)
        // ② 그다음에 바꾼다.
        await writeFileAtomic(abs, stringifyDoc(frontmatter, text))
        files.push({
          path: relPath,
          section: section.dir,
          title: frontmatter.title || basename(relPath, '.md'),
          count
        })
        totalReplaced += count
      }
    }
    return { files, totalReplaced, backupDir: files.length > 0 ? backupRel : null }
  }

  /** 섹션 폴더 아래 .md 절대경로 수집(숨김 제외, 재귀) — 검색용 가벼운 walk. */
  private async collectMd(absDir: string): Promise<string[]> {
    let entries
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true })
    } catch {
      return []
    }
    const out: string[] = []
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const child = join(absDir, e.name)
      if (e.isDirectory()) out.push(...(await this.collectMd(child)))
      else if (extname(e.name).toLowerCase() === '.md') out.push(child)
    }
    return out
  }

  async saveDoc(req: SaveDocRequest): Promise<void> {
    const root = this.requireRoot()
    await writeFileAtomic(toAbs(root, req.path), stringifyDoc(req.frontmatter, req.body))
  }

  /** 섹션/부 폴더 안에 새 문서를 만든다. 반환은 갱신된 트리. */
  async createDoc(dirRel: string, type: DocType, title: string): Promise<TreeNode[]> {
    const root = this.requireRoot()
    const dirAbs = toAbs(root, dirRel)
    await fs.mkdir(dirAbs, { recursive: true })
    const fileAbs = await uniquePath(join(dirAbs, `${sanitize(title)}.md`))
    await writeFileAtomic(fileAbs, stringifyDoc({ type, title, status: 'draft' }, ''))
    return this.buildTree()
  }

  /** 문서/폴더(카테고리)를 trash/로 이동(삭제). 최상위 섹션은 보호. */
  async trashEntry(relPath: string): Promise<TreeNode[]> {
    const root = this.requireRoot()
    if (SECTIONS.some((s) => s.dir === relPath)) {
      throw new Error('기본 섹션은 삭제할 수 없습니다')
    }
    const abs = toAbs(root, relPath)
    const trash = join(root, 'trash')
    await fs.mkdir(trash, { recursive: true })
    const dest = await uniquePath(join(trash, basename(abs)))
    await fs.rename(abs, dest)
    return this.buildTree()
  }

  /**
   * 자료(이미지·동영상·PDF) 파일을 휴지통으로 옮긴다 — AI로 만든 그림을 지우는 길(§6.10).
   *
   * 지우지 않고 `trash/`로 **옮기는** 이유는 문서 삭제와 같다. 마음에 안 들어 지운 그림이 사실
   * 어느 챕터에 박혀 있었다면, 파일이 남아 있어야 되돌릴 수 있다. 탐색기에서 그냥 꺼내 오면 된다.
   *
   * `assets/` 안으로만 허용한다 — 원고(.md)는 문서 삭제(trashEntry)가 맡는다.
   */
  async trashAsset(relPath: string): Promise<void> {
    const root = this.requireRoot()
    const rel = relPath.replace(/\\/g, '/')
    if (!rel.startsWith('assets/')) throw new Error('자료(assets) 안의 파일만 지울 수 있습니다')
    const abs = toAbs(root, rel)
    const trash = join(root, 'trash')
    await fs.mkdir(trash, { recursive: true })
    await fs.rename(abs, await uniquePath(join(trash, basename(abs))))
  }

  /** 문서/폴더 이름 변경. 문서(.md)는 파일명 + 프론트매터 title을 함께 바꾼다. */
  async renameEntry(relPath: string, newName: string): Promise<TreeNode[]> {
    const root = this.requireRoot()
    if (SECTIONS.some((s) => s.dir === relPath)) {
      throw new Error('기본 섹션은 이름을 바꿀 수 없습니다')
    }
    const abs = toAbs(root, relPath)
    const isMd = extname(abs).toLowerCase() === '.md'
    const safe = sanitize(newName)
    const dest = await uniquePath(join(dirname(abs), isMd ? `${safe}.md` : safe))
    await fs.rename(abs, dest)
    if (isMd) {
      try {
        const { frontmatter, body } = parseDoc(await fs.readFile(dest, 'utf8'))
        frontmatter.title = newName
        await writeFileAtomic(dest, stringifyDoc(frontmatter, body))
      } catch {
        /* 프론트매터 갱신 실패해도 파일명은 바뀜 */
      }
    }
    return this.buildTree()
  }

  /** 섹션/카테고리 안에 새 폴더(카테고리)를 만든다 — 세계관 카테고리 등 사용자 정의. */
  async createFolder(dirRel: string, name: string): Promise<TreeNode[]> {
    const root = this.requireRoot()
    const target = await uniquePath(toAbs(root, `${dirRel}/${sanitize(name)}`))
    await fs.mkdir(target, { recursive: true })
    return this.buildTree()
  }

  /** OS 파일을 assets/로 복사 반입(§6.10). 반환 경로는 상대 POSIX. */
  async ingest(absPaths: string[], targetDirRel?: string): Promise<IngestResult> {
    const root = this.requireRoot()
    const imported: string[] = []
    const skipped: string[] = []
    for (const src of absPaths) {
      const ext = extname(src).toLowerCase()
      const bucket = ASSET_BUCKET[ext]
      const base = targetDirRel ?? (bucket ? `assets/${bucket}` : 'assets/refs')
      const destDir = toAbs(root, base)
      await fs.mkdir(destDir, { recursive: true })
      try {
        const dest = await uniquePath(join(destDir, sanitize(basename(src))))
        await fs.copyFile(src, dest)
        imported.push(toRel(root, dest))
      } catch {
        skipped.push(src)
      }
    }
    return { imported, skipped }
  }

  /** 자료와 원고·기획 폴더에 보관한 파일을 최근 수정순으로 나열한다. */
  async listAssets(): Promise<import('../../shared/types').AssetItem[]> {
    const root = this.requireRoot()
    const base = join(root, 'assets')
    const out: { item: import('../../shared/types').AssetItem; mtime: number }[] = []
    const walk = async (dir: string, includeMarkdown: boolean): Promise<void> => {
      let entries
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue // .thumbs 제외
        const abs = join(dir, e.name)
        if (e.isDirectory()) {
          await walk(abs, includeMarkdown)
          continue
        }
        if (!includeMarkdown && /\.(?:md|markdown)$/i.test(e.name)) continue
        const kind = assetKind(e.name)
        if (kind === 'skip') continue
        let mtime = 0
        try {
          mtime = (await fs.stat(abs)).mtimeMs
        } catch {
          /* noop */
        }
        out.push({ item: { path: toRel(root, abs), name: e.name, kind }, mtime })
      }
    }
    await Promise.all([walk(base, true), ...SECTIONS.map(({ dir }) => walk(join(root, dir), false))])
    out.sort((a, b) => b.mtime - a.mtime)
    return out.map((o) => o.item)
  }

  async listBookReferences(): Promise<BookReference[]> {
    const root = this.requireRoot()
    const files = (await Promise.all(SECTIONS.map(({ dir }) => this.collectMd(join(root, dir))))).flat()
    const references: BookReference[] = []
    for (const abs of files) {
      const source = toRel(root, abs)
      let raw: string
      try {
        raw = await fs.readFile(abs, 'utf8')
      } catch {
        continue
      }
      let body = raw
      let images: string[] = []
      try {
        const doc = parseDoc(raw)
        body = doc.body
        images = [...(doc.frontmatter.images ?? [])]
        if (doc.frontmatter.cover) images.push(doc.frontmatter.cover)
      } catch {
        // 오래된 문서 하나의 머리말이 깨져도 나머지 자료와 본문 링크는 읽는다.
      }
      references.push(...bookReferences(body, source, images))
    }
    return references
  }

  /**
   * 레거시 위키링크 이미지 임베드(![[루트경로]])를 표준 마크다운(![](문서기준 상대경로))으로
   * 일괄 변환한다(§6.10 호환성). 다른 프로그램(VS Code·GitHub·옵시디언 등)에서도 이미지가 열리게.
   * 변경 전 원본을 snapshots/embed-migration-<시각>/ 아래에 그대로 백업한다(되돌리기 대비).
   */
  async convertLegacyEmbeds(): Promise<{ files: number; embeds: number }> {
    const root = this.requireRoot()
    const mdFiles: string[] = []
    const walk = async (absDir: string): Promise<void> => {
      let entries
      try {
        entries = await fs.readdir(absDir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue
        const abs = join(absDir, e.name)
        if (e.isDirectory()) await walk(abs)
        else if (extname(e.name).toLowerCase() === '.md') mdFiles.push(toRel(root, abs))
      }
    }
    for (const s of SECTIONS) await walk(join(root, s.dir))

    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const snapDir = join(root, 'snapshots', `embed-migration-${stamp}`)
    let files = 0
    let embeds = 0
    for (const rel of mdFiles) {
      const abs = toAbs(root, rel)
      let raw: string
      try {
        raw = await fs.readFile(abs, 'utf8')
      } catch {
        continue
      }
      let count = 0
      const docDir = posixDir(rel)
      const next = raw.replace(/!\[\[([^\]]+?)\]\]/g, (_m, inner: string) => {
        count += 1
        // 옵시디언 별칭(![[경로|별칭]])이 있으면 경로만 취한다. 앱은 루트 기준 경로를 기록해 왔다.
        const assetRootRel = String(inner).split('|')[0].trim().replace(/\\/g, '/').replace(/^\/+/, '')
        return `![](${encodeEmbedUrl(relPosix(docDir, assetRootRel))})`
      })
      if (count === 0 || next === raw) continue
      const snapPath = join(snapDir, rel)
      await fs.mkdir(dirname(snapPath), { recursive: true })
      await fs.writeFile(snapPath, raw) // 원본 백업(변환 전 그대로)
      await writeFileAtomic(abs, next)
      files += 1
      embeds += count
    }
    return { files, embeds }
  }

  /** 상대경로를 절대경로로(preload의 assetUrl·revealInOs가 사용). */
  resolve(relPath: string): string {
    return toAbs(this.requireRoot(), relPath)
  }

  /** 현재 책 안의 참고 문서만 운영체제의 기본 앱으로 전달한다. */
  async resolveAssetDocument(relPath: string): Promise<string> {
    const root = this.requireRoot()
    const candidate = toAbs(root, relPath)
    if (!isReferenceDocument(toRel(root, candidate))) {
      throw new Error('현재 작품의 참고 문서만 열 수 있습니다.')
    }
    const [realRoot, file] = await Promise.all([fs.realpath(root), fs.realpath(candidate)])
    if (
      !isReferenceDocument(toRel(realRoot, file)) ||
      !(await fs.stat(file)).isFile()
    ) {
      throw new Error('현재 작품의 참고 문서만 열 수 있습니다.')
    }
    return file
  }

  async referenceFolder(): Promise<string> {
    const folder = join(this.requireRoot(), 'assets', 'refs')
    await fs.mkdir(folder, { recursive: true })
    return folder
  }
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp'])
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.mkv', '.m4v'])
/** AI 첨부로 텍스트를 추출할 수 있는 일반 텍스트 확장자(PDF는 별도 경로). */
const TEXT_EXT = new Set(['.txt', '.md', '.markdown', '.csv', '.json', '.log'])
/**
 * 자료 갤러리·AI 목차에 '문서'로 표시할 확장자(PDF·텍스트·오디오 + 한글/워드/전자책).
 * 한글·워드는 앱이 글자를 못 뽑지만 **있다는 사실은 알려야** 한다 — 목록에 없으면 없는 파일이 된다.
 * 실제로 읽을 수 있는지는 isAttachableDocName()이 따로 판단한다.
 */
const DOC_EXT = new Set([
  '.pdf',
  '.mp3',
  '.wav',
  '.hwp',
  '.hwpx',
  '.doc',
  '.docx',
  '.rtf',
  '.odt',
  '.epub',
  ...TEXT_EXT
])

function assetKind(name: string): 'image' | 'video' | 'other' | 'skip' {
  const ext = extname(name).toLowerCase()
  if (IMAGE_EXT.has(ext)) return 'image'
  if (VIDEO_EXT.has(ext)) return 'video'
  if (DOC_EXT.has(ext)) return 'other'
  return 'skip'
}

function isReferenceDocument(path: string): boolean {
  if (assetKind(path) !== 'other') return false
  if (path.startsWith('assets/')) return true
  return !/\.(?:md|markdown)$/i.test(path) && SECTIONS.some(({ dir }) => path.startsWith(`${dir}/`))
}

function sortNodes(a: TreeNode, b: TreeNode): number {
  /**
   * **문서 우선 → 폴더 → order → 이름.**
   *
   * 폴더를 위에 올리면 그 섹션의 알맹이(문체 방의 `문체지침.md`, 원고의 프롤로그)가 하위 폴더에
   * 밀려 한참 아래로 내려간다. 섹션을 열었을 때 "이 섹션이 무엇인지"를 알려 주는 문서가 먼저
   * 보이고, 묶음(폴더)은 그 아래 서랍처럼 놓이는 편이 읽기 쉽다(사용자 지적 §6.2).
   */
  if (a.isDir !== b.isDir) return a.isDir ? 1 : -1
  const ao = a.order ?? Number.POSITIVE_INFINITY
  const bo = b.order ?? Number.POSITIVE_INFINITY
  if (ao !== bo) return ao - bo
  return a.name.localeCompare(b.name, 'ko')
}

const STYLE_GUIDE_SEED = '## 문체 메모\n\n'

async function ensureStyleRoom(dir: string): Promise<void> {
  await fs.mkdir(join(dir, STYLE_DIR, STYLE_SAMPLES), { recursive: true })
  const guide = join(dir, STYLE_DIR, '문체지침.md')
  try {
    await fs.access(guide)
  } catch {
    await writeFileAtomic(
      guide,
      stringifyDoc({ type: 'style', title: '문체지침' }, STYLE_GUIDE_SEED)
    )
  }
}

/** 파일명에서 경로 구분자·금지문자 제거(경로 주입 방지). */
function sanitize(name: string): string {
  const base = basename(name).replace(/[\\/:*?"<>|]/g, '_').trim()
  return base || 'untitled'
}

/** 이미 있으면 " (2)", " (3)"… 을 붙여 충돌을 피한다. */
async function uniquePath(abs: string): Promise<string> {
  const ext = extname(abs)
  const stem = abs.slice(0, abs.length - ext.length)
  let candidate = abs
  let n = 2
  for (;;) {
    try {
      await fs.access(candidate)
      candidate = `${stem} (${n})${ext}`
      n += 1
    } catch {
      return candidate
    }
  }
}

/**
 * 매치 한 건의 미리보기를 만든다 — 매치가 든 줄 안에서, 매치 앞 40자·뒤 60자로 클립.
 * from/to는 본문 기준 오프셋 그대로(에디터 selection에 직결), previewFrom/To는 preview 안 위치.
 */
function makeSearchMatch(body: string, index: number, len: number, line: number): SearchMatch {
  const lineStart = body.lastIndexOf('\n', index - 1) + 1
  const nl = body.indexOf('\n', index)
  const lineEnd = nl === -1 ? body.length : nl
  const previewStart = Math.max(lineStart, index - 40)
  const previewEnd = Math.min(lineEnd, index + len + 60)
  return {
    line,
    from: index,
    to: index + len,
    preview: body.slice(previewStart, previewEnd),
    previewFrom: index - previewStart,
    previewTo: index - previewStart + len
  }
}

export const projectService = new ProjectService()
export { toAbs, toRel }
