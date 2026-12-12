/**
 * ProjectService 스모크 — 폴더 생성·문서 왕복·프론트매터 보존·자료 반입·경로 가드.
 * 실행: npm test  (tsx로 직접 구동, electron 불필요)
 */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectService } from '../src/main/services/project'

let pass = 0
function ok(label: string): void {
  pass += 1
  console.log(`  ✓ ${label}`)
}

/** 최소 유효 PDF(텍스트 1줄) — unpdf 추출 경로 검증용. */
function minimalPdf(text: string): Buffer {
  const objs = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    (() => {
      const s = `BT /F1 24 Tf 40 100 Td (${text}) Tj ET`
      return `<</Length ${s.length}>>\nstream\n${s}\nendstream`
    })(),
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'
  ]
  let pdf = '%PDF-1.4\n'
  const offs: number[] = []
  objs.forEach((b, i) => {
    offs.push(pdf.length)
    pdf += `${i + 1} 0 obj\n${b}\nendobj\n`
  })
  const xs = pdf.length
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const o of offs) pdf += `${String(o).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xs}\n%%EOF`
  return Buffer.from(pdf, 'latin1')
}

// 1x1 투명 PNG(실제 바이트).
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
)

async function main(): Promise<void> {
  const root = await fs.mkdtemp(join(tmpdir(), 'icefic-'))
  const svc = new ProjectService()

  // 1) create — 표준 폴더 + 매니페스트 + 씨앗 챕터
  const summary = await svc.create(root, '테스트소설')
  assert.equal(summary.manifest.title, '테스트소설')
  assert.equal(summary.manifest.schemaVersion, 1)
  for (const d of ['manuscript', 'characters', 'world', 'assets/images', 'trash']) {
    await fs.access(join(root, d))
  }
  // 세계관 하위 카테고리는 기본 생성하지 않는다(사용자가 만든다)
  await assert.rejects(() => fs.access(join(root, 'world', 'locations')))
  ok('create: 표준 폴더 구조 + 매니페스트 (세계관은 빈 폴더)')

  // createFolder — 세계관 사용자 카테고리 생성
  const tree0 = await svc.createFolder('world', '마법체계')
  const world0 = tree0.find((n) => n.path === 'world')
  assert(world0?.children?.some((c) => c.isDir && c.name === '마법체계'), '세계관 카테고리 생성 실패')
  ok('createFolder: 세계관 카테고리(폴더) 사용자 생성')

  // 2) 씨앗 챕터가 트리에 있고 읽힌다
  const manuscript = summary.tree.find((n) => n.path === 'manuscript')
  assert(manuscript && manuscript.children && manuscript.children.length === 1)
  const seedPath = manuscript.children[0].path
  assert.equal(seedPath, 'manuscript/01-첫-장.md')
  const seed = await svc.readDoc(seedPath)
  assert.equal(seed.frontmatter.type, 'chapter')
  assert.equal(seed.frontmatter.title, '첫 장')
  assert.match(seed.body, /여기서부터/)
  ok('read: 씨앗 챕터 프론트매터 + 본문')

  // 3) 저장 왕복 + 미지 프론트매터 키 보존
  await svc.saveDoc({
    path: seedPath,
    frontmatter: {
      type: 'chapter',
      title: '폭우',
      status: 'revising',
      pov: '김철수',
      wordsTarget: 5000,
      extra: { mood: '긴장' }
    },
    body: '비가 쏟아지기 시작했다.\n'
  })
  const back = await svc.readDoc(seedPath)
  assert.equal(back.frontmatter.title, '폭우')
  assert.equal(back.frontmatter.status, 'revising')
  assert.equal(back.frontmatter.wordsTarget, 5000)
  assert.deepEqual(back.frontmatter.extra, { mood: '긴장' })
  assert.equal(back.body.trim(), '비가 쏟아지기 시작했다.')
  ok('save/read 왕복 + 커스텀 키(extra) 보존')

  // 4) 파일에 실제로 snake_case로 기록됐는지(외부 에디터 호환)
  const rawOnDisk = await fs.readFile(join(root, seedPath), 'utf8')
  assert.match(rawOnDisk, /words_target: 5000/)
  assert.match(rawOnDisk, /mood: 긴장/)
  ok('디스크에 snake_case(words_target) + 커스텀 키 기록')

  // 5) createDoc — 캐릭터 생성 후 트리 반영
  const tree = await svc.createDoc('characters', 'character', '김철수')
  const chars = tree.find((n) => n.path === 'characters')
  assert(chars?.children?.some((c) => c.name === '김철수'))
  ok('createDoc: 캐릭터 생성 + 트리 반영')

  // 6) ingest — 임시 이미지 파일을 assets/images로 반입(상대 POSIX 경로)
  const srcImg = join(root, 'src-face.png')
  await fs.writeFile(srcImg, 'fake-png-bytes')
  const res = await svc.ingest([srcImg])
  assert.equal(res.imported.length, 1)
  assert.equal(res.imported[0], 'assets/images/src-face.png')
  await fs.access(join(root, res.imported[0]))
  ok('ingest: assets/images로 복사 + 상대 POSIX 경로')

  // 7) 경로 탈출 가드 — 프로젝트 밖 접근 차단
  await assert.rejects(() => svc.readDoc('../secret.txt'))
  ok('경로 가드: 프로젝트 밖(`..`) 접근 차단')

  // 10) 이름 변경 — 파일명 + 프론트매터 title
  const treeR = await svc.renameEntry('characters/김철수.md', '이영희')
  const charsR = treeR.find((n) => n.path === 'characters')
  assert(charsR?.children?.some((c) => c.name === '이영희'), '이름 변경 실패')
  assert(!charsR?.children?.some((c) => c.name === '김철수'), '옛 이름 잔존')
  ok('renameEntry: 문서 이름 변경')

  // 11) 카테고리(폴더) 삭제 → trash 이동
  const treeT = await svc.trashEntry('world/마법체계')
  const worldT = treeT.find((n) => n.path === 'world')
  assert(!worldT?.children?.some((c) => c.name === '마법체계'), '카테고리 삭제 실패')
  await fs.access(join(root, 'trash', '마법체계'))
  ok('trashEntry: 카테고리 삭제 → trash 이동')

  // 12) 기본 섹션은 보호
  await assert.rejects(() => svc.trashEntry('world'))
  await assert.rejects(() => svc.renameEntry('manuscript', '뭐'))
  ok('섹션 보호: 기본 섹션 삭제·이름변경 거부')

  // 13) 레거시 임베드 변환 — ![[루트경로]] → 표준 ![](문서기준 상대경로) + 스냅샷 백업
  await svc.saveDoc({
    path: seedPath, // manuscript/01-첫-장.md
    frontmatter: { type: 'chapter', title: '폭우' },
    body: '비 온다.\n![[assets/images/face.png]]\n끝.'
  })
  const conv = await svc.convertLegacyEmbeds()
  assert.equal(conv.files, 1, `변환 파일 수 예상 1, 실제 ${conv.files}`)
  assert.equal(conv.embeds, 1, `변환 임베드 수 예상 1, 실제 ${conv.embeds}`)
  const converted = await svc.readDoc(seedPath)
  assert(
    converted.body.includes('![](../assets/images/face.png)'),
    `표준 임베드 미변환:\n${converted.body}`
  )
  assert(!converted.body.includes('![['), '레거시 위키링크 잔존')
  // 스냅샷 백업이 원본을 보존했는지
  const snaps = await fs.readdir(join(root, 'snapshots'))
  const migDir = snaps.find((d) => d.startsWith('embed-migration-'))
  assert(migDir, '마이그레이션 스냅샷 폴더 없음')
  const backup = await fs.readFile(join(root, 'snapshots', migDir!, seedPath), 'utf8')
  assert(backup.includes('![[assets/images/face.png]]'), '스냅샷에 원본 미보존')
  ok('convertLegacyEmbeds: ![[..]] → 표준 마크다운 + 원본 스냅샷 백업')

  await fs.writeFile(join(root, 'assets', 'refs', 'doc.pdf'), '%PDF-1.4\n%%EOF\n')
  const refsDir = await svc.referenceFolder()
  assert.equal(refsDir, join(root, 'assets', 'refs'))
  const booksDir = join(refsDir, '미술 도서')
  await fs.mkdir(booksDir)
  const bookName = '개정판｜미술관 산책.EPUB'
  const bookPath = join(booksDir, bookName)
  const bookRel = `assets/refs/미술 도서/${bookName}`
  await fs.writeFile(bookPath, 'epub fixture')
  const book = (await svc.listAssets()).find((asset) => asset.path === bookRel)
  assert.deepEqual(book, { name: bookName, path: bookRel, kind: 'other' })
  assert.equal(await svc.resolveAssetDocument(bookRel), await fs.realpath(bookPath))
  assert.equal(
    await svc.resolveAssetDocument('assets/refs/doc.pdf'),
    await fs.realpath(join(refsDir, 'doc.pdf'))
  )
  assert.deepEqual((await svc.ingest([bookPath])).imported, [`assets/refs/${bookName}`])
  await assert.rejects(() => svc.resolveAssetDocument(seedPath))
  await assert.rejects(() => svc.resolveAssetDocument('assets/refs/없는.epub'))
  await assert.rejects(() => svc.resolveAssetDocument('assets/refs/../refs/../../icefiction.json'))
  ok('reference library: EPUB 반입·하위 폴더 목록·PDF/EPUB 열기 경로')

  await svc.createFolder('notes', '조사')
  await fs.copyFile(bookPath, join(root, 'notes', '조사', '현장.epub'))
  const notePath = 'notes/조사/작품.md'
  await svc.saveDoc({
    path: notePath,
    frontmatter: { type: 'note', title: '작품', images: ['assets/images/face.png'] },
    body: [
      '![사진](../../assets/images/face.png "전시 사진")',
      '[현장 파일](<현장.epub>)',
      '[미술관][museum]',
      '<https://example.org/collection>',
      'office@example.org',
      '![[assets/images/old.jpg|예전 사진]]',
      '`[무시](https://example.org/inline)`',
      '```',
      'https://example.org/code',
      '```',
      '[museum]: https://example.org/museum'
    ].join('\n\n')
  })
  const refs = (await svc.listBookReferences()).filter((ref) => ref.source === notePath)
  assert.equal(refs.filter((ref) => ref.localPath === 'assets/images/face.png').length, 1)
  assert(refs.some((ref) => ref.localPath === 'notes/조사/현장.epub' && ref.kind === 'file'))
  assert(refs.some((ref) => ref.localPath === 'assets/images/old.jpg' && ref.label === '예전 사진'))
  assert(refs.some((ref) => ref.target === 'https://example.org/museum' && ref.label === '미술관'))
  assert(refs.some((ref) => ref.target === 'https://example.org/collection'))
  assert(!refs.some((ref) => /\/(?:inline|code)$/.test(ref.target)))
  assert(!refs.some((ref) => ref.target.includes('@')))
  assert((await svc.listAssets()).some((asset) => asset.path === 'notes/조사/현장.epub'))
  assert(!(await svc.listAssets()).some((asset) => asset.path === notePath))
  ok('reference library: 기획에서 이미지·웹 링크·EPUB 수집, 코드 예제와 중복 제외')


  // 19) ★문서 표지(챕터 표지 §7.6) — 저장 위치·프론트매터 왕복·트리 노출·제거
  {
    const png = `data:image/png;base64,${Buffer.alloc(400, 7).toString('base64')}`
    const rel = await svc.saveDocCover(seedPath, png)
    assert.equal(rel, 'assets/covers/01-첫-장.png', `표지 경로 규칙이 다름: ${rel}`)
    await fs.access(join(root, rel))

    // 원본 아트는 숨김 폴더에 — 자료 갤러리·AI 목차를 조판 중간물로 더럽히지 않기 위해서다.
    const { art } = svc.coverPathsFor(seedPath)
    assert.equal(art, 'assets/covers/.art/01-첫-장.png')
    await fs.mkdir(join(root, 'assets', 'covers', '.art'), { recursive: true })
    await fs.writeFile(join(root, art), Buffer.alloc(400, 7))
    const assets = await svc.listAssets()
    assert(assets.some((a) => a.path === rel), '완성 표지가 자료 목록에 없음')
    assert(!assets.some((a) => a.path === art), `숨김 아트가 자료 목록에 노출됨: ${art}`)

    // 프론트매터 왕복 + 트리 노드에 cover가 실린다(갤러리 카드 표지).
    const cur = await svc.readDoc(seedPath)
    await svc.saveDoc({
      path: seedPath,
      frontmatter: { ...cur.frontmatter, cover: rel, coverArt: art },
      body: cur.body
    })
    const backCover = await svc.readDoc(seedPath)
    assert.equal(backCover.frontmatter.cover, rel)
    assert.equal(backCover.frontmatter.coverArt, art)
    const rawCover = await fs.readFile(join(root, seedPath), 'utf8')
    assert.match(rawCover, /cover_art: /, '디스크에 snake_case(cover_art)로 기록되지 않음')

    const treeC = await svc.buildTree()
    const chapter = treeC
      .find((n) => n.path === 'manuscript')!
      .children!.find((c) => c.path === seedPath)!
    assert.equal(chapter.cover, rel, '트리 노드에 표지가 안 실림')

    await svc.removeDocCover(seedPath)
    await assert.rejects(() => fs.access(join(root, rel)), '표지 파일이 남아있음')
    await assert.rejects(() => fs.access(join(root, art)), '원본 아트가 남아있음')
    ok('문서 표지: 저장 경로·숨김 아트·프론트매터 왕복·트리 노출·제거')
  }

  // 20) ★인스펙터에서 뺀 항목(POV·목표 글자수)이라도 **파일의 값은 지우지 않는다**(무손실 §4)
  {
    await fs.writeFile(
      join(root, 'manuscript', 'legacy.md'),
      '---\ntype: chapter\ntitle: 옛 원고\npov: 김철수\nwords_target: 5000\n---\n본문\n'
    )
    const legacy = await svc.readDoc('manuscript/legacy.md')
    assert.equal(legacy.frontmatter.pov, '김철수')
    assert.equal(legacy.frontmatter.wordsTarget, 5000)
    // 앱이 다른 항목만 고쳐 저장해도 옛 값이 살아남아야 한다.
    await svc.saveDoc({
      path: 'manuscript/legacy.md',
      frontmatter: { ...legacy.frontmatter, status: 'done' },
      body: legacy.body
    })
    const raw = await fs.readFile(join(root, 'manuscript', 'legacy.md'), 'utf8')
    assert.match(raw, /pov: 김철수/, 'UI에서 뺐다고 파일의 POV가 지워짐')
    assert.match(raw, /words_target: 5000/, 'UI에서 뺐다고 파일의 목표 글자수가 지워짐')
    ok('무손실: UI에서 뺀 pov·words_target도 파일에서는 보존')
  }

  // 21) ★정렬 — 문서가 먼저, 폴더가 나중(문체지침이 [문체] 바로 아래 §6.2)
  {
    const treeS = await svc.buildTree()
    const style = treeS.find((n) => n.path === 'style')!
    const names = style.children!.map((c) => `${c.isDir ? '/' : ''}${c.name}`)
    assert.equal(names[0], '문체지침', `문체지침이 맨 위가 아님: ${names.join(', ')}`)
    assert(names.includes('/samples'), 'samples 폴더가 없음')
    assert(
      names.indexOf('문체지침') < names.indexOf('/samples'),
      `폴더가 문서보다 앞섬: ${names.join(', ')}`
    )
    // 모든 섹션이 같은 규칙이다 — 어느 폴더에서든 문서가 폴더보다 앞선다.
    await svc.createFolder('manuscript', '1부')
    const treeM = (await svc.buildTree()).find((n) => n.path === 'manuscript')!
    const firstDirAt = treeM.children!.findIndex((c) => c.isDir)
    const lastFileAt = treeM.children!.map((c) => c.isDir).lastIndexOf(false)
    assert(firstDirAt > lastFileAt, '원고에서 폴더가 문서보다 앞섬')
    ok('정렬: 문서 먼저 → 폴더 나중(모든 섹션)')
  }

  await fs.rm(root, { recursive: true, force: true })
  console.log(`\n✅ ProjectService: ${pass}개 검증 통과`)
}

async function libraryTests(): Promise<void> {
  // env 오버라이드로 electron 없이 LibraryService 검증(ICEFICTION_DOCS/CONFIG).
  const home = await fs.mkdtemp(join(tmpdir(), 'icefic-lib-'))
  process.env.ICEFICTION_DOCS = home
  process.env.ICEFICTION_CONFIG = join(home, 'config.json')
  const { LibraryService } = await import('../src/main/services/library')
  const lib = new LibraryService()

  // 1) 기본 서재 = <docs>/ICEFiction, 처음엔 비어 있음
  let info = await lib.info()
  assert.equal(info.dir, join(home, 'ICEFiction'))
  assert.equal(info.books.length, 0)
  ok('library: 기본 서재 경로 + 빈 목록')

  // 2) 새 책 생성 → 서재 안에 폴더 + 책장에 노출
  await lib.createBook('은하의 끝')
  info = await lib.info()
  assert.equal(info.books.length, 1)
  assert.equal(info.books[0].title, '은하의 끝')
  assert.equal(info.books[0].chapterCount, 1) // 씨앗 챕터
  await fs.access(join(home, 'ICEFiction', '은하의 끝', 'icefiction.json'))
  ok('library: 새 책 = 서재 안 폴더 자동 생성 + 책장 반영')

  // 3) 두 번째 책 생성 후 목록 2권
  await lib.createBook('빙하기')
  info = await lib.info()
  assert.equal(info.books.length, 2)
  ok('library: 여러 권 관리')

  // 4) 이름 변경
  const target = info.books.find((b) => b.title === '빙하기')!
  info = await lib.renameBook(target.id, '빙하기 연대기')
  assert(info.books.some((b) => b.title === '빙하기 연대기'))
  ok('library: 책 이름 변경')

  // 5) 삭제 → 서재 .trash로 이동(목록에서 사라짐)
  const del = info.books.find((b) => b.title === '빙하기 연대기')!
  info = await lib.deleteBook(del.id)
  assert.equal(info.books.length, 1)
  ok('library: 삭제 = .trash 이동')

  // 6) 서재 경로 변경 → 새 위치 반영
  const other = join(home, '다른서재')
  await lib.setLibraryDir(other)
  info = await lib.info()
  assert.equal(info.dir, other)
  assert.equal(info.books.length, 0) // 새 서재는 비어 있음
  ok('library: 서재 경로 변경')

  // 7) 수동 정렬(order) — reorderBooks가 매니페스트 order를 매기고 재스캔에도 순서 유지
  await lib.createBook('가')
  await lib.createBook('나')
  await lib.createBook('다')
  info = await lib.info()
  assert.equal(info.books.length, 3)
  const rev = [...info.books.map((b) => b.id)].reverse()
  info = await lib.reorderBooks(rev)
  assert.deepEqual(info.books.map((b) => b.id), rev, 'reorder 순서 미반영')
  const rescanned = await lib.info()
  assert.deepEqual(rescanned.books.map((b) => b.id), rev, 'order 영속성 실패(재스캔)')
  ok('library: 드래그 재정렬(order) 영속')

  // 8) 표지 지정 → cover URL 노출 + coverAbsPath 해석 + 실제 파일 존재
  const coverSrc = join(home, 'sample-cover.png')
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  )
  await fs.writeFile(coverSrc, PNG)
  const firstId = rev[0]
  info = await lib.setBookCover(firstId, coverSrc)
  const covered = info.books.find((b) => b.id === firstId)!
  assert(
    !!covered.cover && covered.cover.startsWith('ice-cover://book/'),
    `표지 URL 미노출: ${covered.cover}`
  )
  const abs = await lib.coverAbsPath(firstId)
  assert(!!abs && abs.toLowerCase().endsWith('.png'), `coverAbsPath 실패: ${abs}`)
  await fs.access(abs!)
  ok('library: 표지 지정 → URL·경로·파일 반영')

  // 9) 표지 제거 → cover 사라짐 + 파일 삭제
  info = await lib.removeBookCover(firstId)
  assert.equal(info.books.find((b) => b.id === firstId)!.cover, undefined, '표지 제거 후에도 노출')
  assert.equal(await lib.coverAbsPath(firstId), null, '표지 파일이 남아있음')
  ok('library: 표지 제거 → cover 해제·파일 삭제')

  await fs.rm(home, { recursive: true, force: true })
  console.log(`✅ LibraryService: 9개 검증 통과`)
}

main()
  .then(libraryTests)
  .catch((err) => {
    console.error('❌ 실패:', err)
    process.exit(1)
  })
